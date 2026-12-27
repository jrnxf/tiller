// The access paths of the hub (sign-in spec 5.10, issue 07). The bugs: a
// removed device keeps reading through a stream that it opened before the
// removal, also when the command line of the host removes it. A runner
// credential makes a pairing, so a stolen runner adds access. A removed
// device still gets each push, and the device that pairs hears of itself.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateVAPIDKeys } from "web-push"

import { watchCredentialRemovals } from "../access/connections"
import { createPairing } from "../access/pairing"
import { removeCredential } from "../db/access"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { listPushSubscriptions } from "../db/push"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

import type { Notification } from "../notify/channel"
import type { ApiError } from "./api-types"

const origin = "https://tiller.example.com"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let root: string
let base: string
// Each push of the hub, with the endpoints that a send would reach then.
const pushes: { notification: Notification; endpoints: string[] }[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  root = await mkdtemp(join(tmpdir(), "access-paths-test-"))
  await writeFile(join(root, "index.html"), "<!doctype html><p>app</p>")
  const vapid = generateVAPIDKeys()
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: origin,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: "mailto:owner@example.com",
  })
  const registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  // The Web Push channel sends to each row of push_subscriptions at the
  // time of the send. This one records those rows.
  const channel = {
    name: "test",
    async send(notification: Notification) {
      const rows = await listPushSubscriptions(db)
      pushes.push({ notification, endpoints: rows.map((row) => row.endpoint) })
    },
  }
  server = startServer({
    config,
    deps: {
      db,
      channel,
      engine: engineRoutes({ config, registry, db, executor }),
    },
    staticDir: root,
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  await rm(root, { recursive: true, force: true })
})

function send(
  method: string,
  path: string,
  as: Pick<SignedIn, "authorization"> | null,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  return fetch(new URL(path, base), {
    method,
    headers: {
      origin: base,
      ...(as === null ? {} : { authorization: as.authorization }),
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

async function codeOf(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as Partial<ApiError>
  return body.error?.code
}

/**
 * Opens the live stream as a device. `ended` resolves when the stream ends.
 * An object, as an async function that returns a promise would wait for it.
 */
async function openStream(as: SignedIn): Promise<{ ended: Promise<"ended"> }> {
  const response = await send("GET", "/api/events", as)
  expect(response.status).toBe(200)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error("The stream has no body.")
  // The first bytes come at once, so the stream is open and joined.
  await reader.read()
  const ended = (async () => {
    try {
      for (;;) {
        const { done } = await reader.read()
        if (done) return "ended" as const
      }
    } catch {
      // A reset ends the stream too.
      return "ended" as const
    }
  })()
  return { ended }
}

const withinOneSecond = (ended: Promise<"ended">) =>
  Promise.race([ended, Bun.sleep(1000).then(() => "still open" as const)])

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (await check()) return
    await Bun.sleep(20)
  }
  throw new Error("The wait ran out.")
}

// "Done when" item 5, its device half.
test("a removed device keeps its open stream", async () => {
  const owner = await signIn(db)
  const lost = await signIn(db)
  const { ended } = await openStream(lost)

  const removed = await send("DELETE", `/v1/devices/${lost.id}`, owner)
  expect(removed.status).toBe(204)
  // Another device signs nothing out.
  expect(removed.headers.get("set-cookie")).toBeNull()
  expect(await withinOneSecond(ended)).toBe("ended")
  const after = await send("GET", "/api/agents", lost)
  expect([after.status, await codeOf(after)]).toEqual([401, "signin_required"])
  expect((await send("GET", "/api/agents", owner)).status).toBe(200)

  // `tiller devices remove` removes in its own process. The service hears it
  // through Postgres.
  const watcher = watchCredentialRemovals({ databaseUrl: postgres.url, db })
  const other = createDb(postgres.url)
  try {
    await waitFor(async () => {
      const rows = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE application_name = 'tiller-access-removals'
           AND query LIKE 'LISTEN%'`,
      )
      return (rows[0]?.n ?? 0) > 0
    })
    const phone = await signIn(db)
    const { ended: phoneEnded } = await openStream(phone)
    expect(await removeCredential(other, phone.id)).not.toBeNull()
    expect(await withinOneSecond(phoneEnded)).toBe("ended")
  } finally {
    await other.close()
    await watcher.stop()
  }

  // The owner may remove the current device, also the last one.
  const last = await send("DELETE", `/v1/devices/${owner.id}`, owner)
  expect(last.status).toBe(204)
  expect(last.headers.get("set-cookie")).toMatch(/Max-Age=0/)
  expect((await send("GET", "/api/agents", owner)).status).toBe(401)
})

// Spec rule 6: only the owner adds access.
test("a runner credential makes a pairing", async () => {
  const runner = await signIn(db, { runner: "mac-studio-7" })
  const device = await signIn(db)
  const refused = await send("POST", "/v1/pairings", runner, {
    body: { kind: "device" },
  })
  expect([refused.status, await codeOf(refused)]).toEqual([
    403,
    "credential_kind",
  ])
  // Nor does it read or change the access list.
  for (const [method, path] of [
    ["GET", "/v1/devices"],
    ["GET", "/v1/runners/access"],
    ["DELETE", `/v1/devices/${device.id}`],
    ["DELETE", "/v1/runners/mac-studio-7/access"],
  ] as const) {
    const response = await send(method, path, runner)
    expect([method, path, response.status]).toEqual([method, path, 403])
  }

  // A device makes one, and the device list marks the device that asks.
  const made = await send("POST", "/v1/pairings", device, {
    body: { kind: "device" },
  })
  expect(made.status).toBe(201)
  const pairing = (await made.json()) as {
    id: string
    code: string
    link: string
  }
  expect(pairing.link).toBe(`${origin}/pair#${pairing.code}`)
  const list = (await (await send("GET", "/v1/devices", device)).json()) as {
    devices: { id: string; current: boolean }[]
  }
  expect(list.devices.filter((row) => row.current)).toEqual([
    expect.objectContaining({ id: device.id }),
  ])
  const status = await send("GET", `/v1/pairings/${pairing.id}`, device)
  expect(await status.json()).toMatchObject({ state: "open", usedBy: null })
  expect(JSON.stringify(list)).not.toContain(pairing.code)

  // A runner removes itself with its own credential, and nothing else.
  const own = await send("DELETE", "/v1/runners/current", runner)
  expect(own.status).toBe(204)
  expect((await send("DELETE", "/v1/runners/current", device)).status).toBe(403)
})

test("a removed device still gets push", async () => {
  const phone = await signIn(db)
  const laptop = await signIn(db)
  const subscribe = (as: SignedIn, endpoint: string) =>
    send("POST", "/api/push/subscriptions", as, {
      body: { endpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } },
    })
  const desk = await signIn(db)
  const phoneEndpoint = "https://push.example.com/phone"
  const laptopEndpoint = "https://push.example.com/laptop"
  const deskEndpoint = "https://push.example.com/desk"
  expect((await subscribe(phone, phoneEndpoint)).status).toBe(201)
  expect((await subscribe(laptop, laptopEndpoint)).status).toBe(201)
  expect((await subscribe(desk, deskEndpoint)).status).toBe(201)

  expect((await send("DELETE", `/v1/devices/${phone.id}`, laptop)).status).toBe(
    204,
  )
  const endpoints = async () =>
    (await listPushSubscriptions(db)).map((row) => row.endpoint)
  expect(await endpoints()).not.toContain(phoneEndpoint)
  expect(await endpoints()).toContain(laptopEndpoint)

  // A signed-in browser that pairs again: its old credential goes, so it
  // gets no push of its own pairing. Each other device gets one.
  pushes.length = 0
  const { code } = await createPairing(db, { kind: "device", createdBy: null })
  const redeem = await send("POST", "/v1/pair/redeem", null, {
    body: { code, kind: "device", client: "browser", name: "Safari on iPhone" },
    headers: { cookie: laptop.cookie },
  })
  expect(redeem.status).toBe(200)
  await waitFor(async () => pushes.length > 0)
  expect(pushes).toEqual([
    {
      notification: expect.objectContaining({
        title: "A new device paired: Safari on iPhone.",
      }),
      endpoints: expect.arrayContaining([deskEndpoint]),
    },
  ])
  expect(pushes[0]?.endpoints).not.toContain(laptopEndpoint)
  expect(JSON.stringify(pushes)).not.toContain(code)
  expect((await send("GET", "/api/agents", laptop)).status).toBe(401)
})
