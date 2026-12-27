// The host threads in the list of the hub (hub copy spec 5.14, issue 14),
// end to end: a device reads `GET /v1/threads` and its stream through the
// real server, with a real Postgres. Its own database, so the host rows stay
// out of the copy tests of hub-threads.test.ts.

import {
  HOST_RUNNER,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { writePullStates } from "../db/pull-states"
import { createRun } from "../db/runs"
import { snoozeThread } from "../db/threads"
import { insertWorkspace } from "../db/workspaces"
import { createLineServer } from "../hub/line"
import { publishProfileChange } from "../profile/heads"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { publishThreadChange } from "../threads/changes"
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

import type { WaitingProfile } from "../db/profile-heads"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let base: string
/** The run profiles that wait for the owner, as the host reads them. */
let waits: WaitingProfile[] = []
/** The read of the waiting profiles fails, as a host read that fails. */
let profilesFail = false

async function unused(): Promise<never> {
  throw new Error("The test reads only the waiting profiles.")
}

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
    deps: {
      db,
      line: createLineServer({ db, log: () => {} }),
      engine: engineRoutes({
        config,
        registry,
        db,
        executor,
        profiles: {
          waiting: async () => {
            if (profilesFail) throw new Error("The profile read failed.")
            return waits
          },
          view: unused,
          approve: unused,
          remove: unused,
          seen: () => undefined,
        },
      }),
    },
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function headersOf(as: SignedIn): Record<string, string> {
  return {
    origin: base,
    authorization: as.authorization,
    [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
  }
}

type Summary = {
  id: string
  runner: string
  snoozedUntil?: number | null
  pullRequests?: { number: number; state: string; repository: string }[]
}

type Frame = { event: string; data: unknown }

/**
 * The frames of the list stream, until `done` holds for the frames so far.
 * Five seconds at most.
 */
async function framesUntil(
  as: SignedIn,
  done: (frames: readonly Frame[]) => boolean,
  onOpen: () => void = () => undefined,
): Promise<Frame[]> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 5000)
  const response = await fetch(
    new URL("/v1/threads/events?host=include", base),
    {
      headers: headersOf(as),
      signal: abort.signal,
    },
  )
  expect(response.status).toBe(200)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error("The stream has no body.")
  const decoder = new TextDecoder()
  const frames: Frame[] = []
  let text = ""
  let opened = false
  try {
    for (;;) {
      const { done: end, value } = await reader.read()
      if (end) break
      text += decoder.decode(value, { stream: true })
      let cut = text.indexOf("\n\n")
      while (cut >= 0) {
        const message = text.slice(0, cut)
        text = text.slice(cut + 2)
        cut = text.indexOf("\n\n")
        const lines = message.split("\n")
        const event = lines.find((line) => line.startsWith("event: "))
        const data = lines.find((line) => line.startsWith("data: "))
        if (event !== undefined && data !== undefined) {
          frames.push({
            event: event.slice(7),
            data: JSON.parse(data.slice(6)),
          })
        }
        if (event === "event: live" && !opened) {
          opened = true
          onOpen()
        }
      }
      if (done(frames)) return frames
    }
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
  return frames
}

/** The summaries of the `thread` frames of the list stream, until `done`. */
async function streamUntil(
  as: SignedIn,
  done: (summaries: readonly Summary[]) => boolean,
  onOpen?: () => void,
): Promise<Summary[]> {
  const summariesOf = (frames: readonly Frame[]) =>
    frames.flatMap((frame) =>
      frame.event === "thread"
        ? [(frame.data as { summary: Summary }).summary]
        : [],
    )
  return summariesOf(
    await framesUntil(as, (frames) => done(summariesOf(frames)), onOpen),
  )
}

// Bug of the issue: "a host thread drops its pull requests on the move to
// the hub list". The client map read `pullRequest` and the snooze from the
// host API, so the summary of the hub must carry both, in the first read and
// in the stream, whose replay replaces the list at `live`.
test("host summaries keep their pullRequests and snoozedUntil on the hub list", async () => {
  const { id: chain } = await createRun(db, {
    agentId: "pr-agent",
    trigger: { kind: "manual" },
    title: "Fix the login form",
    pool: "plan",
  })
  await db.pool.query(
    `UPDATE runs SET state = 'succeeded', started_at = created_at,
       ended_at = created_at + interval '5 minutes'
     WHERE id = $1`,
    [chain],
  )
  await insertWorkspace(db, {
    runId: chain,
    volume: `v-${chain}`,
    branch: "agent/pr-agent/1",
    repository: "acme/web",
    github: { pullRequest: 7, branchHead: null, pushedCommit: null },
  })
  await writePullStates(
    db,
    [
      {
        repository: "acme/web",
        number: 7,
        state: "merged",
        mergedAt: new Date(),
        closedAt: new Date(),
      },
    ],
    new Date(),
  )
  const until = new Date(Date.now() + 60 * 60_000)
  expect(await snoozeThread(db, chain, until)).toBe(true)
  const device = await signIn(db)
  const host = (summary: Summary | undefined) => ({
    runner: summary?.runner,
    snoozedUntil: summary?.snoozedUntil,
    pullRequests: summary?.pullRequests?.map((pr) => ({
      number: pr.number,
      state: pr.state,
      repository: pr.repository,
    })),
  })
  const expected = {
    runner: HOST_RUNNER,
    snoozedUntil: until.getTime(),
    pullRequests: [{ number: 7, state: "merged", repository: "acme/web" }],
  }

  // A reader that does not ask, as a paired shell, gets no host thread.
  const plain = await fetch(new URL("/v1/threads", base), {
    headers: headersOf(device),
  })
  const { threads: copies } = (await plain.json()) as { threads: Summary[] }
  expect(copies.some((summary) => summary.id === chain)).toBe(false)

  const response = await fetch(new URL("/v1/threads?host=include", base), {
    headers: headersOf(device),
  })
  expect(response.status).toBe(200)
  const { threads } = (await response.json()) as { threads: Summary[] }
  // Once each: the host sidebar and its settled page can both name it.
  expect(threads.filter((summary) => summary.id === chain)).toHaveLength(1)
  expect(host(threads.find((summary) => summary.id === chain))).toEqual(
    expected,
  )

  // The replay of the stream, and a wake that the stream pushes live.
  const woken = await streamUntil(
    device,
    (summaries) =>
      summaries.some(
        (summary) => summary.id === chain && summary.snoozedUntil === null,
      ),
    () => {
      void db.pool
        .query(`UPDATE threads SET snoozed_until = NULL WHERE chain = $1`, [
          chain,
        ])
        .then(() => publishThreadChange(chain))
    },
  )
  expect(host(woken.find((summary) => summary.id === chain))).toEqual(expected)
  expect(host(woken.findLast((summary) => summary.id === chain))).toEqual({
    ...expected,
    snoozedUntil: null,
  })
})

// Bug: a profile that waits for approval is missing from the Needs you
// count of the browser build (desktop shell issue 21), which reads only the
// hub list: the waits of the host ride in it (hub copy spec 5.14).
test("the waiting run profiles of the host ride in the hub list and its stream", async () => {
  const since = new Date("2026-12-20T09:00:00.000Z")
  waits = [{ repository: "acme/api", state: "valid", changed: false, since }]
  const device = await signIn(db)
  const response = await fetch(new URL("/v1/threads?host=include", base), {
    headers: headersOf(device),
  })
  const { profiles } = (await response.json()) as { profiles: unknown }
  expect(profiles).toEqual([
    {
      repository: "acme/api",
      state: "valid",
      changed: false,
      since: since.toISOString(),
    },
  ])

  // Each connect sends the waits before `live`, and a change sends them
  // again: here the owner approves the one that waited.
  const frames = await framesUntil(
    device,
    (all) => all.filter((frame) => frame.event === "profiles").length === 2,
    () => {
      waits = []
      publishProfileChange()
    },
  )
  const sent = frames.flatMap((frame) =>
    frame.event === "profiles"
      ? [(frame.data as { profiles: { repository: string }[] }).profiles]
      : [],
  )
  expect(sent.map((list) => list.map((wait) => wait.repository))).toEqual([
    ["acme/api"],
    [],
  ])
  const live = frames.findIndex((frame) => frame.event === "live")
  expect(frames.findIndex((frame) => frame.event === "profiles")).toBeLessThan(
    live,
  )
})

// Bug: a failed read of the host ended the list stream before `live`, so
// no reader saw the copies, and the stream failed again at each connect.
test("a failed host read still lets the list and its stream reach live", async () => {
  profilesFail = true
  try {
    const device = await signIn(db)
    const response = await fetch(new URL("/v1/threads?host=include", base), {
      headers: headersOf(device),
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(Array.isArray(body.threads)).toBe(true)
    expect("profiles" in body).toBe(false)

    const frames = await framesUntil(device, (all) =>
      all.some((frame) => frame.event === "live"),
    )
    expect(frames.some((frame) => frame.event === "live")).toBe(true)
    // No host frame: the reader keeps the host rows it has.
    expect(frames.some((frame) => frame.event === "profiles")).toBe(false)
  } finally {
    profilesFail = false
  }
})
