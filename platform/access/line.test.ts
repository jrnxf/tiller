// The checks of the sign-in spec on the line of a runner (sign-in spec 5.8,
// issue 12), end to end: a fake runner opens the real WebSocket of a server
// with its default line server, with a real runner credential in a real
// Postgres.
//
// Test 1 of the issue, "a runner credential opens the line of another
// runner", is platform/hub/line.test.ts: the check of `hello` is the default
// check of the line server.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"

import { removeRunnerCredential } from "../db/access"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { connectFakeRunner } from "../hub/fake-runner"
import { LINE_PATH } from "../hub/line"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { watchCredentialRemovals } from "./connections"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let base: string
let url: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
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
  server = startServer({
    config,
    deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  url = `ws://127.0.0.1:${server.port}${LINE_PATH}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

const hello = (runner: string) => ({
  type: "hello",
  version: PROTOCOL_VERSION,
  runner,
  name: "Test Mac",
})

/** Opens the line of `runner` and waits for its `welcome`. */
async function openLine(credential: SignedIn, runner: string) {
  const line = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello(runner),
  })
  await line.next("welcome")
  return line
}

/** The status of an upgrade of the line with this credential. */
async function upgradeStatus(credential: SignedIn): Promise<number> {
  const response = await fetch(`${base}${LINE_PATH}`, {
    headers: {
      Authorization: credential.authorization,
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    },
  })
  return response.status
}

const withinOneSecond = <T>(closed: Promise<T>) =>
  Promise.race([closed, Bun.sleep(1000).then(() => "still open" as const)])

const removedClose = { code: 4401, reason: "signin_required" }

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (await check()) return
    await Bun.sleep(20)
  }
  throw new Error("The wait ran out.")
}

// "Done when" item 5, its runner half: a removal of a runner closes its
// line within 1s, and its next connect gets 401. Each path of the removal:
// the owner, the runner itself, and the command line of the host in its own
// process.
test("a removed runner keeps its open line", async () => {
  const owner = await signIn(db)
  const removed = await signIn(db, { runner: "mac-removed" })
  const line = await openLine(removed, "mac-removed")
  const response = await fetch(`${base}/v1/runners/mac-removed/access`, {
    method: "DELETE",
    headers: { Authorization: owner.authorization, Origin: base },
  })
  expect(response.status).toBe(204)
  expect(await withinOneSecond(line.closed)).toEqual(removedClose)
  expect(await upgradeStatus(removed)).toBe(401)

  // `DELETE /v1/runners/current`: the runner leaves the hub, and its own
  // line closes too.
  const leaving = await signIn(db, { runner: "mac-leaving" })
  const own = await openLine(leaving, "mac-leaving")
  const left = await fetch(`${base}/v1/runners/current`, {
    method: "DELETE",
    headers: { Authorization: leaving.authorization },
  })
  expect(left.status).toBe(204)
  expect(await withinOneSecond(own.closed)).toEqual(removedClose)

  // Another process removes the runner. The service hears it through
  // Postgres.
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
    const far = await signIn(db, { runner: "mac-far" })
    const farLine = await openLine(far, "mac-far")
    expect(await removeRunnerCredential(other, "mac-far")).not.toBeNull()
    expect(await withinOneSecond(farLine.closed)).toEqual(removedClose)
    expect(await upgradeStatus(far)).toBe(401)
  } finally {
    await other.close()
    await watcher.stop()
  }
})
