// The list of what a runner must read on GitHub (event triggers spec 5.13),
// end to end: a real save through the API, a real Postgres, and a fake runner
// on the real line.

import {
  type Automation,
  type GitHubEvent,
  gitHubEventKey,
  type LineTriggers,
  PROTOCOL_VERSION,
  RUNNER_FEATURES,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { connectFakeRunner } from "../hub/fake-runner"
import { LINE_PATH } from "../hub/line"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { subscribeAutomationChanges } from "./changes"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

import type { Notification, NotificationChannel } from "../notify/channel"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let device: SignedIn
const pushes: Notification[] = []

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
  const channel: NotificationChannel = {
    name: "test",
    send: (notification) => {
      pushes.push(notification)
      return Promise.resolve()
    },
  }
  server = startServer({
    config,
    deps: {
      db,
      channel,
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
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

/** A runner on the line that reports what it read, as the loop does. */
async function reporter(runner: string) {
  const line = await connect(runner, every)
  const { authorization } = await signIn(db, { runner })
  return {
    ...line,
    report: async (
      github: string,
      repositories: Record<string, string> = {},
      events: GitHubEvent[] = [],
    ): Promise<number> => {
      const readAt = Date.now()
      const response = await fetch(
        `http://127.0.0.1:${server.port}/v1/automations/events`,
        {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({ readAt, github, repositories, events }),
        },
      )
      expect(response.status).toBe(200)
      return readAt
    },
  }
}

test("a Mac that is signed out sends a push at each report", async () => {
  const mac = await reporter("mac-signed-out")
  // No automation needs GitHub yet, so nobody must act.
  await mac.report("signed_out")
  expect(pushes).toEqual([])

  const { id } = await make("mac-signed-out", "issue.opened")
  await Promise.all([1, 2, 3, 4].map(() => mac.report("signed_out")))
  await mac.report("missing")
  const push = {
    title: "No GitHub events on Work Mac",
    body: "Sign in to GitHub with gh auth login on Work Mac.",
    url: `/automations/${id}`,
  }
  expect(pushes).toEqual([push])

  // It ends and starts again.
  await mac.report("ok", { "octo/shop": "ok" })
  await mac.report("signed_out")
  expect(pushes).toEqual([push, push])

  // A new automation starts nothing either, and its owner has not heard so.
  await make("mac-signed-out", "pull_request.opened")
  await mac.report("signed_out")
  await mac.report("signed_out")
  expect(pushes).toHaveLength(3)
  mac.close()
})

test("the hub refuses a full report of long titles", async () => {
  const mac = await reporter("mac-full-report")
  const events = Array.from({ length: 100 }, (_, at) => {
    const event = {
      event: "issue.opened" as const,
      at: Date.now(),
      repository: "octo/shop",
      number: at + 1,
    }
    return {
      ...event,
      key: gitHubEventKey(event),
      title: "🚀".repeat(200),
      link: `https://github.com/octo/shop/issues/${event.number}`,
      private: false,
      writer: true,
      mine: false,
    }
  })
  await mac.report("ok", { "octo/shop": "ok" }, events)
  mac.close()
})

test("a repository that is readable again still shows trouble", async () => {
  const mac = await reporter("mac-no-access")
  const { id } = await make("mac-no-access", "issue.opened")
  const shown = async () => {
    const { eventTrouble, eventReadAt } = await call("GET", `/${id}`)
    return { eventTrouble, eventReadAt }
  }
  pushes.length = 0
  let changes = 0
  const stop = subscribeAutomationChanges(() => (changes += 1))
  try {
    let read = await mac.report("ok", { "octo/shop": "no_access" })
    expect(await shown()).toEqual({
      eventTrouble: "repository_no_access",
      eventReadAt: read,
    })
    expect(pushes.map(({ body }) => body)).toEqual([
      "The GitHub sign-in of Work Mac cannot read octo/shop.",
    ])

    // An issue needs no pull request, so `partial` is no trouble for it.
    changes = 0
    read = await mac.report("ok", { "octo/shop": "partial" })
    expect(await shown()).toEqual({ eventTrouble: null, eventReadAt: read })
    expect(changes).toBe(1)

    // The same state again gives a new time, and no app reads the list.
    read = await mac.report("ok", { "octo/shop": "partial" })
    expect(await shown()).toEqual({ eventTrouble: null, eventReadAt: read })
    expect(changes).toBe(1)
    expect(pushes).toHaveLength(1)

    // It is lost again, and then a second automation needs it.
    await mac.report("ok", { "octo/shop": "no_access" })
    await make("mac-no-access", "pull_request.opened")
    await mac.report("ok", { "octo/shop": "no_access" })
    await mac.report("ok", { "octo/shop": "no_access" })
    expect(pushes).toHaveLength(3)
  } finally {
    stop()
    mac.close()
  }
})
