// The line of a real runner to a real hub, end to end (hub copy issue 04):
// the runner core with a fake driver, the line client of `runner/hub/line.ts`
// and the hub server with Postgres. The pairing is a stub that gives the
// runner credential that the hub made, so `hub.json` stays out of the test.
import {
  ENTRY_MAX_BYTES,
  PROTOCOL_VERSION,
  REFUSAL,
  PROTOCOL_VERSION_HEADER,
  COMMANDS_HEADER,
  COMMANDS_ON_CHANGE,
  type Command,
  type Entry,
  type Log,
  newThreadAnswerSchema,
  type ProviderInfo,
  type QueuedDraft,
  type Receipt,
  type ResultEvent,
  type SlashCommand,
  type ThreadState,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { Database } from "bun:sqlite"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import {
  connect as tcpConnect,
  createServer,
  type Server,
  type Socket,
} from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig, type Config } from "@/platform/config"
import { hubIdReader } from "@/platform/db/access"
import { readCopy } from "@/platform/db/copy"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { startServer, type HttpServer } from "@/platform/http/server"
import { connectFakeRunner } from "@/platform/hub/fake-runner"
import { createLineServer, type LineServer } from "@/platform/hub/line"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import {
  startRunner,
  type Runner,
  type RunnerOptions,
} from "@/runner/core/core"
import { makeThreadHome } from "@/runner/drivers/claude/thread-home"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeStep,
} from "@/runner/drivers/fake"
import { openHubLine, type HubLine, type LineCore } from "@/runner/hub/line"
import { systemTimers, type Timers } from "@/runner/hub/liveness"
import { markableTempdir } from "@/runner/repositories/markable-temp"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { HubPairing, PairedFile } from "@/runner/hub/pairing"

let postgres: TestPostgres
let db: Db
let config: Config
let hubId: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  hubId = await hubIdReader(db)()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A hub on this port, or on a free one. */
function startHub(port = 0): { server: HttpServer; line: LineServer } {
  const line = createLineServer({ db, log: () => {} })
  const server = startServer({
    config,
    deps: {
      db,
      line,
    },
    port,
  })
  return { server, line }
}

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

/**
 * Each turn: `pairs` text steps of `size` characters, then the result. Large
 * turns make a copy of several batches, so a drop can fall in the middle.
 */
function startCore(turn: {
  pairs: number
  size: number
  models?: Parameters<typeof makeFakeDriver>[0]["models"]
  asks?: RunnerOptions["asks"]
  /** The slash commands of the agent. */
  commands?: SlashCommand[]
  /** The data folder of a core that stopped. A new one by default. */
  folder?: string
}): Runner {
  const folder = turn.folder ?? mkdtempSync(join(tmpdir(), "hub-line-"))
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) => {
      const driver = makeFakeDriver({
        ...(turn.models === undefined ? {} : { models: turn.models }),
        sink,
        script: ({ kind, text }) => {
          const steps: FakeStep[] = []
          if (kind === "start") {
            steps.push(
              {
                kind: "event",
                event: {
                  type: "run.start",
                  model: "m",
                  tools: [],
                  sessionId: "session-1",
                  resumed: false,
                },
              },
              { kind: "saved", data: { sessionId: "session-1" } },
            )
          }
          for (let step = 1; step <= turn.pairs; step++) {
            steps.push(
              {
                kind: "event",
                event: { type: "step.start", step, kind: "text" },
              },
              {
                kind: "event",
                event: {
                  type: "step.end",
                  step,
                  kind: "text",
                  status: "done",
                  durationMs: 1,
                  text: `${text} ${step} `.padEnd(turn.size, "."),
                },
              },
            )
          }
          return { steps, result: done }
        },
      })
      if (turn.commands !== undefined) driver.reportCommands(turn.commands)
      return driver
    },
    processes: {
      startedAt: async () => null,
      bootedAt: async () => 0,
      end: async () => {},
    },
    keepAwake: { setTurns() {}, stop() {} },
    ...(turn.asks === undefined ? {} : { asks: turn.asks }),
  })
  cleanups.push(async () => {
    await core.stop()
    rmSync(folder, { recursive: true, force: true })
  })
  return core
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
  ms = 20_000,
) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

function results(core: Runner, thread: string): number {
  return (core.log(thread) ?? []).filter(
    (entry) => entry.event.type === "result",
  ).length
}

/** Runs one turn of a thread and waits for its result. */
async function runTurn(
  core: Runner,
  thread: string,
  text: string,
  first: boolean,
) {
  const before = results(core, thread)
  const command: Command = first
    ? {
        id: crypto.randomUUID(),
        thread,
        type: "thread.create",
        runner: core.id,
        place: {},
        provider: "fake",
        model: "m",
        permissionMode: "default",
        message: { id: crypto.randomUUID(), text },
      }
    : {
        id: crypto.randomUUID(),
        thread,
        type: "message.send",
        draft: { id: crypto.randomUUID(), text },
        how: "auto",
      }
  // The receipt and the result share one 20s budget, so a slow receipt and a
  // turn that never ends fail with a name before the 30s limit of the test.
  const deadline = Date.now() + 20_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out: the receipt of the turn "${text}"`))
    }, deadline - Date.now())
  })
  const receipt = await Promise.race([core.command(command), late]).finally(
    () => clearTimeout(timer),
  )
  expect(receipt.state).not.toBe("refused")
  await waitFor(
    () => results(core, thread) > before,
    `the turn "${text}" ends`,
    Math.max(0, deadline - Date.now()),
  )
}

/** A pairing with a credential that the hub made for this runner. */
async function pairingFor(
  core: Pick<Runner, "id">,
  url: string,
  hub = hubId,
): Promise<HubPairing> {
  const credential = await signIn(db, { runner: core.id })
  const paired: PairedFile = {
    url,
    hub: { id: hub, name: "Test hub" },
    credentialId: credential.id,
    credential: credential.secret,
    pairedAt: Date.now(),
  }
  return {
    state: async () => ({ state: "paired", url, hub: paired.hub, line: false }),
    pair: async () => ({ state: "paired", url, hub: paired.hub, line: false }),
    leave: async () => ({ state: "none" }),
    line: async () => paired,
    refuse: async () => {
      throw new Error("The hub refused the line in this test.")
    },
    // `GET /v1/info` names the hub of the pairing, so the line connects.
    hubIdAt: async () => paired.hub.id,
    hubId: async () => paired.hub.id,
  }
}

function startLine(
  core: LineCore,
  pairing: HubPairing,
  timers?: Timers,
  folder = tmpdir(),
  providers?: () => Promise<ProviderInfo[]>,
): HubLine {
  const line = openHubLine({
    core,
    pairing,
    name: "Test Mac",
    folder,
    timers,
    ...(providers === undefined ? {} : { providers }),
    log: () => {},
  })
  line.start()
  cleanups.push(() => line.stop())
  return line
}

/** The copy on the hub equals the log of the runner. */
async function copyEquals(core: Runner, thread: string): Promise<boolean> {
  const log = core.logAfter(thread, 0, 100_000)
  const copy = await readCopy(db, thread)
  if (log === null || copy === null) return false
  if (copy.id !== log.id || copy.entries.length !== log.entries.length)
    return false
  return Bun.deepEquals(copy.entries, log.entries)
}

/**
 * A TCP proxy to the hub that cuts its first connection after `cutAfter`
 * bytes from the runner: a drop in the middle of a frame.
 */
async function startProxy(hubPort: number, cutAfter: number) {
  let connections = 0
  let cut = false
  let own = ""
  const sockets = new Set<Socket>()
  const server: Server = createServer((client) => {
    connections++
    const first = connections === 1
    let sent = 0
    let head = true
    const hub = tcpConnect(hubPort, "127.0.0.1")
    sockets.add(client)
    sockets.add(hub)
    const drop = () => {
      client.destroy()
      hub.destroy()
      sockets.delete(client)
      sockets.delete(hub)
    }
    hub.on("error", drop)
    client.on("error", drop)
    hub.on("close", drop)
    client.on("close", drop)
    hub.pipe(client)
    client.on("data", (chunk: Buffer) => {
      sent += chunk.byteLength
      if (first && sent > cutAfter) {
        cut = true
        drop()
        return
      }
      // The Host check of the hub takes only the port that it listens on.
      const text = head ? chunk.toString("latin1") : null
      head = false
      hub.write(
        text === null
          ? chunk
          : Buffer.from(text.replace(own, `127.0.0.1:${hubPort}`), "latin1"),
      )
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const address = server.address()
  if (address === null || typeof address === "string")
    throw new Error("No port.")
  own = `127.0.0.1:${address.port}`
  // `close` waits for each open connection. A try of the line that does
  // not open probes the hub with `fetch`, which keeps its socket open, so
  // the close waited past the 5s of the hook. The cleanup ends them first.
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => done())
      }),
  )
  return {
    url: `http://127.0.0.1:${address.port}`,
    cut: () => cut,
    connections: () => connections,
  }
}

// Bug: a drop of the line in the middle of a batch, or a restart of the hub,
// leaves the copy on the phone short of the log on the Mac.
test("a drop and a hub restart leave the copy short of the log", async () => {
  const core = startCore({ pairs: 300, size: 4_000 })
  await core.ready
  const thread = crypto.randomUUID()
  await runTurn(core, thread, "One", true)
  await runTurn(core, thread, "Two", false)
  // Each turn is about 1.2 MB, so the copy takes several batches of 1 MB.
  let hub = startHub()
  const port = hub.server.port
  cleanups.push(() => hub.server.stop())
  const proxy = await startProxy(port, 1_500_000)
  // The backoff grows while the hub is down, up to 5s. A fixed jitter of
  // 0.01 keeps each wait under 0.06s, so the test stays fast.
  const timers = { ...systemTimers, random: () => 0.01 }
  const line = startLine(core, await pairingFor(core, proxy.url), timers)

  await waitFor(() => proxy.cut(), "the proxy cuts the first line")
  await waitFor(() => copyEquals(core, thread), "the copy after the drop")
  expect(proxy.connections()).toBeGreaterThanOrEqual(2)
  expect(await line.state()).toMatchObject({ state: "paired", line: true })

  // The hub restarts while the runner runs a turn.
  await hub.server.stop()
  await runTurn(core, thread, "Three", false)
  hub = startHub(port)
  await waitFor(() => copyEquals(core, thread), "the copy after the restart")
  const copy = await readCopy(db, thread)
  const texts = (copy?.entries ?? [])
    .filter((entry: Entry) => entry.event.type === "user.message")
    .map((entry) => String(entry.event.text))
  expect(texts).toEqual(["One", "Two", "Three"])

  // `DELETE /v1/hub` closes the line.
  await waitFor(() => hub.line.isOpen(core.id), "the line opens on the new hub")
  await line.leave()
  await waitFor(() => !hub.line.isOpen(core.id), "the leave closes the line")
}, 60_000)

// Bug: after the Mac sleeps, the runner waits 45s for a dead socket, or it
// runs a command of the hub a second time on the new line.
test("a wake takes 45s to connect, and a command runs twice", async () => {
  const core = startCore({ pairs: 1, size: 10 })
  await core.ready
  const thread = crypto.randomUUID()
  await runTurn(core, thread, "Start", true)
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  const welcomes: number[] = []
  hub.line.onReady((runner) => {
    if (runner === core.id) welcomes.push(Date.now())
  })
  let skew = 0
  const timers: Timers = { ...systemTimers, now: () => Date.now() + skew }
  startLine(core, await pairingFor(core, hub.server.url), timers)
  await waitFor(() => welcomes.length === 1, "the first welcome")

  const again: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: "Again" },
    how: "auto",
  }
  expect(hub.line.sendCommand(core.id, again)).toBe("sent")
  await waitFor(() => results(core, thread) === 2, "the command runs")

  // The Mac sleeps for 10m: its timers stop, and the wall clock goes on.
  skew += 10 * 60_000
  const woke = Date.now()
  await waitFor(
    () => welcomes.length === 2,
    "the welcome after the wake",
    10_000,
  )
  expect((welcomes[1] ?? Infinity) - woke).toBeLessThanOrEqual(6_000)

  // The mailbox sends a command again when it got no receipt on the old line.
  expect(hub.line.sendCommand(core.id, again)).toBe("sent")
  const fence: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: "Fence" },
    how: "auto",
  }
  expect(hub.line.sendCommand(core.id, fence)).toBe("sent")
  await waitFor(() => results(core, thread) === 3, "the fence runs")
  const sent = (core.log(thread) ?? [])
    .filter((entry) => entry.event.type === "user.message")
    .map((entry) => String(entry.event.text))
  expect(sent).toEqual(["Start", "Again", "Fence"])
}, 30_000)

// Bug: a hub that reads the line but never answers `want` or `ack` holds
// up the turns of the Mac (hub copy rule 3).
test("a held line lets a turn end", async () => {
  const core = startCore({ pairs: 50, size: 100 })
  await core.ready
  let welcomed = false
  const indexed = new Set<string>()
  // A hub that answers `hello` and then never answers a frame of the copy.
  // It keeps the threads of each `index` that the line sends.
  const held = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, server) {
      if (server.upgrade(request)) return undefined
      return new Response("This path takes a WebSocket upgrade.", {
        status: 400,
      })
    },
    websocket: {
      message(socket, message) {
        if (typeof message !== "string") return
        const frame = JSON.parse(message) as {
          type?: string
          threads?: { thread: string }[]
        }
        if (frame.type === "index") {
          for (const item of frame.threads ?? []) indexed.add(item.thread)
        }
        if (welcomed || frame.type !== "hello") return
        welcomed = true
        socket.send(
          JSON.stringify({
            type: "welcome",
            version: PROTOCOL_VERSION,
            hub: "hub-held",
          }),
        )
      },
    },
  })
  cleanups.push(() => held.stop(true))
  const line = startLine(
    core,
    await pairingFor(core, `http://127.0.0.1:${held.port}`, "hub-held"),
  )
  await waitFor(
    async () => (await line.state()).state === "paired" && welcomed,
    "the welcome",
  )
  await waitFor(async () => {
    const state = await line.state()
    return state.state === "paired" && state.line
  }, "the line opens")

  // The hub never answers, so a turn that waits for an answer never ends.
  // A check of order, not of time: the time of a turn is the disk sync of
  // the store, so a time limit flakes on a slow CI disk.
  const thread = crypto.randomUUID()
  try {
    await runTurn(core, thread, "Go", true)
  } catch (error) {
    // Only a timeout of the receipt or of the result means that the turn
    // waits for the hub. A refused receipt keeps its own error.
    if (!(error instanceof Error) || !error.message.startsWith("Timed out:"))
      throw error
    throw new Error(
      `The turn waits for an answer of the held hub (hub copy rule 3): ${error.message}`,
      { cause: error },
    )
  }
  // The line saw the turn: it sent the index of the new thread, and the hub
  // still owes the answer.
  await waitFor(() => indexed.has(thread), "the index of the thread")
}, 30_000)

/** The model choices of the state that the hub keeps for a thread. */
async function storedModelChoices(thread: string): Promise<unknown[] | null> {
  const rows = await db.query<{
    state: { options?: { id: string; choices: unknown[] }[] } | null
  }>("SELECT state FROM thread_copies WHERE thread_id = $1", [thread])
  const model = rows[0]?.state?.options?.find((one) => one.id === "model")
  return model?.choices ?? null
}

// Bug: an agent with a 5 MB model name (a repository `opencode.json`) made a
// state frame over the 4 MB limit of the hub. The hub closed the line with
// 1009, and the line opened and closed again without end.
test("a huge model list does not close the hub line again and again", async () => {
  const core = startCore({
    pairs: 1,
    size: 10,
    models: [{ value: "huge", label: "x".repeat(5_000_000) }],
  })
  await core.ready
  const thread = crypto.randomUUID()
  await runTurn(core, thread, "Start", true)
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  let welcomes = 0
  hub.line.onReady((runner) => {
    if (runner === core.id) welcomes += 1
  })
  startLine(core, await pairingFor(core, hub.server.url))

  // A check of order, not of time: the hub keeps the state only from a
  // frame under its limit, and the line that sent it is still the first.
  await waitFor(
    async () => (await storedModelChoices(thread)) !== null,
    "the hub keeps the state of the thread",
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}, after ${welcomes} welcomes`, {
      cause: error,
    })
  })
  const choices = (await storedModelChoices(thread)) ?? []
  expect(Buffer.byteLength(JSON.stringify(choices))).toBeLessThanOrEqual(
    128 * 1024,
  )
  expect(welcomes).toBe(1)
}, 30_000)

/** The queue of the state that the hub keeps for a thread. */
async function storedQueue(thread: string): Promise<QueuedDraft[] | null> {
  const rows = await db.query<{ state: { queued: QueuedDraft[] } | null }>(
    "SELECT state FROM thread_copies WHERE thread_id = $1",
    [thread],
  )
  return rows[0]?.state?.queued ?? null
}

/** The largest text that `messageFits` takes, about 64 KiB. */
const LARGE_TEXT = "x".repeat(ENTRY_MAX_BYTES - 1_200)

/**
 * A thread whose messages all wait, as new runs are paused: `count` sends of
 * the largest message. Gives the receipts.
 */
async function fillQueue(core: Runner, thread: string, count: number) {
  await core.ready
  core.changeSettings({ paused: true })
  const created = await core.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: core.id,
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Start" },
  })
  expect(created.state).toBe("accepted")
  const receipts: Receipt[] = []
  for (let sent = 0; sent < count; sent++) {
    receipts.push(
      await core.command({
        id: crypto.randomUUID(),
        thread,
        type: "message.send",
        draft: { id: crypto.randomUUID(), text: LARGE_TEXT },
        how: "auto",
      }),
    )
  }
  return receipts
}

/** Waits until the hub keeps a queue of `length`, all on the first line. */
async function hubKeepsQueue(core: Runner, thread: string, length: number) {
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  let welcomes = 0
  hub.line.onReady((runner) => {
    if (runner === core.id) welcomes += 1
  })
  startLine(core, await pairingFor(core, hub.server.url))
  await waitFor(
    async () => (await storedQueue(thread))?.length === length,
    "the hub keeps the queue of the thread",
    10_000,
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}, after ${welcomes} welcomes`, {
      cause: error,
    })
  })
  expect(welcomes).toBe(1)
}

// Bug: 70 waiting messages of 64 KiB made a state frame over the 4 MB limit
// of the hub. The line of the whole runner closed and opened without end.
test("a full queue does not close the hub line", async () => {
  const core = startCore({ pairs: 1, size: 10 })
  const thread = crypto.randomUUID()
  const receipts = await fillQueue(core, thread, 70)
  const refused = receipts.flatMap((receipt) =>
    receipt.state === "refused" ? [receipt.reason.code] : [],
  )
  // The first message of the create waits too.
  const waiting = 1 + receipts.length - refused.length
  await hubKeepsQueue(core, thread, waiting)
  expect(new Set(refused)).toEqual(new Set([REFUSAL.queueFull]))
  // Each accepted message waits whole.
  const held = core.state(thread)?.queued ?? []
  expect(held.slice(1).every((one) => one.text === LARGE_TEXT)).toBe(true)
  expect(held).toHaveLength(waiting)
}, 60_000)

// Bug: a runner that gets the cap in an update already holds a queue over
// it, so its line still closes again and again, or the queue loses messages.
test("a queue from before the cap closes the hub line or loses a message", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-line-"))
  const old = startCore({ pairs: 1, size: 10, folder })
  const thread = crypto.randomUUID()
  await fillQueue(old, thread, 1)
  await old.stop()
  // The rows that a runner with no cap wrote: 70 large messages wait.
  const store = new Database(join(folder, "store.db"))
  const row = store
    .query<{ message: string }, [string]>(
      "SELECT message FROM queued WHERE thread = ? AND place = 2",
    )
    .get(thread)
  const message = JSON.parse(row?.message ?? "null") as QueuedDraft
  for (let place = 3; place <= 71; place++) {
    store.run("INSERT INTO queued (thread, place, message) VALUES (?, ?, ?)", [
      thread,
      place,
      JSON.stringify({ ...message, id: crypto.randomUUID() }),
    ])
  }
  store.close()

  const core = startCore({ pairs: 1, size: 10, folder })
  await core.ready
  await hubKeepsQueue(core, thread, 71)
  core.changeSettings({ paused: false })
  await waitFor(() => results(core, thread) === 71, "the queue drains")
  const texts = (core.log(thread) ?? []).flatMap(({ event }) =>
    event.type === "user.message" ? [event.text] : [],
  )
  expect(texts).toEqual(["Start", ...Array<string>(70).fill(LARGE_TEXT)])
}, 60_000)

// Bug: after `welcome` the runner sent a `state` and a batch for each thread
// at once. The hub closes a line with 1013 when more than 32 frames wait to
// be read, so a Mac with more than about 15 threads never got its copy
// through: the line closed and opened again without end.
test("a runner with 100 threads gets each copy through on one line", async () => {
  const count = 100
  const runner = `runner-${crypto.randomUUID()}`
  const state: ThreadState = {
    state: "idle",
    can: {
      send: { whileBusy: "none", interrupt: false },
      cancel: true,
      approvals: true,
      attachments: false,
    },
    options: [],
    queued: [],
  }
  const logs = new Map<string, Log>()
  const summaries: ThreadSummary[] = []
  for (let i = 0; i < count; i++) {
    const id = crypto.randomUUID()
    const entries: Entry[] = [
      {
        seq: 1,
        at: 1_000,
        event: {
          type: "thread.start",
          runner,
          place: {},
          provider: "fake",
          model: "m",
          permissionMode: "default",
        },
      },
      {
        seq: 2,
        at: 2_000,
        turn: "turn-1",
        event: { type: "user.message", text: `Task ${i}` },
      },
    ]
    logs.set(id, { id: `log-${id}`, entries })
    summaries.push({
      id,
      runner,
      title: `Thread ${i}`,
      state: "idle",
      needsYou: false,
      place: {},
      provider: "fake",
      model: "m",
      firstAt: 1_000,
      lastAt: 2_000,
      seq: entries.length,
      archived: false,
    })
  }
  const core: LineCore = {
    id: runner,
    command: () => Promise.reject(new Error("no command in this test")),
    refuseFirst: () => null,
    state: () => state,
    follow: () => null,
    threads: () => summaries,
    thread: (thread) => summaries.find((one) => one.id === thread) ?? null,
    markSeen: () => null,
    watch: () => () => {},
    logAfter: (thread, after, limit) => {
      const log = logs.get(thread)
      return log === undefined
        ? null
        : { id: log.id, entries: log.entries.slice(after, after + limit) }
    },
  }
  let hub = startHub()
  const port = hub.server.port
  cleanups.push(() => hub.server.stop())
  let welcomes = 0
  const counted = (line: LineServer) =>
    line.onReady((ready) => {
      if (ready === runner) welcomes += 1
    })
  counted(hub.line)
  // A fixed jitter keeps each wait of the backoff short.
  const timers = { ...systemTimers, random: () => 0.01 }
  startLine(core, await pairingFor(core, hub.server.url), timers)

  const full = async () => {
    const rows = await db.query<{ full: string }>(
      "SELECT count(*) AS full FROM thread_copies WHERE runner_id = $1 AND seq = 2 AND state IS NOT NULL",
      [runner],
    )
    return Number(rows[0]?.full ?? 0)
  }
  await waitFor(async () => (await full()) === count, "each copy").catch(
    async (error: unknown) => {
      throw new Error(
        `${String(error)}: ${await full()} of ${count}, after ${welcomes} welcomes`,
        { cause: error },
      )
    },
  )
  expect(welcomes).toBe(1)

  // The hub loses the copy of one thread, then restarts. The next line must
  // send the state of that thread again, though it did not change.
  const lost = summaries[0]?.id ?? ""
  await db.query("DELETE FROM thread_copies WHERE thread_id = $1", [lost])
  await hub.server.stop()
  hub = startHub(port)
  counted(hub.line)
  await waitFor(async () => (await full()) === count, "the lost copy").catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}: ${await full()} of ${count}`, {
        cause: error,
      })
    },
  )
}, 30_000)

// Automations issue 12: the sentence of a phone.
//
// The bugs: the phone waits for an answer that never comes, because the Mac
// is away or too old to read. The phone goes away, and the model of the owner
// works on for nobody.
test("a sentence of a phone reaches the runner, and an away runner says so", async () => {
  let asked = 0
  let stopped = 0
  const core = startCore({
    pairs: 1,
    size: 1,
    asks: {
      claude: ({ prompt, signal }) => {
        asked += 1
        if (!prompt.includes("wait for me")) {
          return Promise.resolve({
            kind: "reminder",
            name: "Water the plants",
            prompt: "Water the plants",
            cron: "0 18 * * *",
            guesses: [{ field: "trigger", said: "evening" }],
          })
        }
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            stopped += 1
            reject(new Error("stopped"))
          })
        })
      },
    },
  })
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  const phone = fetchAs(await signIn(db))
  const ask = async (runner: string, text: string, signal?: AbortSignal) => {
    const url = new URL("/v1/automations/draft", hub.server.url)
    const answer = await phone(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url.origin },
      body: JSON.stringify({
        text,
        timeZone: "Europe/Paris",
        provider: "claude",
        runner,
      }),
      ...(signal === undefined ? {} : { signal }),
    })
    expect(answer.status).toBe(200)
    return answer.json()
  }
  const away = {
    state: "none",
    reason: "away",
    message: "This Mac is away. Fill in the fields.",
  }
  const text = "remind me every evening to water the plants"
  expect(await ask(core.id, text)).toEqual(away)

  const line = startLine(core, await pairingFor(core, hub.server.url))
  await waitFor(() => hub.line.isOpen(core.id), "the line opens")
  expect(await ask(core.id, text)).toMatchObject({
    state: "read",
    draft: {
      fields: {
        kind: "reminder",
        trigger: { rule: { cron: "0 18 * * *", timeZone: "Europe/Paris" } },
      },
      guesses: [{ field: "trigger", said: "evening" }],
    },
  })

  // The phone goes away: the read on the Mac ends too.
  const leave = new AbortController()
  const left = ask(core.id, "wait for me every day", leave.signal).catch(
    () => "left",
  )
  await waitFor(() => asked === 2, "the runner reads")
  leave.abort()
  expect(await left).toBe("left")
  await waitFor(() => stopped === 1, "the read ends")

  // The line drops during a read: the phone hears it at once.
  const cut = ask(core.id, "wait for me every week")
  await waitFor(() => asked === 3, "the runner reads again")
  await line.stop()
  expect(await cut).toEqual(away)
  await waitFor(() => stopped === 2, "the read ends with the line")

  // A runner of before the feature gets no frame that it does not know.
  const old = crypto.randomUUID()
  const credential = await signIn(db, { runner: old })
  const lineUrl = new URL("/v1/runner/line", hub.server.url)
  lineUrl.protocol = "ws:"
  const fake = await connectFakeRunner(lineUrl.href, {
    authorization: credential.authorization,
    hello: {
      type: "hello",
      version: PROTOCOL_VERSION,
      runner: old,
      name: "Old Mac",
      features: ["reminder.post"],
    },
  })
  cleanups.push(() => fake.close())
  await fake.next("welcome")
  expect(await ask(old, text)).toEqual(away)
  expect(fake.received.map(({ type }) => type)).not.toContain("draft.ask")
}, 30_000)

// No-folder threads issue 03: "Show folder" in a browser.
//
// The bugs: a browser never gets the folder of a chat, because the hub does
// not pass the question on. A runner that is older than the hub gets a frame
// that it does not know, and the app waits for its answer.
test("a browser reads the folder of a chat, and an older runner has none", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hub-home-")))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, "data")
  mkdirSync(data)
  const core = startCore({ pairs: 1, size: 1 })
  const thread = crypto.randomUUID()
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  const browser = fetchAs(await signIn(db))
  const home = async (id: string) => {
    const answer = await browser(
      new URL(`/v1/threads/${id}/home`, hub.server.url),
      { headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) } },
    )
    expect(answer.status).toBe(200)
    return answer.json()
  }
  await runTurn(core, thread, "write a file", true)
  const path = makeThreadHome(data, thread)
  writeFileSync(join(path, "a.md"), "a")
  const line = startLine(
    core,
    await pairingFor(core, hub.server.url),
    undefined,
    data,
  )
  await waitFor(() => copyEquals(core, thread), "the copy")
  expect(await home(thread)).toEqual({ home: { path, files: 1 } })
  await line.stop()
  await waitFor(() => !hub.line.isOpen(core.id), "the line closes")
  expect(await home(thread)).toEqual({ home: null })

  const summary = core.thread(thread)
  if (summary === null) throw new Error("The runner holds no such thread.")
  const credential = await signIn(db, { runner: core.id })
  const lineUrl = new URL("/v1/runner/line", hub.server.url)
  lineUrl.protocol = "ws:"
  const old = await connectFakeRunner(lineUrl.href, {
    authorization: credential.authorization,
    hello: {
      type: "hello",
      version: PROTOCOL_VERSION,
      runner: core.id,
      name: "Old Mac",
      features: ["reminder.post"],
    },
  })
  cleanups.push(() => old.close())
  await old.next("welcome")
  old.send({
    type: "index",
    threads: [
      {
        thread,
        log: core.logAfter(thread, 0, 1)?.id,
        seq: summary.seq,
        summary,
      },
    ],
  })
  await old.next("ack")
  expect(await home(thread)).toEqual({ home: null })
  expect(old.received.map(({ type }) => type)).not.toContain("home.ask")
}, 30_000)

// Remove the agents in code issue 02: a thread that starts on the phone.
//
// The bugs: the page of a phone does not know which folders the owner trusts
// on the Mac, nor its models and modes. The answer carries the command line of
// an agent, which can hold a key, off the Mac. A runner that is older than the
// hub gets a frame that it does not know, and the page waits for its answer.
test("a phone reads what a new thread on a Mac can take, and an older runner says nothing", async () => {
  const cache = join(homedir(), ".cache")
  mkdirSync(cache, { recursive: true })
  const root = realpathSync(mkdtempSync(join(cache, "hub-new-")))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const trusted = join(root, "trusted")
  const other = join(root, "other")
  mkdirSync(trusted)
  mkdirSync(other)
  const core = startCore({ pairs: 1, size: 1 })
  await core.repositories.add(trusted, true)
  await core.repositories.add(other, false)
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  const phone = fetchAs(await signIn(db))
  const facts = async (runner: string) => {
    const answer = await phone(
      new URL(`/v1/runners/${runner}/new-thread`, hub.server.url),
      { headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) } },
    )
    expect(answer.status).toBe(200)
    return newThreadAnswerSchema.parse(await answer.json()).facts
  }
  const provider: ProviderInfo = {
    id: "acp-1",
    label: "Agent",
    kind: "acp",
    ready: true,
    models: [{ value: "m", label: "M", efforts: [] }],
    defaultModel: "m",
    modes: [{ value: "ask", label: "Ask" }],
    defaultMode: "ask",
    agent: { command: "agent", args: ["--key", "k-123"], env: [] },
  }
  const line = startLine(
    core,
    await pairingFor(core, hub.server.url),
    undefined,
    undefined,
    async () => [provider],
  )
  await waitFor(() => hub.line.isOpen(core.id), "the line opens")
  const read = await facts(core.id)
  const { agent: _, ...sent } = provider
  expect(read?.providers).toEqual([sent])
  expect(
    new Map(read?.repositories.map((one) => [one.folder, one.trusted])),
  ).toEqual(
    new Map([
      [trusted, true],
      [other, false],
    ]),
  )
  await line.stop()
  await waitFor(() => !hub.line.isOpen(core.id), "the line closes")
  expect(await facts(core.id)).toBeNull()

  const credential = await signIn(db, { runner: core.id })
  const lineUrl = new URL("/v1/runner/line", hub.server.url)
  lineUrl.protocol = "ws:"
  const old = await connectFakeRunner(lineUrl.href, {
    authorization: credential.authorization,
    hello: {
      type: "hello",
      version: PROTOCOL_VERSION,
      runner: core.id,
      name: "Old Mac",
      features: ["thread.home"],
    },
  })
  cleanups.push(() => old.close())
  await old.next("welcome")
  expect(await facts(core.id)).toBeNull()
  expect(old.received.map(({ type }) => type)).not.toContain("new.ask")
}, 30_000)

// Remove the agents in code issue 02. The bugs: a new thread from the phone
// never reaches the Mac. The hub answers the phone before it holds the copy,
// so the page of the new thread says that no thread has this id. A thread that
// waits for a Mac that is off has no page at all, also after a reload, and an
// open page never shows the turn when the Mac comes back.
test("a new thread from the phone reaches the Mac, now or when the Mac is back", async () => {
  const core = startCore({ pairs: 1, size: 1 })
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  const pairing = await pairingFor(core, hub.server.url)
  const phone = fetchAs(await signIn(db))
  const headers = { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) }
  const at = (path: string) => new URL(path, hub.server.url)
  const create = async (thread: string) => {
    const answer = await phone(at(`/v1/threads/${thread}/commands`), {
      method: "POST",
      headers: {
        ...headers,
        origin: new URL(hub.server.url).origin,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        id: crypto.randomUUID(),
        thread,
        type: "thread.create",
        runner: core.id,
        place: {},
        provider: "fake",
        model: "m",
        permissionMode: "default",
        message: { id: crypto.randomUUID(), text: "Fix the login." },
      }),
    })
    expect(answer.status).toBe(200)
    return ((await answer.json()) as { state: string }).state
  }
  const line = startLine(core, pairing)
  await waitFor(() => hub.line.isOpen(core.id), "the line opens")

  const now = crypto.randomUUID()
  expect(await create(now)).toBe("accepted")
  // At once, as the page does it.
  const opened = await phone(at(`/v1/threads/${now}`), { headers })
  expect(opened.status).toBe(200)
  await waitFor(() => results(core, now) === 1, "the turn on the Mac")

  await line.stop()
  await waitFor(() => !hub.line.isOpen(core.id), "the line closes")
  const later = crypto.randomUUID()
  expect(await create(later)).toBe("waiting")
  const summary = await phone(at(`/v1/threads/${later}`), { headers })
  expect(await summary.json()).toMatchObject({
    thread: {
      id: later,
      runner: core.id,
      mailboxWaiting: 1,
      owner: { name: "Test Mac", open: false },
    },
  })
  const page = await framesOf(phone, at(`/v1/threads/${later}/events`), headers)
  await waitFor(() => page.some((f) => f.name === "live"), "the open page")
  expect(page.map((f) => f.name)).toEqual(["clock", "session", "live"])
  expect(page[1]?.data).toMatchObject({
    state: "idle",
    mailbox: [{ state: "waiting", command: { type: "thread.create" } }],
  })

  startLine(core, pairing)
  await waitFor(
    () => page.some((f) => (f.data as { type?: unknown }).type === "result"),
    "the turn on the open page",
  )
  expect(page.map((f) => f.name)).toContain("reset")

  const nobody = await phone(at(`/v1/threads/${crypto.randomUUID()}`), {
    headers,
  })
  expect(nobody.status).toBe(404)
}, 30_000)

/** The frames of the stream of a thread, as they come. */
async function framesOf(
  read: ReturnType<typeof fetchAs>,
  url: URL,
  headers: Record<string, string>,
) {
  const abort = new AbortController()
  cleanups.push(() => abort.abort())
  const { body } = await read(url, { headers, signal: abort.signal })
  if (body === null) throw new Error("The stream has no body.")
  const frames: { name: string; data: unknown }[] = []
  void (async () => {
    let text = ""
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
      const blocks = (text + chunk).split("\n\n")
      text = blocks.pop() ?? ""
      for (const block of blocks) {
        const name = /^event: (.*)$/m.exec(block)?.[1]
        const data = /^data: (.*)$/m.exec(block)?.[1]
        if (data === undefined) continue
        frames.push({ name: name ?? "message", data: JSON.parse(data) })
      }
    }
  })().catch(() => undefined)
  return frames
}

// Remove the agents in code issue 10. The bugs: a thread in a folder from the
// dialog never gets its icon, as the app sends no repository name. A thread
// that an older runner made with no name keeps none. A repository shows no
// icon once the service reads no GitHub.
test("a thread in a folder from the dialog never gets its icon", async () => {
  const folder = realpathSync(mkdtempSync(join(markableTempdir(), "icon-")))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const git = (...args: string[]) => {
    const done = spawnSync("git", ["-C", folder, ...args])
    if (done.status !== 0) throw new Error(done.stderr.toString())
  }
  const icon = "<svg><script>alert(1)</script></svg>"
  git("init", "--quiet")
  mkdirSync(join(folder, "web/public"), { recursive: true })
  writeFileSync(join(folder, "web/public/favicon.svg"), icon)
  writeFileSync(join(folder, "logo.svg"), "<svg></svg>")
  git("add", ".")

  const data = mkdtempSync(join(tmpdir(), "hub-icon-"))
  cleanups.push(() => rmSync(data, { recursive: true, force: true }))
  const create = async (core: Runner) => {
    const thread = crypto.randomUUID()
    const receipt = await core.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner: core.id,
      place: { folder },
      provider: "fake",
      model: "m",
      permissionMode: "default",
      message: { id: crypto.randomUUID(), text: "Hello" },
    })
    expect(receipt.state).toBe("accepted")
    await waitFor(() => results(core, thread) === 1, "the turn ends")
    return thread
  }
  const before = startCore({ pairs: 1, size: 1, folder: data })
  await before.repositories.add(folder, true)
  // With no `origin`, the thread is as an older runner made it.
  const held = await create(before)
  expect(before.thread(held)?.place.repository).toBeUndefined()
  await before.stop()

  git("remote", "add", "origin", "git@github.com:Example-Org/Icons.git")
  const core = startCore({ pairs: 1, size: 1, folder: data })
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  startLine(core, await pairingFor(core, hub.server.url))
  const fresh = await create(core)
  expect(core.thread(fresh)?.place.repository).toBe("Example-Org/Icons")

  const browser = fetchAs(await signIn(db))
  const get = (path: string) => browser(new URL(path, hub.server.url))
  for (const thread of [held, fresh]) {
    await waitFor(async () => {
      const answer = await browser(new URL("/v1/threads", hub.server.url), {
        headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
      })
      const { threads } = (await answer.json()) as { threads: ThreadSummary[] }
      return (
        threads.find((one) => one.id === thread)?.place.repository ===
        "Example-Org/Icons"
      )
    }, "the copy gets the name of the repository")
  }
  const mark = "/api/repositories/example-org/icons/mark"
  await waitFor(async () => (await get(mark)).ok, "the icon")
  const answer = await get(mark)
  expect(await answer.text()).toBe(icon)
  expect(answer.headers.get("content-security-policy")).toContain("sandbox")
}, 60_000)

/** The `session` frames of the stream of a thread, as they come. */
async function sessionsOf(
  read: ReturnType<typeof fetchAs>,
  url: URL,
  headers: Record<string, string>,
) {
  const abort = new AbortController()
  cleanups.push(() => abort.abort())
  const response = await read(url, {
    headers: {
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      ...headers,
    },
    signal: abort.signal,
  })
  const { body } = response
  if (body === null) throw new Error("The stream has no body.")
  const frames: Pick<ThreadState, "state" | "commands" | "commandsKept">[] = []
  void (async () => {
    let text = ""
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
      const blocks = (text + chunk).split("\n\n")
      text = blocks.pop() ?? ""
      for (const block of blocks) {
        if (!block.startsWith("event: session\n")) continue
        frames.push(JSON.parse(block.slice(block.indexOf("data: ") + 6)))
      }
    }
  })().catch(() => undefined)
  return frames
}

// Thread protocol issue 18. The bugs: an app from before the rule gets a
// state with no slash commands and empties its menu. An app that opens the
// thread again, or a line that connects again, gets no list. Each state
// carries the whole list to an app that holds it.
test("an app loses the slash commands of a thread on the hub, or gets them with each state", async () => {
  const commands: SlashCommand[] = [
    { name: "plan", description: "Plan.", source: "agent" },
  ]
  const core = startCore({ pairs: 1, size: 1, commands })
  const thread = crypto.randomUUID()
  const hub = startHub()
  cleanups.push(() => hub.server.stop())
  const pairing = await pairingFor(core, hub.server.url)
  await runTurn(core, thread, "one", true)
  const first = startLine(core, pairing)
  await waitFor(() => copyEquals(core, thread), "the copy")
  const read = fetchAs(await signIn(db))
  const url = new URL(`/v1/threads/${thread}/events?tail=0`, hub.server.url)
  const asks = { [COMMANDS_HEADER]: COMMANDS_ON_CHANGE }
  const app = await sessionsOf(read, url, asks)
  const older = await sessionsOf(read, url, {})
  await waitFor(() => app.length > 0 && older.length > 0, "the first state")

  const turn = async (text: string) => {
    const before = [app.length, older.length] as const
    await runTurn(core, thread, text, false)
    await waitFor(
      () =>
        app.length > before[0] &&
        older.length > before[1] &&
        app.at(-1)?.state === "idle" &&
        older.at(-1)?.state === "idle",
      "the states of the turn",
    )
  }
  await turn("two")
  await first.stop()
  await waitFor(() => !hub.line.isOpen(core.id), "the line closes")
  startLine(core, pairing)
  await waitFor(() => hub.line.isOpen(core.id), "the line opens again")
  await turn("three")

  expect(app[0]?.commands).toEqual(commands)
  for (const frame of app.slice(1)) {
    expect(frame.commands).toBeUndefined()
    expect(frame.commandsKept).toBe(true)
  }
  for (const frame of older) {
    expect(frame.commands).toEqual(commands)
    expect(frame.commandsKept).toBeUndefined()
  }
  const again = await sessionsOf(read, url, asks)
  await waitFor(() => again.length > 0, "the state of a new stream")
  expect(again[0]?.commands).toEqual(commands)
}, 30_000)
