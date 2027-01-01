// The door of the runner (no server spec 5.1): a second listener, on
// 127.0.0.1 only, for the paired devices. It is off until the owner turns it
// on. The HTTPS front of the owner, such as Tailscale Serve, reaches it, and
// it answers with the handler of the socket.
//
// Each request passes these checks, in this order:
//
// 1. The `Host` is the public origin, so no page reaches the door under a
//    name of its own that points at 127.0.0.1.
// 2. A line of `DOOR_PATHS` names the path. Else the page and its files
//    answer (`door-page.ts`), with no credential and no data, or a 404.
// 3. The `Origin`, when the request names one. It is compared with the stored
//    origins only: behind two proxies `X-Forwarded-Proto` said http (measured
//    by the gate of the spec), and any client can write such a header.
// 4. The credential, in the cookie of a browser or as a bearer. Only a redeem,
//    the versions before it and the check of the origin (`door-check.ts`) need
//    none. A write with a
//    cookie must name its origin.
//
// One other origin may read the door: the home, whose page shows each machine
// of the owner (no server spec 5.7). The owner names it over the socket. Its
// requests carry a bearer, and the door reads no cookie of them: two machines
// of one network can be one site, so the browser could send the cookie of this
// door with a request of the other page.
//
// A body can take seconds, and the owner can remove the device or change the
// door meanwhile. So a request that waited for its body passes `standing`
// again, with no wait between that check and the act.
//
// The handler of the socket trusts its caller. So the door gives it a new
// request with a few named headers, never the one of the device, and its
// credential stays here. No line of the log holds a code or a credential.
import {
  ACCESS_REFUSAL,
  COMMANDS_HEADER,
  DOOR_PORT,
  deviceRedeemSchema,
  doorMachinePutSchema,
  doorMachineSchema,
  doorPatchSchema,
  doorServeBodySchema,
  fileBodyDeadlineMs,
  fileLimits,
  AUTOMATIONS_VERSION_HEADER,
  machineOriginSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  type DeviceList,
  type Door,
  type DoorCheck,
  type DoorMachinePut,
  type DoorMachines,
  type DoorPatch,
  type DoorServe,
  type DoorState,
  type DoorTailscale,
  type MachineOrigins,
  type PairVersions,
} from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs"
import { statfs } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"

import {
  bearerOf,
  isJson,
  sessionCookie,
  sessionOf,
} from "../../shared/access/session"
import { deviceRow } from "./access-paths"
import { WRITE_KEY_HEADER } from "./automation-paths"
import { DOOR_CHECK_PATH, doorChecks } from "./door-check"
import {
  foldersOff,
  folderRefusal,
  pathTooLong,
  readFolder,
} from "./door-folder"
import { openDoorPage } from "./door-page"
import { DOOR_COMMANDS, doorPath, type DoorPath } from "./door-paths"
import { boundStream, DOOR_STREAM, type DoorStreamBounds } from "./door-stream"
import { withoutSteps } from "./new-thread"
import {
  because,
  readTailscale,
  startServing,
  stopServing,
  type FindTailscale,
} from "./tailscale"

import type { Access } from "../access/access"
import type { PushRequest } from "../push/paths"
import type { Repositories } from "../repositories/list"

/** The settings of the door, in the data folder of the runner. */
export const DOOR_FILE = "door.json"

/** The only address of the door. No setting changes it. */
const LOOPBACK = "127.0.0.1"

/**
 * An idle connection ends after this. It is more than the 90s that a Go
 * front, such as Tailscale Serve or Caddy, keeps one, so the front closes
 * first. A stream sets `STREAM_IDLE_S`.
 */
const IDLE_S = 120

/** Four keepalives. The default of Bun (10s) ends a quiet stream. */
const STREAM_IDLE_S = 60

/** How long a JSON body may take. */
const BODY_MS = 10_000

/**
 * The redeem bodies that the door reads at one time. A redeem needs no
 * credential, so without a cap a stranger could hold any number of them open.
 * The bodies hold at most 1 MiB together.
 */
export const DOOR_REDEEMS = 256

/** The free disk that an upload keeps. */
const MIN_FREE_BYTES = 4 * 1024 ** 3

/** The wait before the next try of a port that is taken. */
const RETRY_MS = 15_000

const doorFileSchema = z.object({
  on: z.boolean(),
  port: doorPatchSchema.shape.port.unwrap(),
  origin: doorPatchSchema.shape.origin.unwrap(),
  /**
   * The ports that the door had before, the newest first. A rule of the front
   * can still point at one of them (`tailscale.ts`).
   */
  oldPorts: z.array(z.number()).default([]),
  /** The origin whose page may read this machine with a bearer. */
  home: machineOriginSchema.nullable().default(null),
  /** The other machines of the owner, which the page of this door may read. */
  machines: z.array(doorMachineSchema).default([]),
})
type DoorSettings = z.infer<typeof doorFileSchema>

const OFF: DoorSettings = {
  on: false,
  port: DOOR_PORT,
  origin: null,
  oldPorts: [],
  home: null,
  machines: [],
}

/** More changes of the port than an owner makes before the front follows. */
const OLD_PORTS = 8

/** More machines than an owner has. The page gets each one in a header. */
const MACHINES = 64

/** What the door adds to each answer, unless the handler set it. */
const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
} as const

/** The headers of a device that the handler reads. */
const PASSED_HEADERS = [
  PROTOCOL_VERSION_HEADER,
  COMMANDS_HEADER,
  "last-event-id",
  "content-type",
  WRITE_KEY_HEADER,
] as const

/** How long a browser keeps the answer of a preflight. Chromium cuts at 2h. */
const PREFLIGHT_S = 600

/** The request headers that the page of the home may send. */
const HOME_HEADERS = ["authorization", ...PASSED_HEADERS].join(", ")

/**
 * The answer headers that the web app reads, beside the ones that a browser
 * always shows: the version of the automations, and when a refused stream may
 * come back.
 */
const SHOWN_HEADERS = [AUTOMATIONS_VERSION_HEADER, "retry-after"].join(", ")

export type RunnerDoor = {
  /** The settings and the live state, for `GET /v1/door`. */
  state(): Door
  /**
   * Writes the settings, then starts or stops the listener. A door that is on
   * with no origin throws a `DoorRefused`, and changes nothing.
   */
  change(patch: DoorPatch): Promise<Door>
  /** The origin of the home, or null. */
  home(): string | null
  /** A new home, or none, ends each connection of the door. */
  setHome(origin: string | null): Promise<void>
  machines(): DoorMachines
  /** Writes, replaces or removes one machine. Throws a `DoorRefused` when full. */
  setMachine(machine: DoorMachinePut): Promise<DoorMachines>
  /** Asks the public origin for this runner, for `POST /v1/door/check`. */
  check(): Promise<DoorCheck>
  /** What Tailscale does for the door, for `GET /v1/door/tailscale`. */
  tailscale(): Promise<DoorTailscale>
  /**
   * Makes or removes the rule of Tailscale that leads to the door, for
   * `POST /v1/door/tailscale`.
   */
  serve(on: boolean): Promise<DoorServe>
  /** Stops the listener and each open stream. The settings stay. */
  stop(): Promise<void>
}

/** A change of the settings that the door does not take. */
export class DoorRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DoorRefused"
  }
}

export type DoorOptions = {
  /** The data folder of the runner. */
  folder: string
  access: Access
  /** The handler of the socket. */
  handle: (request: Request) => Promise<Response>
  /** The answer of a push path, for the device that asks (runner/push). */
  push: (request: PushRequest) => Response
  /** The owner turned the door on or off, and it is done. */
  onSwitch?: () => void
  /** The add of a folder, and whether the owner lets a device do it. */
  folders: { on: () => boolean; add: Repositories["addForDevice"] }
  /** The folder of the web build, for a test. */
  web?: string
  /** Shorter bounds, for a test. */
  bounds?: Partial<DoorStreamBounds & { retryMs: number }>
  /** More roots that the check of the origin trusts, for a test. */
  ca?: readonly string[]
  /** Finds the Tailscale command. A test never runs the one of the machine. */
  tailscale?: FindTailscale
}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function problem(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json({ code, message }, { status, headers })
}

const tooLarge = (max: number) =>
  problem(413, "body_too_large", `The body is larger than ${max} bytes.`)

const signinRequired = () =>
  problem(
    401,
    ACCESS_REFUSAL.signinRequired,
    "Pair this device with the runner.",
    { "www-authenticate": "Bearer" },
  )

/**
 * The settings of the file. With no file, or with one that does not parse,
 * the door is off: a damaged file never opens it.
 */
function readSettings(file: string): DoorSettings {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`The door stays off: ${textOf(error)}`)
    }
    return OFF
  }
  try {
    return doorFileSchema.parse(JSON.parse(text))
  } catch {
    console.error(`The door stays off: ${file} holds no settings of a door.`)
    return OFF
  }
}

/** Writes the settings whole or not at all, with mode 0600. */
function writeSettings(file: string, settings: DoorSettings): void {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    const handle = openSync(temp, "wx", 0o600)
    try {
      writeSync(handle, `${JSON.stringify(settings)}\n`)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/**
 * The bytes of a body, or the refusal of one that is too large or slow. A
 * `stop` that aborts ends the read with 429.
 */
async function readBody(
  request: Request,
  max: number,
  stop?: AbortSignal,
): Promise<Uint8Array | Response> {
  if (Number(request.headers.get("content-length") ?? 0) > max) {
    return tooLarge(max)
  }
  const reader = request.body?.getReader()
  if (reader === undefined) return new Uint8Array(0)
  let refusal: Response | null = null
  const end = (answer: Response) => {
    refusal ??= answer
    reader.cancel().catch(() => undefined)
  }
  const timer = setTimeout(
    () => end(problem(408, "timeout", "The body took too long.")),
    BODY_MS,
  )
  const stopped = () =>
    end(
      problem(429, "redeem_limit", "Too many devices pair now. Try again.", {
        "retry-after": "1",
      }),
    )
  stop?.addEventListener("abort", stopped, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (refusal !== null) return refusal
      if (done) return Buffer.concat(chunks)
      size += value.byteLength
      if (size > max) {
        reader.cancel().catch(() => undefined)
        return tooLarge(max)
      }
      chunks.push(value)
    }
  } catch {
    return problem(400, "body_invalid", "The body ended early.")
  } finally {
    clearTimeout(timer)
    stop?.removeEventListener("abort", stopped)
  }
}

/** The JSON of a body, or its refusal. Undefined for a path with no body. */
async function readJson(
  request: Request,
  line: DoorPath,
  stop?: AbortSignal,
): Promise<{ value: unknown } | Response> {
  // A form of another site cannot send this type.
  if (!isJson(request.headers.get("content-type"))) {
    return problem(
      415,
      "unsupported_media_type",
      "The body must be application/json.",
    )
  }
  const bytes = await readBody(request, line.maxBody ?? 0, stop)
  if (bytes instanceof Response) return bytes
  if (line.maxBody === undefined) return { value: undefined }
  try {
    return { value: JSON.parse(new TextDecoder().decode(bytes)) as unknown }
  } catch {
    return problem(400, "body_invalid", "The body is not JSON.")
  }
}

/** A body that `end` breaks off with an error, for the one who reads it. */
function endableBody(body: ReadableStream<Uint8Array>): {
  body: ReadableStream<Uint8Array>
  end: () => void
} {
  const reader = body.getReader()
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let ended = false
  return {
    end() {
      if (ended) return
      ended = true
      controller?.error(new Error("The door ended the body."))
      reader.cancel().catch(() => undefined)
    },
    body: new ReadableStream<Uint8Array>({
      start(created) {
        controller = created
      },
      async pull(created) {
        const next = await reader.read()
        if (ended) return
        if (!next.done) return created.enqueue(next.value)
        ended = true
        created.close()
      },
      cancel(reason) {
        ended = true
        return reader.cancel(reason)
      },
    }),
  }
}

/** Runs each work after the one before it. */
function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve()
  return (work) => {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }
}

export function openDoor(options: DoorOptions): RunnerDoor {
  const { folder, access, handle, push, folders } = options
  const file = join(folder, DOOR_FILE)
  const bounds = { ...DOOR_STREAM, retryMs: RETRY_MS, ...options.bounds }
  const checks = doorChecks({ ca: options.ca })
  const page = openDoorPage(
    () => [...new Set(settings.machines.map(({ origin }) => origin))],
    options.web,
  )
  let settings = readSettings(file)
  let state: DoorState = "off"
  let server: Bun.Server<undefined> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  /** The open streams of each device. */
  const streams = new Map<string, Set<() => void>>()
  /** Ends each upload in flight, for a door that closes. */
  const uploads = new Set<() => void>()
  /** The redeems whose body the door reads, the oldest first. */
  const redeems = new Set<AbortController>()
  /** The bytes of the uploads in flight, which the disk does not show yet. */
  let reserved = 0

  /**
   * Null while a request may still act, else its refusal: the owner closed
   * the door, moved it to another port or origin, or removed the device.
   */
  function standing(
    from: Bun.Server<undefined>,
    device: string | null,
    credential: string | null,
  ): Response | null {
    // Each of those changes starts a new listener, or none.
    if (from !== server) {
      return problem(503, "door_closed", "The door closed or moved.")
    }
    if (device === null) return null
    return credential !== null && access.check(credential) === device
      ? null
      : signinRequired()
  }

  /** The request that the handler of the socket gets. */
  function forward(
    request: Request,
    url: URL,
    body?: { value: Uint8Array | string | ReadableStream; length?: string },
  ): Promise<Response> {
    const headers = new Headers()
    for (const name of PASSED_HEADERS) {
      const value = request.headers.get(name)
      if (value !== null) headers.set(name, value)
    }
    if (body?.length !== undefined) headers.set("content-length", body.length)
    return handle(
      new Request(`http://runner${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        signal: request.signal,
        ...(body === undefined ? {} : { body: body.value, duplex: "half" }),
      }),
    )
  }

  async function stream(
    request: Request,
    url: URL,
    device: string,
    from: Bun.Server<undefined>,
  ): Promise<Response> {
    const open = streams.get(device) ?? new Set()
    if (open.size >= DOOR_STREAM.max) {
      return problem(
        429,
        "stream_limit",
        `A device can hold ${DOOR_STREAM.max} streams at one time.`,
        // Spread, so the streams of one app do not come back together.
        { "retry-after": String(5 + Math.floor(Math.random() * 6)) },
      )
    }
    // The place counts before the wait for the handler, so requests at one
    // time cannot pass the limit together.
    let gone = false
    let closeBody: (() => void) | null = null
    let leave: (() => void) | null = null
    const end = () => {
      gone = true
      open.delete(end)
      if (open.size === 0 && streams.get(device) === open) {
        streams.delete(device)
      }
      request.signal.removeEventListener("abort", end)
      leave?.()
      closeBody?.()
    }
    open.add(end)
    streams.set(device, open)
    request.signal.addEventListener("abort", end, { once: true })
    // It runs `end` at once for a device that was removed after its check.
    leave = access.onRemoved(device, end)
    let response: Response
    try {
      response = await forward(request, url)
    } catch (error) {
      end()
      throw error
    }
    if (gone) {
      await response.body?.cancel()
      return signinRequired()
    }
    if (!response.ok || response.body === null) {
      end()
      return response
    }
    from.timeout(request, STREAM_IDLE_S)
    const bound = boundStream(response.body, bounds, end)
    closeBody = bound.close
    return new Response(bound.body, { headers: response.headers })
  }

  /** An upload, with bounds on its size, its time and the free disk. */
  async function upload(
    request: Request,
    url: URL,
    device: string,
  ): Promise<Response> {
    const header = request.headers.get("content-length")
    if (header === null || !/^\d{1,15}$/.test(header)) {
      return problem(
        411,
        "length_required",
        "The upload needs a Content-Length.",
      )
    }
    const length = Number(header)
    if (length > fileLimits.fileBytes) {
      return problem(
        413,
        "file_too_large",
        `A file can be at most ${fileLimits.fileBytes / 1024 ** 2} MiB.`,
      )
    }
    if (request.body === null || length === 0) {
      return problem(400, "body_invalid", "The file is empty.")
    }
    reserved += length
    let refusal: Response | null = null
    const { body, end } = endableBody(request.body)
    const stop = (answer: Response) => {
      refusal ??= answer
      end()
    }
    // A body that trickles would hold its place on the disk.
    const timer = setTimeout(
      () => stop(problem(408, "timeout", "The upload took too long.")),
      fileBodyDeadlineMs(length),
    )
    const leave = access.onRemoved(device, () => stop(signinRequired()))
    const closed = () =>
      stop(problem(503, "door_closed", "The door closed or moved."))
    uploads.add(closed)
    try {
      const disk = await statfs(folder).catch(() => null)
      if (
        disk !== null &&
        disk.bavail * disk.frsize - reserved < MIN_FREE_BYTES
      ) {
        stop(
          problem(
            507,
            "insufficient_storage",
            "The disk of this machine would fall under 4 GB free.",
          ),
        )
      }
      if (refusal !== null) return refusal
      const response = await forward(request, url, {
        value: body,
        length: header,
      })
      return refusal ?? response
    } finally {
      reserved -= length
      uploads.delete(closed)
      clearTimeout(timer)
      leave()
    }
  }

  /** A new folder with a mark. The switch answers before the body is read. */
  async function addFolder(
    request: Request,
    line: DoorPath,
    stands: () => Response | null,
  ): Promise<Response> {
    if (!folders.on()) return foldersOff()
    const json = await readJson(request, line)
    if (json instanceof Response) {
      // Only the path can make this body too large.
      return json.status === 413 ? pathTooLong() : json
    }
    const now = () => stands() ?? (folders.on() ? null : foldersOff())
    const refusal = now()
    if (refusal !== null) return refusal
    const named = readFolder(json.value)
    if (named instanceof Response) return named
    const added = await folders.add(named, {
      // A page that no longer waits says that the add failed.
      may: () => now() === null && !request.signal.aborted,
    })
    if ("refused" in added) {
      return added.refused === "stopped"
        ? (now() ?? foldersOff())
        : folderRefusal(added.refused, named)
    }
    // The trace of who widened the trust. No name of the device: it chose it.
    console.log("A paired device added a trusted folder through the door.")
    return Response.json(withoutSteps(added.row))
  }

  async function redeem(
    request: Request,
    line: DoorPath,
    from: Bun.Server<undefined>,
    ofHome: boolean,
  ): Promise<Response> {
    // Over the cap, the oldest one ends and not the new one: a stranger who
    // holds each place with a slow body would keep the owner's phone out.
    const place = new AbortController()
    redeems.add(place)
    if (redeems.size > DOOR_REDEEMS) {
      const [oldest] = redeems
      if (oldest !== undefined) {
        redeems.delete(oldest)
        oldest.abort()
      }
    }
    let json: { value: unknown } | Response
    try {
      json = await readJson(request, line, place.signal)
    } finally {
      redeems.delete(place)
    }
    if (json instanceof Response) return json
    const refusal = standing(from, null, null)
    if (refusal !== null) return refusal
    const body = deviceRedeemSchema.safeParse(json.value)
    if (!body.success) {
      return problem(
        400,
        "body_invalid",
        "The body must be { code, kind: device, client, name }.",
      )
    }
    const { code, client, name } = body.data
    const browser = client === "browser"
    // A page always sends this header with another value than `none`. One that
    // asks for the credential in the body would get a secret that a script
    // can read (sign-in issue 07, item 8).
    const site = request.headers.get("sec-fetch-site")
    if (site !== null && site !== "none" && !browser) {
      return problem(
        400,
        "body_invalid",
        "A browser redeems a code with the client browser.",
      )
    }
    // A browser that pairs again gets a new credential. No device can use the
    // old one, so it goes from the list. The page of the home holds its own
    // as a bearer.
    const session = ofHome
      ? bearerOf(request.headers.get("authorization"))
      : browser
        ? sessionOf(request)
        : null
    const replaces = session === null ? null : access.check(session)
    const made = access.redeem({ code, client, name, replaces })
    if (!made.ok) {
      return made.error === "pairing_limit"
        ? problem(
            429,
            ACCESS_REFUSAL.pairingLimit,
            "Too many failed tries. Wait a minute, then try again.",
            { "retry-after": "60" },
          )
        : problem(
            400,
            ACCESS_REFUSAL.pairingInvalid,
            "This code does not work. It is wrong, used or ended.",
          )
    }
    console.log("A new device paired through the door.")
    const answer = { id: made.device, kind: "device" }
    // The page of the home gets it in the body: no cookie of this door counts
    // in a request of another origin.
    if (!browser || ofHome) {
      return Response.json({ ...answer, credential: made.credential })
    }
    return Response.json(answer, {
      headers: { "set-cookie": sessionCookie(made.credential) },
    })
  }

  async function answer(
    request: Request,
    from: Bun.Server<undefined>,
  ): Promise<Response> {
    const { origin, home } = settings
    const host = request.headers.get("host")?.toLowerCase()
    if (origin === null || host !== new URL(origin).host) {
      return problem(403, "host_refused", "This Host is not allowed.")
    }
    const url = new URL(request.url)
    // A browser names the origin of the page in each write and in each request
    // to another origin, and no page can change it.
    const named = request.headers.get("origin")
    const foreign = named !== null && named !== origin
    const ofHome = foreign && named === home
    if (request.method === "OPTIONS" && ofHome) {
      const method = request.headers.get("access-control-request-method") ?? ""
      const asked = doorPath(method, url.pathname)
      if (asked !== null && asked.serve !== "folder") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-methods": method,
            "access-control-allow-headers": HOME_HEADERS,
            "access-control-max-age": String(PREFLIGHT_S),
          },
        })
      }
    }
    const line = doorPath(request.method, url.pathname)
    if (line === null) {
      return (
        (await page(request, url)) ??
        problem(404, "path_unknown", "No such path.")
      )
    }

    // The page of the home gets no folder on this machine: it shows no form for
    // one, and a mark lets the hooks of a folder run.
    if (foreign && (!ofHome || line.serve === "folder")) {
      return problem(403, "origin_refused", "This Origin is not allowed.")
    }
    const bearer = bearerOf(request.headers.get("authorization"))
    const credential = bearer ?? (foreign ? null : sessionOf(request))
    let device: string | null = null
    if (line.public !== true) {
      device = credential === null ? null : access.check(credential)
      if (device === null) return signinRequired()
    }

    // A client that is no browser sends its credential as a bearer and names no
    // origin. A cookie always comes from a browser, so its write names one.
    const nameless =
      named === null &&
      request.method !== "GET" &&
      line.public !== true &&
      bearer === null
    if (nameless) {
      return problem(403, "origin_refused", "This Origin is not allowed.")
    }

    if (line.serve === "redeem") return redeem(request, line, from, ofHome)
    if (line.serve === "versions") {
      const versions: PairVersions = {
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      }
      return Response.json(versions)
    }
    if (line.serve === "check") {
      const proof = checks.proof(url.pathname.slice(DOOR_CHECK_PATH.length + 1))
      return proof === null
        ? problem(404, "path_unknown", "No such path.")
        : Response.json({ proof })
    }
    // No other line is public.
    if (device === null) return signinRequired()
    switch (line.serve) {
      case "stream":
        return stream(request, url, device, from)
      case "upload":
        return upload(request, url, device)
      case "folder":
        return addFolder(request, line, () =>
          standing(from, device, credential),
        )
      case "device": {
        // Its own row, and no word of the others.
        const own = device
        const list: DeviceList = {
          devices: access
            .devices()
            .filter(({ id }) => id === own)
            .map((row) => deviceRow(row, true)),
        }
        return Response.json(list)
      }
      case "leave": {
        const json = await readJson(request, line)
        if (json instanceof Response) return json
        const refusal = standing(from, device, credential)
        if (refusal !== null) return refusal
        // Its streams end, and its push subscription goes with its row.
        access.remove(device)
        console.log("A device signed itself out through the door.")
        return new Response(null, { status: 204 })
      }
      case "machines": {
        const list: MachineOrigins = {
          machines: settings.machines.map((machine) => machine.origin),
        }
        return Response.json(list)
      }
      case "push": {
        let body: unknown = null
        if (line.maxBody !== undefined) {
          const json = await readJson(request, line)
          if (json instanceof Response) return json
          body = json.value
        }
        const refusal = standing(from, device, credential)
        if (refusal !== null) return refusal
        return push({
          method: request.method,
          pathname: url.pathname,
          device,
          // A tap opens the page that subscribed.
          origin: ofHome ? named : origin,
          body,
        })
      }
      default: {
        if (request.method === "GET") return forward(request, url)
        const json = await readJson(request, line)
        if (json instanceof Response) return json
        if (line.serve === "command") {
          const type = (json.value as { type?: unknown } | null)?.type
          if (typeof type !== "string" || !DOOR_COMMANDS.has(type)) {
            return problem(
              403,
              "command_refused",
              "A paired device cannot send this command.",
            )
          }
        }
        // The default mode is the widest one of a run with nobody present, and
        // it stays after the device is removed. So only the socket widens it.
        if (
          line.serve === "automation-settings" &&
          typeof json.value === "object" &&
          json.value !== null &&
          Object.hasOwn(json.value, "modes")
        ) {
          const code = "modes_refused"
          const message =
            "A paired device cannot change the default mode of automations. Change it on the machine that runs the agents."
          // The shape that the Automations page reads (./automation-paths.ts).
          return Response.json({ error: { code, message } }, { status: 403 })
        }
        const refusal = standing(from, device, credential)
        if (refusal !== null) return refusal
        if (json.value === undefined) return forward(request, url)
        // Written again from what the door read, so the handler cannot read
        // another command from the same bytes.
        return forward(request, url, { value: JSON.stringify(json.value) })
      }
    }
  }

  async function serve(
    request: Request,
    from: Bun.Server<undefined>,
  ): Promise<Response> {
    const { home } = settings
    let response: Response
    try {
      response = await answer(request, from)
    } catch (error) {
      console.error(`The door failed to answer: ${textOf(error)}`)
      response = problem(500, "runner_failed", "The runner failed to answer.")
    }
    // On the answer itself: a new one would lose the length of a file.
    for (const [name, value] of Object.entries(HEADERS)) {
      if (!response.headers.has(name)) response.headers.set(name, value)
    }
    // Null for a host that is no host, such as `a b`: the door refused it.
    if (URL.parse(request.url)?.pathname.startsWith("/v1/")) {
      // On each answer, or a browser could give a kept file without the
      // headers of the home to the page of the home.
      response.headers.append("vary", "Origin")
      if (home !== null && request.headers.get("origin") === home) {
        // The stored value, and never a word about credentials: the browser
        // then hides the answer of a request that carries a cookie.
        response.headers.set("access-control-allow-origin", home)
        response.headers.set("access-control-expose-headers", SHOWN_HEADERS)
      }
    }
    return response
  }

  /** Listens, when the settings say so. A port that is taken gets more tries. */
  function start(): void {
    if (stopped || !settings.on || server !== null) return
    const before = state
    try {
      server = Bun.serve({
        hostname: LOOPBACK,
        port: settings.port,
        idleTimeout: IDLE_S,
        // The largest upload. Each other path has a limit of its own.
        maxRequestBodySize: fileLimits.fileBytes + 1024,
        development: false,
        fetch: serve,
      })
      state = "on"
      console.log(`The door listens on ${LOOPBACK}:${settings.port}.`)
    } catch (error) {
      const taken = (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      state = taken ? "port_taken" : "failed"
      if (state !== before) {
        console.error(`The door cannot listen: ${textOf(error)}`)
      }
      retry = setTimeout(start, bounds.retryMs)
    }
  }

  async function close(): Promise<void> {
    if (retry !== null) clearTimeout(retry)
    retry = null
    const old = server
    server = null
    state = "off"
    for (const open of streams.values()) for (const end of open) end()
    for (const end of uploads) end()
    if (old === null) return
    await old.stop(true)
    console.log("The door is closed.")
  }

  const view = (): Door => {
    const { on, port, origin } = settings
    return { on, port, origin, state }
  }

  async function change(patch: DoorPatch): Promise<Door> {
    const port = patch.port ?? settings.port
    await use({
      ...settings,
      on: patch.on ?? settings.on,
      port,
      oldPorts:
        port === settings.port
          ? settings.oldPorts
          : [settings.port, ...settings.oldPorts]
              .filter((old, at, all) => old !== port && all.indexOf(old) === at)
              .slice(0, OLD_PORTS),
      origin: patch.origin === undefined ? settings.origin : patch.origin,
    })
    return view()
  }

  /** Writes the settings, and starts a new listener when they need one. */
  async function use(next: DoorSettings): Promise<void> {
    if (next.on && next.origin === null) {
      throw new DoorRefused("The door needs its public origin to be on.")
    }
    const isSwitch = next.on !== settings.on
    writeSettings(file, next)
    // Another origin or home starts a new listener too, so no request that
    // passed the checks of the old one still acts, and its streams end.
    const stays =
      server !== null &&
      next.on &&
      next.port === settings.port &&
      next.origin === settings.origin &&
      next.home === settings.home
    settings = next
    if (!stays) {
      await close()
      start()
    }
    if (isSwitch) options.onSwitch?.()
  }

  async function setHome(home: string | null): Promise<void> {
    if (home === settings.home) return
    await use({ ...settings, home })
    console.log(
      home === null
        ? "No page of another machine reads this one now."
        : `The page of ${home} may read this machine now.`,
    )
  }

  const machines = (): DoorMachines => ({ machines: [...settings.machines] })

  async function setMachine(put: DoorMachinePut): Promise<DoorMachines> {
    const { key, origin } = put
    const old = settings.machines.find((machine) => machine.key === key)
    if ((old?.origin ?? null) === origin) return machines()
    const rest = settings.machines.filter((machine) => machine.key !== key)
    if (origin !== null && rest.length >= MACHINES) {
      throw new DoorRefused(`The page can read at most ${MACHINES} machines.`)
    }
    await use({
      ...settings,
      machines: origin === null ? rest : [...rest, { key, origin }],
    })
    // The trace of who may be read: the page sends data only to these.
    console.log(
      origin === null
        ? `The page cannot read ${old?.origin} now (${key}).`
        : `The page may read ${origin} now (${key}).`,
    )
    return machines()
  }

  async function check(): Promise<DoorCheck> {
    const { origin, port } = settings
    if (state === "port_taken") {
      return {
        result: "off",
        message: `Another program uses port ${port} of this machine.`,
      }
    }
    if (state !== "on" || origin === null) {
      return { result: "off", message: "The phone access is off." }
    }
    return checks.run(origin, port)
  }

  // One change at a time: a stop waits for its connections.
  const serial = oneAtATime()
  // Tailscale can take some seconds, and no change of the door waits for it.
  const tailscaleTurn = oneAtATime()

  /**
   * Whether the port of the door is the door's or free. With a rule of
   * Tailscale, another program at that port would be open to the network.
   */
  async function ownPort(): Promise<boolean> {
    if (server !== null) return true
    try {
      const probe = Bun.serve({
        hostname: LOOPBACK,
        port: settings.port,
        fetch: () => new Response(null, { status: 503 }),
      })
      await probe.stop(true)
      return true
    } catch {
      return false
    }
  }

  async function startTailscale(): Promise<DoorServe> {
    const asked = settings
    if (!(await serial(ownPort))) {
      return {
        door: view(),
        tailscale: await readTailscale(asked, options.tailscale),
        problem: because(
          `Another program uses port ${asked.port} of this machine. Pick another local port first.`,
        ),
      }
    }
    const { tailscale, problem: refused } = await startServing(
      asked,
      async (origin) =>
        (await checks.run(origin, asked.port)).result !== "no_answer",
      options.tailscale,
    )
    if (refused !== null) return { door: view(), tailscale, problem: refused }
    const served = await serial(async (): Promise<DoorServe | null> => {
      const { port, origin } = settings
      if (stopped || port !== asked.port) return null
      // An address that the owner gave stays, such as one of their own proxy.
      const door =
        origin === null || origin === tailscale.origin
          ? await change({ origin: tailscale.origin, on: true })
          : view()
      return { door, tailscale, problem: null }
    })
    if (served !== null) return served
    // The rule leads to a port that the door left, where another program can
    // listen now.
    const undone = await stopServing(asked, options.tailscale)
    return {
      door: view(),
      tailscale: undone.tailscale,
      problem: because("The local port changed meanwhile. Try again."),
    }
  }

  async function stopTailscale(): Promise<DoorServe> {
    const {
      tailscale,
      problem: refused,
      removed,
    } = await stopServing(settings, options.tailscale)
    return serial(async () => {
      // Nothing answers at that address now.
      const { origin } = settings
      const door =
        !stopped && origin !== null && removed.includes(origin)
          ? await change({ origin: null, on: false })
          : view()
      return { door, tailscale, problem: refused }
    })
  }

  if (settings.on && settings.origin === null) settings = OFF
  start()

  return {
    state: view,
    change: (patch) => serial(() => change(patch)),
    home: () => settings.home,
    setHome: (origin) => serial(() => setHome(origin)),
    machines,
    setMachine: (machine) => serial(() => setMachine(machine)),
    check,
    tailscale: () => readTailscale(settings, options.tailscale),
    serve: (on) => tailscaleTurn(on ? startTailscale : stopTailscale),
    stop: () => {
      stopped = true
      return serial(close)
    },
  }
}

/**
 * The answer of `/v1/door` and of the paths under it, or null for another
 * path. Only the socket serves them: a device that could change the door could
 * give itself another origin.
 */
export async function doorSettingsPath(
  door: RunnerDoor,
  request: Request,
  url: URL,
): Promise<Response | null> {
  if (url.pathname === "/v1/door/check" && request.method === "POST") {
    return Response.json(await door.check())
  }
  if (url.pathname === "/v1/door/tailscale" && request.method === "GET") {
    return Response.json(await door.tailscale())
  }
  if (url.pathname === "/v1/door/tailscale" && request.method === "POST") {
    const body = doorServeBodySchema.safeParse(
      await request.json().catch(() => null),
    )
    if (!body.success) {
      return problem(400, "body_invalid", "The body must be { on }.")
    }
    try {
      return Response.json(await door.serve(body.data.on))
    } catch (error) {
      return problem(500, "runner_failed", textOf(error))
    }
  }
  if (url.pathname === "/v1/door/machines") {
    if (request.method === "GET") return Response.json(door.machines())
    if (request.method !== "PUT") return null
    const put = doorMachinePutSchema.safeParse(
      await request.json().catch(() => null),
    )
    if (!put.success) {
      return problem(
        400,
        "body_invalid",
        "The body must be { key, origin }, with an https origin of a plain host name, or null.",
      )
    }
    try {
      return Response.json(await door.setMachine(put.data))
    } catch (error) {
      return error instanceof DoorRefused
        ? problem(409, "machines_full", error.message)
        : problem(500, "runner_failed", textOf(error))
    }
  }
  if (url.pathname !== "/v1/door") return null
  if (request.method === "GET") return Response.json(door.state())
  if (request.method !== "PATCH") return null
  const patch = doorPatchSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!patch.success) {
    return problem(
      400,
      "body_invalid",
      "The body must be { on?, port?, origin? }, with a port from 1024 to 65535, and an https origin, or http on a loopback host.",
    )
  }
  try {
    return Response.json(await door.change(patch.data))
  } catch (error) {
    if (error instanceof DoorRefused) {
      return problem(400, "origin_missing", error.message)
    }
    // A data folder that the runner cannot write.
    return problem(500, "runner_failed", textOf(error))
  }
}
