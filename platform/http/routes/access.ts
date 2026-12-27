// The access paths of the hub (sign-in spec 5.3, 5.5 and 5.10): the redeem
// of a pairing, the pairings, the devices and the runners of the access list,
// and the sign out of a device.
//
// The redeem is a POST on a public path. A GET would let a link preview bot
// use the code before the owner opens the link (spec 5.3). A browser gets its
// credential in an `HttpOnly` cookie, so no script of the page can read it.
// Each other client gets it in the JSON body. No line here logs a code or a
// credential.

import {
  ACCESS_REFUSAL,
  deviceRenameSchema,
  pairingCreateSchema,
  redeemSchema,
  type DeviceRow,
  type Pairing,
  type PairingState,
  type PairingStatus,
  type RunnerAccessRow,
} from "@jrnxf/tiller/chat/protocol"

import { secretDigest } from "../../../shared/access/credential"
import { createRedeemLimiter } from "../../../shared/access/pairing"
import { connections } from "../../access/connections"
import { isIdle } from "../../access/credential"
import {
  createPairing,
  redeemPairing,
  type RedeemInput,
} from "../../access/pairing"
import {
  endPairing,
  findCredentialByDigest,
  listCredentials,
  readPairing,
  removeCredential,
  removeRunnerCredential,
  renameDevice,
  type AccessKind,
  type AccessListRow,
  type PairingRow,
  type RemovedCredential,
} from "../../db/access"
import { RUNNER_REMOVED } from "../../db/hub-line"
import { pairingPush } from "../../notify/pairing-push"
import { SESSION_COOKIE, sessionOf } from "../guards"
import { parseBody, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route, type RouteContext } from "../router"

import type { Db } from "../../db/pool"
import type { LineServer } from "../../hub/line"
import type { NotificationChannel } from "../../notify/channel"

/**
 * 400 days, the cap of Chromium. The hub, not the cookie, decides when the
 * credential ends (spec 5.2).
 */
export const SESSION_MAX_AGE_S = 34_560_000

// The attributes of spec 5.5, and no others. `__Host-` needs `Secure`,
// `Path=/` and no `Domain`, so no other host of the domain can set it.
const cookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Strict"

/** The `Set-Cookie` value that gives a browser its credential. */
export function sessionCookie(credential: string): string {
  return `${SESSION_COOKIE}=${credential}; ${cookieAttributes}; Max-Age=${SESSION_MAX_AGE_S}`
}

/** The `Set-Cookie` value that clears the credential of a browser. */
export const clearedSessionCookie = `${SESSION_COOKIE}=; ${cookieAttributes}; Max-Age=0`

// The body of a redeem is small: a code, a kind, a client and a name.
const maxRedeemBytes = 4 * 1024

// An answer that holds a credential, or that sets one, is never cached.
const noStore = { "cache-control": "no-store" }

// The body of a pairing or a rename is small too.
const maxBodyBytes = 4 * 1024

export type AccessRouteDeps = {
  db: Db
  /**
   * The line server of the hub: a removal of a runner wakes the copy streams
   * of its threads, so each shows the mark "Removed" and its refused
   * commands at once (hub copy spec 5.9).
   */
  line?: Pick<LineServer, "bus" | "mailbox">
  /** The channel of the push of a new pairing. With none, no push goes. */
  channel?: NotificationChannel
  log?: (line: string) => void
}

// The device credential that proved the request. The guard lets only a
// device credential reach a path with no mark. A token of today has no mark
// for these paths, so null here is a guard that failed.
function deviceOf({ credentialId }: RouteContext): string {
  if (credentialId === null) {
    throw new HttpError(
      403,
      "forbidden",
      "This path takes a device credential.",
    )
  }
  return credentialId
}

// An id of the path that is not a uuid names no row. It gets 404 with no
// read, as a uuid with no row does.
function idOf(context: RouteContext, what: string): string {
  const id = context.params.id ?? ""
  if (!uuidPattern.test(id)) throw notFound(what)
  return id
}

const notFound = (what: string) =>
  new HttpError(404, "not_found", `No ${what} has this id.`)

const noContent = (headers: Record<string, string> = {}) =>
  new Response(null, { status: 204, headers: { ...noStore, ...headers } })

function deviceRow(row: AccessListRow, current: string, now: Date): DeviceRow {
  return {
    id: row.id,
    name: row.name,
    client: row.client,
    createdAt: row.createdAt.getTime(),
    lastUsedAt: row.lastUsedAt?.getTime() ?? null,
    lastAddress: row.lastAddress,
    expired: isIdle(row, now),
    current: row.id === current,
  }
}

function runnerRow(row: AccessListRow, now: Date): RunnerAccessRow {
  return {
    runner: row.runnerId ?? "",
    name: row.name,
    pairedAt: row.createdAt.getTime(),
    lastUsedAt: row.lastUsedAt?.getTime() ?? null,
    lastAddress: row.lastAddress,
    expired: isIdle(row, now),
    lineOpen: connections.isOpen(row.id),
  }
}

function stateOf(pairing: PairingRow, now: Date): PairingState {
  if (pairing.usedAt !== null) return "used"
  return pairing.expiresAt > now ? "open" : "ended"
}

/**
 * Removes a credential, then closes each open connection of it at once. The
 * removal also tells each other service through Postgres. The removal of a
 * runner wakes the copy streams of the threads that it changed, and answers
 * each POST that waits for a receipt of a command that it refused.
 */
async function removeAndClose(
  remove: () => Promise<RemovedCredential | null>,
  line?: Pick<LineServer, "bus" | "mailbox">,
): Promise<boolean> {
  const removed = await remove()
  if (removed === null) return false
  connections.close(removed.id)
  for (const thread of removed.threads) line?.bus.publish(thread)
  line?.mailbox.settleRefused(removed.refused, RUNNER_REMOVED)
  return true
}

export function accessRoutes(
  deps: AccessRouteDeps,
  /** The public origin of the hub, for the pairing link. */
  origin: string,
): Route[] {
  // One count of failed redeems for the whole hub (spec 5.3, item 6).
  const limiter = createRedeemLimiter()
  const log = deps.log ?? ((line: string) => console.warn(line))

  // The push of a new pairing goes to each device with push. The new device
  // has no push yet: it subscribes after its redeem. A failed push fails no
  // redeem.
  function announce(paired: { kind: AccessKind; name: string }): void {
    const channel = deps.channel
    if (channel === undefined) return
    channel.send(pairingPush(paired)).catch((error: unknown) => {
      const text = error instanceof Error ? error.message : String(error)
      log(`The push of a new pairing failed (${channel.name}): ${text}`)
    })
  }

  // A browser that is signed in and redeems again gets a new credential. Its
  // old one would stay in the access list with no device to use it, so it
  // goes (issue 07, item 7). The cookie is `SameSite=Strict`, so a page of
  // another site cannot send it with a redeem.
  // An idle credential goes too: it is in the list as expired. A failure
  // here must not cost the new cookie, so it is logged.
  async function replaceOldBrowser(
    request: Request,
    made: string,
  ): Promise<void> {
    const session = sessionOf(request)
    if (session === null) return
    try {
      const old = await findCredentialByDigest(deps.db, secretDigest(session))
      if (old === undefined || old.kind !== "device" || old.id === made) return
      await removeAndClose(() => removeCredential(deps.db, old.id, "device"))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      log(`The old credential of a browser that paired again stays: ${text}`)
    }
  }

  return [
    {
      method: "POST",
      path: "/v1/pair/redeem",
      public: true,
      handler: async ({ request }) => {
        const body = parseBody(
          redeemSchema,
          await readBody(request, maxRedeemBytes),
        )
        const asBrowser = body.kind === "device" && body.client === "browser"
        // A page always sends `Sec-Fetch-Site` with `same-origin`,
        // `same-site` or `cross-site`. A page that asks for a credential in
        // the body (a client other than `browser`) would get a secret that a
        // script can read (issue 07, item 8). A runner sends no such header.
        // The `net.fetch` of the Mac app sends `none`, as a request that no
        // page started.
        const site = request.headers.get("sec-fetch-site")
        if (site !== null && site !== "none" && !asBrowser) {
          throw new HttpError(
            400,
            "bad_request",
            "A browser redeems a code with the client browser.",
          )
        }
        const input: RedeemInput =
          body.kind === "device"
            ? {
                code: body.code,
                kind: "device",
                client: body.client,
                name: body.name,
              }
            : {
                code: body.code,
                kind: "runner",
                runner: { id: body.runner.id, name: body.runner.name },
              }
        const result = await redeemPairing(deps.db, limiter, input)
        if (!result.ok) {
          throw result.error === "pairing_limit"
            ? new HttpError(
                429,
                ACCESS_REFUSAL.pairingLimit,
                "Too many failed tries. Wait a minute, then try again.",
                { "retry-after": "60" },
              )
            : new HttpError(
                400,
                ACCESS_REFUSAL.pairingInvalid,
                "This code does not work. It is wrong, used or ended.",
              )
        }
        const { id, kind, secret } = result.credential
        if (asBrowser) await replaceOldBrowser(request, id)
        announce(
          body.kind === "device"
            ? { kind: "device", name: body.name }
            : { kind: "runner", name: body.runner.name },
        )
        if (asBrowser) {
          return json(
            { id, kind },
            { headers: { ...noStore, "set-cookie": sessionCookie(secret) } },
          )
        }
        return json({ id, kind, credential: secret }, { headers: noStore })
      },
    },
    {
      method: "POST",
      path: "/v1/pairings",
      handler: async (context) => {
        const createdBy = deviceOf(context)
        const { kind } = parseBody(
          pairingCreateSchema,
          await readBody(context.request, maxBodyBytes),
        )
        const pairing = await createPairing(deps.db, { kind, createdBy })
        // The code sits in the fragment, which no browser sends (spec 4,
        // rule 4). This answer is the one place the code leaves the hub.
        const link = new URL("/pair", origin)
        link.hash = pairing.code
        const body: Pairing = {
          id: pairing.id,
          kind,
          code: pairing.code,
          link: link.href,
          expiresAt: pairing.expiresAt.getTime(),
        }
        return json(body, { status: 201, headers: noStore })
      },
    },
    {
      method: "GET",
      path: "/v1/pairings/:id",
      handler: async (context) => {
        deviceOf(context)
        const pairing = await readPairing(deps.db, idOf(context, "pairing"))
        if (pairing === null) throw notFound("pairing")
        const body: PairingStatus = {
          id: pairing.id,
          kind: pairing.kind,
          state: stateOf(pairing, new Date()),
          expiresAt: pairing.expiresAt.getTime(),
          usedBy: pairing.usedBy,
        }
        return json(body, { headers: noStore })
      },
    },
    {
      method: "DELETE",
      path: "/v1/pairings/:id",
      handler: async (context) => {
        deviceOf(context)
        const id = idOf(context, "pairing")
        if (!(await endPairing(deps.db, id, new Date()))) {
          throw notFound("pairing")
        }
        return noContent()
      },
    },
    {
      method: "GET",
      path: "/v1/devices",
      handler: async (context) => {
        const current = deviceOf(context)
        const now = new Date()
        const devices = (await listCredentials(deps.db))
          .filter((row) => row.kind === "device")
          .map((row) => deviceRow(row, current, now))
        return json({ devices }, { headers: noStore })
      },
    },
    {
      // Sign out (spec 5.5): the device that asks removes its own credential.
      // `current` is a name, not an id, so this route comes before the one
      // with `:id`. The guard checked the credential, and the Origin of a
      // request that carries the cookie.
      method: "DELETE",
      path: "/v1/devices/current",
      handler: async (context) => {
        const current = deviceOf(context)
        await removeAndClose(() => removeCredential(deps.db, current, "device"))
        return noContent({ "set-cookie": clearedSessionCookie })
      },
    },
    {
      method: "PATCH",
      path: "/v1/devices/:id",
      handler: async (context) => {
        const current = deviceOf(context)
        const id = idOf(context, "device")
        const { name } = parseBody(
          deviceRenameSchema,
          await readBody(context.request, maxBodyBytes),
        )
        const row = await renameDevice(deps.db, id, name)
        if (row === null) throw notFound("device")
        return json(deviceRow(row, current, new Date()), { headers: noStore })
      },
    },
    {
      // The owner may remove each device: another one, the current one and
      // the last one (spec 5.10). The id must name a device: a runner goes
      // through its own path.
      method: "DELETE",
      path: "/v1/devices/:id",
      handler: async (context) => {
        const current = deviceOf(context)
        const id = idOf(context, "device")
        if (
          !(await removeAndClose(() => removeCredential(deps.db, id, "device")))
        ) {
          throw notFound("device")
        }
        // A device that removes itself by its id signs out.
        return noContent(
          id === current ? { "set-cookie": clearedSessionCookie } : {},
        )
      },
    },
    {
      method: "GET",
      path: "/v1/runners/access",
      handler: async (context) => {
        deviceOf(context)
        const now = new Date()
        const runners = (await listCredentials(deps.db))
          .filter((row) => row.kind === "runner")
          .map((row) => runnerRow(row, now))
        return json({ runners }, { headers: noStore })
      },
    },
    {
      // The id is the runner id of the runner spec, not the credential id. A
      // runner id is text, so no uuid check: the query takes it as a value.
      method: "DELETE",
      path: "/v1/runners/:id/access",
      handler: async (context) => {
        deviceOf(context)
        const runnerId = context.params.id ?? ""
        if (
          !(await removeAndClose(
            () =>
              removeRunnerCredential(deps.db, runnerId, {
                close: (id) => connections.close(id),
              }),
            deps.line,
          ))
        ) {
          throw new HttpError(404, "not_found", "No paired runner has this id.")
        }
        return noContent()
      },
    },
    {
      // A runner removes itself with its own credential. A runner path, as
      // the line and the two file paths are (spec 5.10).
      method: "DELETE",
      path: "/v1/runners/current",
      runnerPath: true,
      handler: async ({ credentialId }) => {
        if (credentialId === null) {
          throw new HttpError(
            403,
            "forbidden",
            "This path takes a runner credential.",
          )
        }
        await removeAndClose(
          () =>
            removeCredential(deps.db, credentialId, "runner", {
              close: (id) => connections.close(id),
            }),
          deps.line,
        )
        return noContent()
      },
    },
  ]
}
