import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  appendEvent,
  createRun,
  getRun,
  moveRun,
  readEventsAfter,
  setRunSession,
} from "../db/runs"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { createCanceller } from "./cancel"
import { createSteerer, SteerError, type Steerer } from "./steer"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { NoteEvent, PlatformEvent } from "@jrnxf/tiller/chat/protocol"
import type { ImageBlock } from "@jrnxf/tiller/chat/server"

import type { Attachments } from "../attachments/service"
import type {
  ApiError,
  RemoveSteerResponse,
  SteerRunResponse,
} from "../http/api-types"
import type { Registry } from "../registry"
import type { HeldSteer } from "../runtime/runner"
import type { Agent } from "@/platform/define"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

const agents: Agent[] = [echo]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

type Setup = {
  executor: Executor
  steerer: Steerer
  events: PlatformEvent[]
}

// The fake runner plays echo-read: a tool call, then a model call with the
// text. A steer during the tool call is read at that second model call.
function setup(
  options: { liveRunLimit?: number; delayMs?: number } = {},
): Setup {
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: options.liveRunLimit ?? 4,
    log: () => undefined,
    runner: createFakeRunner({
      recordings: { start: "echo-read" },
      delayMs: options.delayMs ?? 40,
      deltaDelayMs: 20,
    }),
  })
  const events: PlatformEvent[] = []
  executor.subscribeAll((notice) => {
    if (notice.type === "event") events.push(notice.event)
  })
  return { executor, steerer: createSteerer({ db, executor }), events }
}

const manual = { kind: "manual" } as const
const unknownRun = "00000000-0000-4000-8000-000000000000"

async function waitFor(
  check: () => boolean,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function storedEvents(runId: string) {
  return readEventsAfter(db, runId, 0)
}

const has = (events: PlatformEvent[], type: PlatformEvent["type"]) =>
  events.some((event) => event.type === type)

async function reason(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  )
  if (!(error instanceof SteerError)) throw new Error(`No SteerError: ${error}`)
  return error.reason
}

// A waiting run has no process, so the tests put a run in that state.
async function waitingRun(nextSeq: number) {
  const run = await createRun(db, {
    agentId: "echo",
    trigger: manual,
    title: "Waiting",
    pool: "api",
  })
  await moveRun(db, run.id, "running")
  await moveRun(db, run.id, "waiting")
  await setRunSession(db, run.id, {
    sessionId: "00000000-0000-4000-8000-000000000001",
    mapperState: { nextSeq, nextStep: 2, costBaselineUsd: 0, waitingTools: [] },
  })
  return run
}

describe("steer of a live run", () => {
  test("is stored at once, read before the next model call, and the run goes on", async () => {
    const { executor, steerer, events } = setup()
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => has(events, "tool.input"), "the tool call")
    const accepted = await steerer.steer(run.id, "  Also the sea.  ")
    expect(accepted.kind).toBe("steer")
    await executor.idle()

    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    const stored = await storedEvents(run.id)
    const types = stored.map((event) => event.type)
    expect(stored.filter((event) => event.type.startsWith("steer"))).toEqual([
      {
        type: "steer",
        id: accepted.id,
        text: "Also the sea.",
        seq: expect.any(Number),
      },
      { type: "steer.read", id: accepted.id, seq: expect.any(Number) },
    ])
    expect(types.indexOf("steer")).toBeGreaterThan(types.indexOf("tool.input"))
    const read = types.indexOf("steer.read")
    expect(types.indexOf("tool.result")).toBeLessThan(read)
    expect(types.lastIndexOf("step.start")).toBeGreaterThan(read)
    expect(stored.map((event) => event.seq)).toEqual(
      stored.map((_, index) => index + 1),
    )
    await executor.close()
  })

  test("a steer in the moment between the claim and the handle waits for the handle", async () => {
    const { executor } = setup()
    // The state notice of the claim comes before the runner has a handle.
    let called = false
    let early: ReturnType<Executor["steer"]> | null = null
    executor.subscribeAll((notice) => {
      if (notice.type === "state" && notice.run.state === "running") {
        if (called) return
        called = true
        early = executor.steer(notice.run.id, "Early.")
      }
    })
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => called, "the claim")
    const accepted = await early
    expect(accepted).not.toBeNull()
    await executor.idle()
    const stored = await storedEvents(run.id)
    expect(stored.some((event) => event.type === "steer")).toBe(true)
    await executor.close()
  })

  test("a queued steer is removed before the model reads it", async () => {
    const { executor, steerer, events } = setup()
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => has(events, "tool.input"), "the tool call")
    const { id } = await steerer.steer(run.id, "Never mind.")
    await steerer.remove(run.id, id)
    // A second remove gives the same answer.
    await steerer.remove(run.id, id)
    await executor.idle()

    const stored = await storedEvents(run.id)
    expect(stored.filter((event) => event.type.startsWith("steer"))).toEqual([
      { type: "steer", id, text: "Never mind.", seq: expect.any(Number) },
      { type: "steer.remove", id, seq: expect.any(Number) },
    ])
    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    await executor.close()
  })

  test("a remove after the read is a conflict", async () => {
    const { executor, steerer, events } = setup()
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => has(events, "tool.input"), "the tool call")
    const { id } = await steerer.steer(run.id, "Also the sea.")
    await waitFor(() => has(events, "steer.read"), "the read")
    expect(await reason(steerer.remove(run.id, id))).toBe("read")
    await executor.idle()
    expect(has(await storedEvents(run.id), "steer.remove")).toBe(false)
    await executor.close()
  })

  test("an unknown steer id is not found", async () => {
    const { executor, steerer, events } = setup()
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => has(events, "run.start"), "the start")
    expect(await reason(steerer.remove(run.id, randomUUID()))).toBe("not_found")
    await executor.close()
  })

  test("a steer that no model call follows is dropped at the end", async () => {
    const { executor, steerer, events } = setup()
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    const heard: PlatformEvent[] = []
    executor.subscribe(run.id, (event) => heard.push(event))
    // The deltas of the last text come after the tool steps.
    await waitFor(() => has(events, "text.delta"), "a text delta")
    const { id } = await steerer.steer(run.id, "Make it short.")
    await executor.idle()

    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    const stored = await storedEvents(run.id)
    expect(stored.filter((event) => event.type.startsWith("steer"))).toEqual([
      { type: "steer", id, text: "Make it short.", seq: expect.any(Number) },
      { type: "steer.drop", id, seq: (stored.at(-2)?.seq ?? 0) + 1 },
    ])
    expect(stored.at(-1)).toMatchObject({ type: "steer.drop", id })
    expect(heard.at(-1)).toMatchObject({ type: "steer.drop", id })
    // The run has ended, so the steer cannot be taken back.
    expect(await reason(steerer.remove(run.id, id))).toBe("not_live")
    await executor.close()
  })

  test("a cancel drops a queued steer before the end marker", async () => {
    const { executor, steerer, events } = setup()
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => has(events, "tool.input"), "the tool call")
    const { id } = await steerer.steer(run.id, "Stop and say hi.")
    await createCanceller({ db, executor }).cancel(run.id)

    const stored = await storedEvents(run.id)
    expect(stored.slice(-2)).toEqual([
      { type: "steer.drop", id, seq: expect.any(Number) },
      expect.objectContaining({ type: "run.cancel", from: "running" }),
    ])
    expect(stored.map((event) => event.seq)).toEqual(
      stored.map((_, index) => index + 1),
    )
    await executor.close()
  })
})

describe("a message for a waiting run", () => {
  test("becomes a note for the coming answer, after the saved seq", async () => {
    const { executor, steerer, events } = setup()
    const run = await waitingRun(7)
    const accepted = await steerer.steer(run.id, "Use the short form.")
    expect(accepted.kind).toBe("note")

    const note: NoteEvent & { seq: number } = {
      type: "note",
      id: accepted.id,
      text: "Use the short form.",
      seq: 7,
    }
    expect(await storedEvents(run.id)).toEqual([note])
    expect(await steerer.pendingNotes(run.id)).toEqual([note])
    expect(events).toContainEqual(note)
    // The resume starts after the note, so its events do not reuse seq 7.
    expect((await getRun(db, run.id))?.mapperState).toMatchObject({
      nextSeq: 8,
    })
    await executor.close()
  })
})

describe("steer of runs that take none", () => {
  test("an ended run is a conflict, and nothing is stored", async () => {
    const { executor, steerer } = setup({ delayMs: 0 })
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await executor.idle()
    const before = await storedEvents(run.id)
    expect(await reason(steerer.steer(run.id, "Hi."))).toBe("not_live")
    expect(await storedEvents(run.id)).toEqual(before)
    await executor.close()
  })

  test("a queued run is a conflict", async () => {
    const { executor, steerer } = setup({ liveRunLimit: 1 })
    const first = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    const second = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(() => executor.slots().queued === 1, "a queued run")
    expect(await reason(steerer.steer(second.id, "Hi."))).toBe("not_live")
    await createCanceller({ db, executor }).cancel(first.id)
    await createCanceller({ db, executor }).cancel(second.id)
    await executor.close()
  })

  test("a run left in running with no process is a conflict", async () => {
    const { executor, steerer } = setup()
    const run = await createRun(db, {
      agentId: "echo",
      trigger: manual,
      title: "Left",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    expect(await reason(steerer.steer(run.id, "Hi."))).toBe("not_live")
    expect(await reason(steerer.remove(run.id, randomUUID()))).toBe("not_live")
    await executor.close()
  })

  test("an unknown run is not found", async () => {
    const { executor, steerer } = setup()
    expect(await reason(steerer.steer(unknownRun, "Hi."))).toBe("not_found")
    await executor.close()
  })

  test.each([
    ["a blank text", "  \n "],
    ["a text over the limit", "a".repeat(10_001)],
  ])("%s is refused, and nothing is stored", async (_name, text) => {
    const { executor, steerer } = setup()
    const run = await waitingRun(1)
    expect(await reason(steerer.steer(run.id, text))).toBe("bad_request")
    expect(await storedEvents(run.id)).toEqual([])
    await executor.close()
  })
})

describe("the steer routes", () => {
  let executor: Executor
  let events: PlatformEvent[]
  let server: HttpServer
  let base: string

  beforeAll(async () => {
    const made = setup({ delayMs: 60 })
    executor = made.executor
    events = made.events
    server = startServer({
      config,
      deps: { db },
      routes: engineRoutes({ config, registry, db, executor }),
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
    api = fetchAs(await signIn(db))
  })

  afterAll(async () => {
    await executor.close()
    await server.stop()
  })

  const send = (method: "POST" | "DELETE", path: string, body?: unknown) =>
    api(`${base}${path}`, {
      method,
      headers: {
        host: new URL(origin).host,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        origin,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  test("POST steers a live run, and DELETE takes the steer back", async () => {
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await waitFor(
      () =>
        events.some((event) => event.type === "tool.input" && "seq" in event),
      "the tool call",
    )
    const posted = await send("POST", `/api/runs/${run.id}/steer`, {
      text: "Never mind.",
    })
    expect(posted.status).toBe(200)
    const body = (await posted.json()) as SteerRunResponse
    expect(body.kind).toBe("steer")

    const removed = await send("DELETE", `/api/runs/${run.id}/steer/${body.id}`)
    expect(removed.status).toBe(200)
    expect((await removed.json()) as RemoveSteerResponse).toEqual({
      id: body.id,
      state: "removed",
    })
    expect(
      (await send("DELETE", `/api/runs/${run.id}/steer/${randomUUID()}`))
        .status,
    ).toBe(404)
    await executor.idle()
    expect(
      (await send("DELETE", `/api/runs/${run.id}/steer/${body.id}`)).status,
    ).toBe(409)
  })

  test("POST to a waiting run stores a note", async () => {
    const run = await waitingRun(3)
    const posted = await send("POST", `/api/runs/${run.id}/steer`, {
      text: "Use the short form.",
    })
    expect(posted.status).toBe(200)
    const body = (await posted.json()) as SteerRunResponse
    expect(body.kind).toBe("note")
    expect(await storedEvents(run.id)).toEqual([
      { type: "note", id: body.id, text: "Use the short form.", seq: 3 },
    ])
  })

  test("answers 409 for an ended run, 404 for an unknown one and 400 for a bad body", async () => {
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    await executor.idle()
    const ended = await send("POST", `/api/runs/${run.id}/steer`, {
      text: "Hi.",
    })
    expect(ended.status).toBe(409)
    expect(((await ended.json()) as ApiError).error.code).toBe("not_live")
    expect(
      (await send("POST", `/api/runs/${unknownRun}/steer`, { text: "Hi." }))
        .status,
    ).toBe(404)
    expect(
      (await send("POST", "/api/runs/not-an-id/steer", { text: "Hi." })).status,
    ).toBe(404)
    const waiting = await waitingRun(1)
    for (const bad of [{ text: " " }, {}, { text: 3 }, { text: "a", x: 1 }]) {
      expect(
        (await send("POST", `/api/runs/${waiting.id}/steer`, bad)).status,
      ).toBe(400)
    }
    expect(
      (await send("DELETE", `/api/runs/${waiting.id}/steer/not-an-id`)).status,
    ).toBe(404)
  })
})

describe("Send now", () => {
  // The bug: after a defer or a restart, the new stream does not know a
  // steer that a Send now held, so "Send again" answered 404, or sent it
  // with no file paths, or sent an empty message for a steer of images.
  test("finds a held steer of an earlier stream in the log, and not after a remove", async () => {
    const run = await createRun(db, {
      agentId: "echo",
      trigger: manual,
      title: "Held",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    const steerId = randomUUID()
    const lines = ["Attached: /work/attachments/notes.txt (3 B)"]
    const imageId = randomUUID()
    const imagesOnly = randomUUID()
    await appendEvent(db, run.id, {
      type: "steer",
      id: steerId,
      text: "Held.",
      lines,
      seq: 1,
    })
    await appendEvent(db, run.id, {
      type: "steer",
      id: imagesOnly,
      text: "",
      attachments: [{ id: imageId, name: "a.png", kind: "image", bytes: 3 }],
      seq: 2,
    })
    await appendEvent(db, run.id, {
      type: "steer.now",
      id: steerId,
      cut: "steer",
      resent: [],
      held: [steerId, imagesOnly],
      seq: 3,
    })
    // A stream that does not know the steer answers not_found, unless the
    // steerer gives it the text.
    const calls: unknown[] = []
    const executor = {
      sendNow: async (_run: string, _id: string, held?: HeldSteer) => {
        calls.push(held)
        return held === undefined ? "not_found" : "sending"
      },
      subscribeAll: () => () => undefined,
    } as unknown as Executor
    const image: ImageBlock = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "aGk=" },
    }
    const attachments = {
      images: async (ids: readonly string[]) =>
        ids.includes(imageId) ? [image] : [],
    } as unknown as Attachments
    const steerer = createSteerer({ db, executor, attachments })

    await steerer.sendNow(run.id, steerId)
    await steerer.sendNow(run.id, imagesOnly)
    expect(calls).toEqual([
      undefined,
      { text: "Held.", lines, images: [] },
      undefined,
      { text: "", lines: [], images: [image] },
    ])

    // The owner sent it again, and then took it back.
    await appendEvent(db, run.id, { type: "steer.remove", id: steerId, seq: 4 })
    expect(await reason(steerer.sendNow(run.id, steerId))).toBe("not_found")
  })

  // Bug: the store lost the files of a held steer with images only, so the
  // push again was an empty message, and the model API failed the turn.
  test("Send now of an images-only steer whose files are gone answers with an error and pushes nothing", async () => {
    const run = await createRun(db, {
      agentId: "echo",
      trigger: manual,
      title: "Gone",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    const steerId = randomUUID()
    await appendEvent(db, run.id, {
      type: "steer",
      id: steerId,
      text: "",
      attachments: [
        { id: randomUUID(), name: "a.png", kind: "image", bytes: 3 },
      ],
      seq: 1,
    })
    await appendEvent(db, run.id, {
      type: "steer.now",
      id: steerId,
      cut: "steer",
      resent: [],
      held: [steerId],
      seq: 2,
    })
    const calls: unknown[] = []
    const executor = {
      sendNow: async (_run: string, _id: string, held?: HeldSteer) => {
        calls.push(held)
        return held === undefined ? "not_found" : "sending"
      },
      subscribeAll: () => () => undefined,
    } as unknown as Executor
    const attachments = { images: async () => [] } as unknown as Attachments
    const steerer = createSteerer({ db, executor, attachments })

    expect(await reason(steerer.sendNow(run.id, steerId))).toBe("files_gone")
    expect(calls).toEqual([undefined])
  })

  // Bug: the owner removes a steer that Send now pushed again, and its
  // uploads go back to unsent while the session holds them.
  test("a remove of a steer that the model read before keeps its uploads", async () => {
    const run = await createRun(db, {
      agentId: "echo",
      trigger: manual,
      title: "Resent",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    const steerId = randomUUID()
    await appendEvent(db, run.id, {
      type: "steer",
      id: steerId,
      text: "Look.",
      seq: 1,
    })
    await appendEvent(db, run.id, { type: "steer.read", id: steerId, seq: 2 })
    const executor = {
      removeSteer: async () => "removed",
      subscribeAll: () => () => undefined,
    } as unknown as Executor
    const released: unknown[] = []
    const attachments = {
      release: async (_run: string, ids: string[]) => released.push(...ids),
      removeSteerFiles: async () => undefined,
      forgetSteerFiles: () => undefined,
    } as unknown as Attachments
    const steerer = createSteerer({ db, executor, attachments })

    await steerer.remove(run.id, steerId)
    expect(released).toEqual([])
  })

  test("the route answers 409 with the reason, and 404 for no run or no steer", async () => {
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: createFakeRunner({ recordings: { start: "echo-read" } }),
    })
    const server = startServer({
      config,
      deps: { db },
      routes: engineRoutes({ config, registry, db, executor }),
      staticDir: "/nonexistent",
      port: 0,
    })
    const post = (path: string) =>
      api(`http://127.0.0.1:${server.port}${path}`, {
        method: "POST",
        headers: { host: new URL(origin).host, origin },
      })
    try {
      const run = await executor.submit({
        agentId: "echo",
        trigger: manual,
        input: "plan",
      })
      await executor.idle()
      const ended = await post(`/api/runs/${run.id}/steer/${randomUUID()}/now`)
      expect(ended.status).toBe(409)
      expect(((await ended.json()) as ApiError).error.code).toBe("not_live")
      expect(
        (await post(`/api/runs/${unknownRun}/steer/${randomUUID()}/now`))
          .status,
      ).toBe(404)
      expect(
        (await post(`/api/runs/${run.id}/steer/not-an-id/now`)).status,
      ).toBe(404)
    } finally {
      await executor.close()
      await server.stop()
    }
  })
})
