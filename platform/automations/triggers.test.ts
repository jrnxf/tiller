// The list of what a runner must read on GitHub (event triggers spec 5.13),
// end to end: a real save through the API, a real Postgres, and a fake runner
// on the real line.

import {
  type Automation,
  type LineTriggers,
  PROTOCOL_VERSION,
  RUNNER_FEATURES,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { startServer, type HttpServer } from "../http/server"
import { connectFakeRunner } from "../hub/fake-runner"
import { LINE_PATH } from "../hub/line"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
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
let device: SignedIn

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  await runMigrations({ connectionString: postgres.url })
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
  server = startServer({ config, deps: { registry, db, executor }, port: 0 })
  device = await signIn(db)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

/** Opens the line of a Mac with these features. */
async function connect(runner: string, features: string[]) {
  const { authorization } = await signIn(db, { runner })
  const line = await connectFakeRunner(
    `ws://127.0.0.1:${server.port}${LINE_PATH}`,
    {
      authorization,
      hello: {
        type: "hello",
        version: PROTOCOL_VERSION,
        runner,
        name: "Work Mac",
        features,
      },
    },
  )
  await line.next("welcome")
  const lists = () =>
    line.received.filter(
      (frame): frame is LineTriggers => frame.type === "triggers",
    )
  let read = 0
  return {
    ...line,
    lists,
    /** The next list that the hub sends, in order. */
    async list(): Promise<unknown> {
      read += 1
      await line.next("triggers", () => lists().length >= read)
      return lists()[read - 1]?.github
    },
  }
}

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(
    `http://127.0.0.1:${server.port}/v1/automations${path}`,
    {
      method,
      headers: {
        authorization: device.authorization,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  )
  expect(response.ok).toBe(true)
  return (await response.json()) as Automation
}

const make = (
  runner: string,
  event: string,
  filter: Record<string, unknown> = {},
) =>
  call("POST", "", {
    kind: "run",
    name: "Review it",
    prompt: "A private prompt.",
    trigger: {
      kind: "event",
      source: "github",
      event,
      filter: { repository: "Octo/Shop", ...filter },
    },
    madeBy: { kind: "page" },
    runner,
    provider: "claude",
    model: "",
  })

const every = Object.values(RUNNER_FEATURES)

// Bug: the hub tells the runner nothing about a pause, a delete or a move, so
// a paused automation still costs a read each minute.
test("a paused automation still costs a read each minute", async () => {
  const mac = await connect("mac-list", every)
  const other = await connect("mac-other", every)
  // An empty list too: a runner that was away can hold an old one.
  expect(await mac.list()).toEqual([])
  expect(await other.list()).toEqual([])

  const opened = await make("mac-list", "pull_request.opened")
  const pulls = { repository: "octo/shop", events: ["pull_request.opened"] }
  expect(await mac.list()).toEqual([pulls])

  await call("POST", `/${opened.id}/pause`)
  expect(await mac.list()).toEqual([])
  await call("POST", `/${opened.id}/resume`)
  expect(await mac.list()).toEqual([pulls])
  await call("DELETE", `/${opened.id}`)
  expect(await mac.list()).toEqual([])
  await call("POST", `/${opened.id}/restore`)
  expect(await mac.list()).toEqual([pulls])

  // One entry for a repository, with each place of a check.
  await make("mac-list", "check.failed", { branch: "release" })
  const checks = { defaultBranch: false, pullRequests: false }
  const both = {
    repository: "octo/shop",
    events: ["check.failed", "pull_request.opened"],
    checks: { ...checks, branches: ["release"] },
  }
  expect(await mac.list()).toEqual([both])

  // A new name changes no list, so the next one is that of the move.
  await call("PATCH", `/${opened.id}`, { name: "Look at it" })
  await call("PATCH", `/${opened.id}`, { runner: "mac-other" })
  expect(await mac.list()).toEqual([{ ...both, events: ["check.failed"] }])
  expect(await other.list()).toEqual([pulls])

  // A Mac that comes back gets the list of now.
  mac.close()
  await mac.closed
  const back = await connect("mac-list", every)
  expect(await back.list()).toEqual([{ ...both, events: ["check.failed"] }])
  back.close()
  other.close()
})

// Bug: the hub sends the new frame to a runner that does not know it, which
// closes the line, and the owner never hears why no event starts a run.
test("an older runner closes its line on the new frame", async () => {
  const older = await connect(
    "mac-older",
    every.filter((one) => one !== RUNNER_FEATURES.triggersGithub),
  )
  const newer = await connect("mac-newer", every)
  expect(await newer.list()).toEqual([])
  const made = await make("mac-older", "issue.opened")
  expect(made).toMatchObject({
    state: "active",
    eventTrouble: "runner_too_old",
  })
  // The list of the newer Mac goes out with the same read, after the first.
  const fine = await make("mac-newer", "issue.opened")
  expect(fine.eventTrouble).toBeNull()
  expect(await newer.list()).toHaveLength(1)
  older.send({ type: "ping" })
  await older.next("pong")
  expect(older.lists()).toEqual([])
  older.close()
  newer.close()
})
