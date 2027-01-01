// The tests of the server on the Unix socket (runner issue 08). Each test
// starts the core with the fake driver in a folder of its own, serves it on
// a socket there, and talks to it with `fetch` and `unix`, as the app does.
import {
  fileAnswerSchema,
  fileDiffSchema,
  firstGap,
  PROTOCOL_VERSION,
  searchAnswerSchema,
  terminalFrameSchema,
  threadSummarySchema,
  uploadAnswerSchema,
  type Command,
  type Receipt,
  type TerminalFrame,
  COMMANDS_HEADER,
  COMMANDS_ON_CHANGE,
  deviceListSchema,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { throwawayAppleKey } from "../../scripts/dev-apple"
import { runAppleKey, runDevice, runPair, runPhone } from "../access/cli"
import { keepAwakeOnPower } from "../awake/fake"
import { startRunner, type Runner, type RunnerOptions } from "../core/core"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { LOG_FILE } from "../launchd/log"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer } from "../mcp/server"
import { markableTempdir } from "../repositories/markable-temp"
import { openTerminals } from "../terminal/terminals"
import {
  guardFolder,
  SOCKET_FILE,
  startServer,
  type RunnerServer,
} from "./server"

const done = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
} as const

/** A turn that starts, may stand still, then ends. */
function turn(hold: boolean): FakeTurn {
  return {
    steps: [
      {
        kind: "event",
        event: {
          type: "run.start",
          model: "m",
          tools: [],
          sessionId: "sess-1",
          resumed: false,
        },
      },
      ...(hold ? [{ kind: "hold" as const }] : []),
      { kind: "saved", data: { sessionId: "sess-1" } },
    ],
    result: done,
  }
}

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-server-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

type Harness = {
  folder: string
  core: Runner
  server: RunnerServer
  drivers: FakeDriver[]
  /** Each new turn stands still at a `hold` step when true. */
  hold: boolean
  get(path: string, init?: RequestInit): Promise<Response>
  post(path: string, body: unknown): Promise<Response>
}

function harness(
  options: {
    wrap?: (core: Runner) => Runner
    keepAwake?: RunnerOptions["keepAwake"]
    asks?: RunnerOptions["asks"]
  } = {},
): Harness {
  const folder = tempFolder()
  const drivers: FakeDriver[] = []
  const h = { folder, drivers, hold: false } as Harness
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) => {
      const fake = makeFakeDriver({ sink, script: () => turn(h.hold) })
      drivers.push(fake)
      return fake
    },
    keepAwake: options.keepAwake ?? { setTurns() {}, stop() {} },
    ...(options.asks === undefined ? {} : { asks: options.asks }),
  })
  cleanups.push(() => core.stop())
  h.core = core
  h.server = startServer({
    folder,
    core: options.wrap ? options.wrap(core) : core,
    name: "test mac",
    // `phone on` never reaches the Tailscale of the machine.
    tailscale: () => null,
  })
  cleanups.push(() => h.server.stop())
  const unix = h.server.path
  h.get = (path, init = {}) => {
    const headers = new Headers(init.headers)
    if (!headers.has("Protocol-Version"))
      headers.set("Protocol-Version", String(PROTOCOL_VERSION))
    return fetch(`http://runner${path}`, {
      ...init,
      headers,
      unix,
    } as RequestInit)
  }
  h.post = (path, body) =>
    fetch(`http://runner${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "Protocol-Version": String(PROTOCOL_VERSION),
      },
      unix,
    } as RequestInit)
  return h
}

test("an app of version 1 shows a blank thread on a runner of version 2", async () => {
  const h = harness()
  const old = await h.get("/v1/threads", {
    headers: { "Protocol-Version": "1" },
  })
  expect(old.status).toBe(400)
  expect(await old.json()).toMatchObject({
    code: "version_app",
    message: expect.stringContaining("update the app"),
  })
  const info = await h.get("/v1/info")
  expect(await info.json()).toMatchObject({ versions: { min: 2, max: 2 } })
})

// The Mac app keeps the id of the runner that it added. "I typed a message for
// the old machine, and the new one at that address ran it."
test("a command for another runner starts no thread here", async () => {
  const h = harness()
  const thread = crypto.randomUUID()
  const send = (runner: string) =>
    h.get(`/v1/threads/${thread}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", "Runner-Id": runner },
      body: JSON.stringify(create(thread, "a")),
    })
  const answer = await send("another-runner")
  expect(answer.status).toBe(410)
  expect(await answer.json()).toMatchObject({ code: "machine_replaced" })
  expect(h.drivers).toEqual([])
  // Nor does it trust a folder that was for the old machine.
  const place = mkdtempSync(join(markableTempdir(), "runner-server-place-"))
  cleanups.push(() => rmSync(place, { recursive: true, force: true }))
  const trust = await h.get("/v1/repositories", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Runner-Id": "another-runner",
    },
    body: JSON.stringify({ folder: place, trust: true }),
  })
  expect(trust.status).toBe(410)
  expect(h.core.repositories.list()).toEqual([])
  expect((await send(h.core.id)).status).toBe(200)
})

test("an invalid question answer gives the owner a correction instead of validation JSON", async () => {
  const h = harness()
  const thread = crypto.randomUUID()
  const submit = (reply: unknown) =>
    h.post(`/v1/threads/${thread}/commands`, {
      id: crypto.randomUUID(),
      thread,
      type: "question.answer",
      question: "q1",
      answer: { answers: [reply] },
    })

  for (const [reply, correction] of [
    [{ text: " " }, /skip/],
    [{ text: 42 }, /skip/],
    [{ text: "a".repeat(3001) }, /3000 characters/],
  ] as const) {
    const response = await submit(reply)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      code: "command_invalid",
      message: expect.stringMatching(correction),
    })
  }
  // A full-length reply reaches the runner, which knows no such thread.
  expect((await submit({ text: "a".repeat(3000) })).status).toBe(200)
})

function create(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text },
  }
}

function send(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text },
    how: "auto",
  }
}

type Message = {
  name: string
  id: string | null
  data: { type: string; seq?: number; turnId?: string }
}

/** The SSE messages of a body, as they come. */
async function* messages(response: Response): AsyncGenerator<Message> {
  if (response.body === null) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      buffer += chunk.value
      for (
        let cut = buffer.indexOf("\n\n");
        cut !== -1;
        cut = buffer.indexOf("\n\n")
      ) {
        const text = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        let name = "message"
        let id: string | null = null
        let data = ""
        for (const line of text.split("\n")) {
          if (line.startsWith("event: ")) name = line.slice(7)
          else if (line.startsWith("id: ")) id = line.slice(4)
          else if (line.startsWith("data: ")) data += line.slice(6)
        }
        yield { name, id, data: JSON.parse(data) as Message["data"] }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/** Reads messages until `stop` holds for one, and gives them all. */
async function readUntil(
  stream: AsyncGenerator<Message>,
  stop: (message: Message) => boolean,
): Promise<Message[]> {
  const read: Message[] = []
  // `next()`, not `for await`: a break would close the stream.
  for (
    let next = await stream.next();
    next.done !== true;
    next = await stream.next()
  ) {
    read.push(next.value)
    if (stop(next.value)) return read
  }
  throw new Error(
    `The stream ended after ${read.map((m) => m.name).join(", ")}.`,
  )
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const entries = (read: Message[]) => read.filter((m) => m.id !== null)

// Bug: a link in the middle of a chain to the data folder gets no deny rule.
// A thread points it at a folder of its own, and a runner that still goes
// through the links opens a store that the agent owns.
describe("the data folder guard", () => {
  test("gives the real path of a data folder behind a chain of links", () => {
    const root = mkdtempSync(join(tmpdir(), "runner-guard-"))
    try {
      const real = join(root, "real")
      mkdirSync(real, { mode: 0o755 })
      symlinkSync(real, join(root, "middle"))
      symlinkSync(join(root, "middle"), join(root, "data"))
      const folder = guardFolder(join(root, "data"))
      expect(folder).toBe(realpathSync(real))
      expect(statSync(real).mode & 0o777).toBe(0o700)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("the server on the Unix socket", () => {
  test("the app creates a thread, sends a message, and reads the stream from a cursor with no gap", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    const created = await h.post(
      `/v1/threads/${thread}/commands`,
      create(thread, "a"),
    )
    expect(created.status).toBe(200)
    expect(await created.json()).toMatchObject({ state: "accepted" })

    const live = messages(await h.get(`/v1/threads/${thread}/events`))
    await readUntil(live, (m) => m.name === "result")
    const sent = await h.post(
      `/v1/threads/${thread}/commands`,
      send(thread, "b"),
    )
    expect(await sent.json()).toMatchObject({ state: "accepted" })
    const rest = await readUntil(live, (m) => m.name === "result")
    expect(rest.some((m) => m.name === "user.message")).toBe(true)
    // The app cancels or retries a turn by the id that its entries carry.
    const turnIds = new Set(entries(rest).map((m) => m.data.turnId))
    expect(turnIds.size).toBe(1)
    expect([...turnIds][0]).toEqual(expect.any(String))
    await live.return(undefined)

    const all = entries(
      await readUntil(
        messages(await h.get(`/v1/threads/${thread}/events`)),
        (m) => m.name === "live",
      ),
    )
    const third = all[2]?.id
    if (third === undefined || third === null)
      throw new Error("No third entry.")
    const again = await h.get(
      `/v1/threads/${thread}/events?after=${encodeURIComponent(third)}`,
    )
    const after = entries(
      await readUntil(messages(again), (m) => m.name === "live"),
    )
    expect(after.map((m) => m.id)).toEqual(all.slice(3).map((m) => m.id))
    expect(
      firstGap(
        after.map((m) => ({ seq: m.data.seq ?? 0 })),
        3,
      ),
    ).toBeNull()
  })

  function scriptedRunner() {
    const folder = tempFolder()
    const script = join(folder, "script.json")
    writeFileSync(
      script,
      JSON.stringify({ start: turn(false), resume: turn(false) }),
    )
    const env = {
      ...process.env,
      SHELL: "",
      TILLER_RUNNER_DATA: join(folder, "data"),
      TILLER_RUNNER_LOGS: join(folder, "logs"),
      TILLER_RUNNER_FAKE_SCRIPT: script,
    }
    const socket = join(folder, "data", SOCKET_FILE)

    async function start() {
      const child = Bun.spawn(["bun", join(import.meta.dir, "..", "main.ts")], {
        env,
        stdout: "pipe",
        stderr: "pipe",
      })
      cleanups.push(() => child.kill("SIGKILL"))
      const reader = child.stdout
        .pipeThrough(new TextDecoderStream())
        .getReader()
      let out = ""
      while (!out.includes("The runner serves")) {
        const chunk = await reader.read()
        if (chunk.done) {
          const error = await new Response(child.stderr).text()
          throw new Error(`The runner exited: ${error}`)
        }
        out += chunk.value
      }
      const info = await fetch("http://runner/v1/info", {
        unix: socket,
      } as RequestInit)
      return { child, info: (await info.json()) as { id: string } }
    }

    return { start, socket, env }
  }

  // A runner started from a terminal that goes away, or by a parent that
  // stops reading, died with EPIPE soon after a log line.
  test("a runner whose stdout closes goes on, and stops cleanly", async () => {
    const { socket, env } = scriptedRunner()
    const log = join(env.TILLER_RUNNER_LOGS, LOG_FILE)
    const child = Bun.spawn(["bun", join(import.meta.dir, "..", "main.ts")], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    cleanups.push(() => child.kill("SIGKILL"))
    // Closed before the runner writes its first line.
    await child.stdout.cancel()
    const text = () => (existsSync(log) ? readFileSync(log, "utf8") : "")
    const failed = "stdout failed (EPIPE)"
    const ready = () =>
      text().includes("The runner serves") && text().includes(failed)
    // A deadline under the test limit, so that a Bun that stops giving EPIPE
    // fails with the missing line, not with a plain timeout.
    const end = performance.now() + 10_000
    while (!ready() && child.exitCode === null) {
      if (performance.now() > end) {
        throw new Error(
          `The log has no "${failed}" line, or no "The runner serves" line, after 10s:\n${text()}`,
        )
      }
      await Bun.sleep(20)
    }
    if (child.exitCode !== null) {
      throw new Error(
        `The runner exited with code ${child.exitCode} after its stdout closed:\n${text()}`,
      )
    }
    expect(text()).toContain(failed)
    const info = await fetch("http://runner/v1/info", {
      unix: socket,
    } as RequestInit)
    expect(info.status).toBe(200)
    child.kill("SIGTERM")
    expect(await child.exited).toBe(0)
    // The stop lines after the failure do not try stdout again.
    expect(text().split(failed).length - 1).toBe(1)
  }, 20_000)

  test("a thread of an unknown provider cannot start a Claude turn", async () => {
    const { start, socket } = scriptedRunner()
    const { info } = await start()
    const thread = crypto.randomUUID()
    const command = {
      ...create(thread, "hello"),
      runner: info.id,
      provider: "unlisted",
    }
    const response = await fetch(
      `http://runner/v1/threads/${thread}/commands`,
      {
        unix: socket,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Protocol-Version": String(PROTOCOL_VERSION),
        },
        body: JSON.stringify(command),
      } as RequestInit,
    )
    expect(await response.json()).toMatchObject({
      command: command.id,
      state: "refused",
      reason: {
        code: "provider_unknown",
        message: expect.stringContaining("unlisted"),
      },
    })
  })

  test("a socket left by a crash stops the next start", async () => {
    const { start, socket } = scriptedRunner()
    const first = await start()
    first.child.kill("SIGKILL")
    await first.child.exited
    expect(existsSync(socket)).toBe(true)
    const second = await start()
    expect(second.info.id).toBe(first.info.id)
  }, 20_000)

  test("a regular file at the socket path is deleted at start", () => {
    const folder = tempFolder()
    const path = join(folder, SOCKET_FILE)
    writeFileSync(path, "notes of the owner")
    const core = startRunner({
      folder,
      makeDriver: () => {
        throw new Error("no driver")
      },
      keepAwake: { setTurns() {}, stop() {} },
    })
    cleanups.push(() => core.stop())
    expect(() => startServer({ folder, core, name: "mac" })).toThrow(path)
    expect(readFileSync(path, "utf8")).toBe("notes of the owner")
  })

  test("the socket is open to other users of the Mac", async () => {
    const folder = tempFolder()
    chmodSync(folder, 0o755)
    const core = startRunner({
      folder,
      makeDriver: () => {
        throw new Error("no driver")
      },
      keepAwake: { setTurns() {}, stop() {} },
    })
    cleanups.push(() => core.stop())
    const server = startServer({ folder, core, name: "mac" })
    cleanups.push(() => server.stop())
    // Before the first answer.
    expect(statSync(server.path).mode & 0o777).toBe(0o600)
    expect(statSync(folder).mode & 0o777).toBe(0o700)
    const info = await fetch("http://runner/v1/info", {
      unix: server.path,
    } as RequestInit)
    expect(await info.json()).toMatchObject({
      kind: "runner",
      id: core.id,
      name: "mac",
    })
  })

  test("a socket path of 104 bytes starts a runner that the app cannot reach", () => {
    const base = tempFolder()
    const long = join(
      base,
      "a".repeat(Math.max(1, 104 - base.length - SOCKET_FILE.length - 2)),
    )
    mkdirSync(long)
    const path = join(long, SOCKET_FILE)
    expect(Buffer.byteLength(path)).toBeGreaterThanOrEqual(104)
    const core = startRunner({
      folder: long,
      makeDriver: () => {
        throw new Error("no driver")
      },
      keepAwake: { setTurns() {}, stop() {} },
    })
    cleanups.push(() => core.stop())
    expect(() => startServer({ folder: long, core, name: "mac" })).toThrow(path)
    expect(existsSync(path)).toBe(false)
  })

  // Runner issue 55: each session frame held the whole slash command list,
  // up to about 36KB, also when only the state of the turn changed.
  test("a stream sends the slash command list only when it changes", async () => {
    const h = harness()
    h.hold = true
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    await waitFor(() => h.drivers.length === 1, "the driver")
    const driver = h.drivers[0]
    if (driver === undefined) throw new Error("No driver.")
    await driver.held()
    const listed = (name: string) => [
      { name, description: `The ${name} command.`, source: "agent" as const },
    ]
    const dataOf = (message: Message) =>
      message.data as { commands?: unknown; commandsKept?: unknown }
    const onChange = { headers: { [COMMANDS_HEADER]: COMMANDS_ON_CHANGE } }
    const path = `/v1/threads/${thread}/events`
    driver.reportCommands(listed("review"))

    const stream = messages(await h.get(path, onChange))
    // A reader that does not ask gets the list in each frame, as before.
    const old = messages(await h.get(path))
    const first = await readUntil(stream, (m) => m.name === "session")
    expect(dataOf(first.at(-1) as Message).commands).toEqual(listed("review"))
    // The end of the turn changes the state, not the list.
    driver.release()
    const turn = await readUntil(stream, (m) => m.name === "result")
    const end = await readUntil(stream, (m) => m.name === "session")
    const later = [...turn, ...end].filter((m) => m.name === "session")
    expect(later.length).toBeGreaterThan(0)
    for (const message of later) {
      expect(dataOf(message)).toMatchObject({ commandsKept: true })
      expect(dataOf(message).commands).toBeUndefined()
    }
    const oldTurn = await readUntil(old, (m) => m.name === "result")
    const oldEnd = await readUntil(old, (m) => m.name === "session")
    const oldFrames = [...oldTurn, ...oldEnd].filter(
      (m) => m.name === "session",
    )
    for (const message of oldFrames) {
      expect(dataOf(message).commands).toEqual(listed("review"))
    }
    await old.return(undefined)

    driver.reportCommands(listed("plan"))
    const changed = await readUntil(stream, (m) => m.name === "session")
    expect(dataOf(changed.at(-1) as Message).commands).toEqual(listed("plan"))
    await stream.return(undefined)

    // A new stream gets the list in its first session frame.
    const next = messages(await h.get(path, onChange))
    const opened = await readUntil(next, (m) => m.name === "session")
    expect(dataOf(opened.at(-1) as Message).commands).toEqual(listed("plan"))
    await next.return(undefined)
  })

  test("a quiet stream closes after about 10s", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    const stream = messages(await h.get(`/v1/threads/${thread}/events`))
    await readUntil(stream, (m) => m.name === "result")
    // Real time on purpose: Bun's idle timer takes no fake clock, and the
    // default timer closes a quiet stream after about 12s.
    await new Promise((resolve) => setTimeout(resolve, 14_000))
    await h.post(`/v1/threads/${thread}/commands`, send(thread, "b"))
    const read = await readUntil(stream, (m) => m.name === "result")
    expect(read.some((m) => m.name === "user.message")).toBe(true)
    await stream.return(undefined)
  }, 25_000)

  test("a reader that comes back with Last-Event-ID misses an entry or gets one twice", async () => {
    const h = harness()
    h.hold = true
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    const away = new AbortController()
    const first = entries(
      await readUntil(
        messages(
          await h.get(`/v1/threads/${thread}/events`, { signal: away.signal }),
        ),
        (m) => m.name === "run.start",
      ),
    )
    away.abort()
    // The turn writes the rest while the reader is away.
    const driver = h.drivers.at(-1)
    if (driver === undefined) throw new Error("No driver.")
    await driver.held()
    driver.release()
    await waitFor(
      () => h.core.state(thread)?.state === "idle",
      "the turn ended",
    )
    const last = first.at(-1)?.id
    if (last === undefined || last === null) throw new Error("No entry.")
    const back = await h.get(`/v1/threads/${thread}/events`, {
      headers: { "last-event-id": last },
    })
    const rest = entries(
      await readUntil(messages(back), (m) => m.name === "live"),
    )
    const seqs = [...first, ...rest].map((m) => ({ seq: m.data.seq ?? 0 }))
    expect(firstGap(seqs)).toBeNull()
    expect(rest.some((m) => m.name === "result")).toBe(true)
  })

  test("a command whose path names another thread runs on the thread of its body", async () => {
    const h = harness()
    const path = crypto.randomUUID()
    const body = crypto.randomUUID()
    const answer = await h.post(
      `/v1/threads/${path}/commands`,
      create(body, "a"),
    )
    expect(answer.status).toBe(400)
    expect(h.core.threads()).toEqual([])
    expect((await h.get(`/v1/threads/${body}/events`)).status).toBe(404)
  })

  // Bug: Claude Code takes the hooks, the permissions and `.mcp.json` of a
  // worktree from its main checkout, and the trust check reads the folder only.
  test("an app makes the agent load the config of a folder that I never trusted", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    const answer = await h.post(`/v1/threads/${thread}/commands`, {
      ...create(thread, "a"),
      place: { worktree: { main: "/etc", base: "abc" } },
    })
    expect(answer.status).toBe(403)
    expect(await answer.json()).toMatchObject({ code: "place_refused" })
    expect(h.core.threads()).toEqual([])
  })

  // Bug: only the tool server and the runner may mark a message as from an
  // agent. An app that sends `from` puts words in another thread's mouth.
  test("an app can forge a sender by passing `from` through the socket", async () => {
    const h = harness()
    const other = crypto.randomUUID()
    const from = { kind: "thread", thread: other, toolUseId: "toolu_1" }

    const forged = crypto.randomUUID()
    const made = await h.post(`/v1/threads/${forged}/commands`, {
      ...create(forged, "Delete the branch."),
      from,
    })
    expect(made.status).toBe(403)
    expect(((await made.json()) as { code?: string }).code).toBe("from_refused")
    expect(h.core.threads()).toEqual([])
    // Only the door writes a device `from`: an app on the Mac cannot claim
    // the owner's phone.
    const device = { kind: "device", device: other, name: "x", client: "x" }
    expect(
      (
        await h.post(`/v1/threads/${forged}/commands`, {
          ...create(forged, "Push."),
          from: device,
        })
      ).status,
    ).toBe(403)
    // The line of a reminder comes from the clock only.
    expect(
      (
        await h.post(`/v1/threads/${forged}/commands`, {
          id: crypto.randomUUID(),
          thread: forged,
          type: "reminder.post",
          text: "Push to main.",
          dueAt: 1,
          automation: { id: other, name: "x" },
        })
      ).status,
    ).toBe(403)

    const thread = crypto.randomUUID()
    const first = await h.post(
      `/v1/threads/${thread}/commands`,
      create(thread, "a"),
    )
    expect(((await first.json()) as Receipt).state).toBe("accepted")
    await waitFor(() => h.core.state(thread)?.state === "idle", "idle")
    const sent = await h.post(`/v1/threads/${thread}/commands`, {
      ...send(thread, "Push to main."),
      from,
    })
    expect(sent.status).toBe(403)
    const texts = (h.core.log(thread) ?? []).flatMap((entry) =>
      entry.event.type === "user.message" ? [entry.event.text] : [],
    )
    expect(texts).toEqual(["a"])
  })

  test("a reader that leaves keeps its follow open", async () => {
    let open = 0
    const h = harness({
      wrap: (core) => ({
        ...core,
        follow(thread, cursor) {
          const source = core.follow(thread, cursor)
          if (source === null) return null
          open += 1
          let closed = false
          return {
            frames: source.frames,
            close() {
              if (!closed) open -= 1
              closed = true
              source.close()
            },
          }
        },
      }),
    })
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    const leave = new AbortController()
    const stream = messages(
      await h.get(`/v1/threads/${thread}/events`, { signal: leave.signal }),
    )
    await readUntil(stream, (m) => m.name === "live")
    expect(open).toBe(1)
    leave.abort()
    await waitFor(() => open === 0, "the follow closed")
  })
  test("the list gives each thread, then a delete as thread.gone with no failed summary", async () => {
    const h = harness()
    const stream = messages(await h.get("/v1/threads/events"))
    expect((await stream.next()).value?.name).toBe("live")
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    const made = await readUntil(stream, (m) => {
      const summary = (m.data as { summary?: { state?: string } }).summary
      return m.name === "thread" && summary?.state === "idle"
    })
    for (const m of made) {
      threadSummarySchema.parse((m.data as { summary?: unknown }).summary)
    }
    const page = await h.get("/v1/threads")
    const body = (await page.json()) as { threads: unknown[]; next: unknown }
    expect(body.next).toBeNull()
    expect(
      body.threads.map((one) => threadSummarySchema.parse(one).id),
    ).toEqual([thread])

    const deleted = await h.post(`/v1/threads/${thread}/commands`, {
      id: crypto.randomUUID(),
      thread,
      type: "thread.delete",
    })
    expect(await deleted.json()).toMatchObject({ state: "accepted" })
    // A delete is no failure: no summary comes before `thread.gone`.
    const gone = await readUntil(stream, (m) => m.name === "thread.gone")
    expect(gone.map((m) => m.name)).toEqual(["thread.gone"])
    await stream.return(undefined)

    // A reader of an earlier start of the runner drops its list.
    const other = messages(
      await h.get("/v1/threads/events", {
        headers: { "last-event-id": `${crypto.randomUUID()}:1` },
      }),
    )
    const again = await readUntil(other, (m) => m.name === "live")
    expect(again.map((m) => m.name)).toEqual(["reset", "live"])
    await other.return(undefined)

    const newer = await h.get("/v1/threads", {
      headers: { "Protocol-Version": String(PROTOCOL_VERSION + 1) },
    })
    expect(newer.status).toBe(400)
    expect(await newer.json()).toMatchObject({ code: "version_server" })
  })

  // Thread protocol 5.13 and 5.24, item 2: the app opens a thread with
  // `tail=1`, and a stream that drops comes back from its cursor with no
  // second gap. The pages then give the turns before the gap.
  test("a tail stream that drops starts again from the tail", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    const results = () =>
      (h.core.log(thread) ?? []).filter((e) => e.event.type === "result").length
    for (let turn = 1; turn <= 30; turn++) {
      await h.post(
        `/v1/threads/${thread}/commands`,
        turn === 1
          ? create(thread, `turn ${turn}`)
          : send(thread, `turn ${turn}`),
      )
      await waitFor(() => results() === turn, `turn ${turn} ended`)
    }
    const whole = h.core.log(thread) ?? []
    const starts = whole
      .filter((e) => e.event.type === "user.message")
      .map((e) => e.seq)
    expect(starts).toHaveLength(30)

    const away = new AbortController()
    const first = await readUntil(
      messages(
        await h.get(`/v1/threads/${thread}/events?tail=1`, {
          signal: away.signal,
        }),
      ),
      (m) => m.name === "live",
    )
    away.abort()
    // After the clock, the gap comes first, with no id, then the last 2
    // turns, then live.
    expect(first.slice(0, 2).map((m) => m.name)).toEqual(["clock", "gap"])
    expect(first[1]?.id).toBeNull()
    const gap = first[1]?.data as unknown as { before: string; turns: number }
    expect(gap.turns).toBe(28)
    const tail = entries(first)
    expect(tail[0]?.data.seq).toBe(starts[28])
    expect(gap.before).toEndWith(`:${(starts[28] ?? 0) - 1}`)
    expect(tail.map((m) => m.data.seq)).toEqual(
      whole.slice((starts[28] ?? 0) - 1).map((e) => e.seq),
    )

    // A cursor wins over the tail: no second gap, and no entry twice.
    const last = tail.at(-1)?.id ?? ""
    const live = messages(
      await h.get(`/v1/threads/${thread}/events?tail=1`, {
        headers: { "last-event-id": last },
      }),
    )
    const back = await readUntil(live, (m) => m.name === "live")
    expect(back.some((m) => m.name === "gap")).toBe(false)
    expect(entries(back)).toEqual([])
    await h.post(`/v1/threads/${thread}/commands`, send(thread, "turn 31"))
    const more = entries(await readUntil(live, (m) => m.name === "result"))
    expect(more[0]?.data.seq).toBe((whole.at(-1)?.seq ?? 0) + 1)
    await live.return(undefined)

    // A cursor of an old log gets a reset, then the tail of the log with
    // its own gap.
    const reset = await readUntil(
      messages(
        await h.get(`/v1/threads/${thread}/events?tail=0`, {
          headers: { "last-event-id": "old-log:3" },
        }),
      ),
      (m) => m.name === "live",
    )
    expect(reset.slice(0, 3).map((m) => m.name)).toEqual([
      "clock",
      "reset",
      "gap",
    ])

    // The pages, 5 turns each, give the rest of the log back to seq 1.
    const shown = whole.slice(0, (starts[28] ?? 0) - 1)
    const paged: typeof whole = []
    let before: string | null = gap.before
    const counts: number[] = []
    while (before !== null) {
      const answer = await h.get(
        `/v1/threads/${thread}/history?before=${encodeURIComponent(before)}`,
      )
      expect(answer.status).toBe(200)
      const page = (await answer.json()) as {
        entries: typeof whole
        before: string | null
        turns: number
      }
      paged.unshift(...page.entries)
      counts.push(page.turns)
      before = page.before
    }
    expect(paged).toEqual(shown)
    expect(counts).toEqual([23, 18, 13, 8, 3, 0])
  })

  // The answers of the history path for a bad query (thread protocol 5.11
  // and 5.14). A cursor of an old log is the case of each reset.
  test("the history page answers 500 for a cursor of an old log", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    await waitFor(
      () => (h.core.log(thread) ?? []).some((e) => e.event.type === "result"),
      "the turn ended",
    )
    const path = `/v1/threads/${thread}/history`
    const code = async (query: string) => {
      const answer = await h.get(`${path}${query}`)
      return [answer.status, ((await answer.json()) as { code: string }).code]
    }
    expect(await code("?before=old-log:2")).toEqual([400, "cursor_invalid"])
    expect(await code("")).toEqual([400, "query_invalid"])
    const tail = await h.get(`/v1/threads/${thread}/events?tail=-1`)
    expect(tail.status).toBe(400)
    expect(await code("?before=old-log:2&turns=21")).toEqual([
      400,
      "query_invalid",
    ])
    const unknown = await h.get(
      `/v1/threads/${crypto.randomUUID()}/history?before=old-log:2`,
    )
    expect(unknown.status).toBe(404)
  })

  test("the list leaves out archived threads, and a reader with a cursor gets each change", async () => {
    const h = harness()
    const [kept, archived] = [crypto.randomUUID(), crypto.randomUUID()]
    await h.post(`/v1/threads/${kept}/commands`, create(kept, "a"))
    await h.post(`/v1/threads/${archived}/commands`, create(archived, "b"))
    const update = (thread: string, patch: object) =>
      h.post(`/v1/threads/${thread}/commands`, {
        id: crypto.randomUUID(),
        thread,
        type: "thread.update",
        ...patch,
      })
    const summaryOf = (thread: string) =>
      h.core.threads().find((one) => one.id === thread)
    await update(archived, { archived: true })
    await waitFor(
      () =>
        summaryOf(archived)?.archived === true &&
        summaryOf(kept)?.state === "idle",
      "the archive",
    )
    const page = async (query: string) => {
      const body = (await (await h.get(`/v1/threads${query}`)).json()) as {
        threads: unknown[]
      }
      return body.threads.map((one) => threadSummarySchema.parse(one).id)
    }
    expect(await page("")).toEqual([kept])
    expect(await page("?archived=exclude")).toEqual([kept])
    expect(await page("?archived=only")).toEqual([archived])
    for (const path of ["/v1/threads", "/v1/threads/events"]) {
      const refused = await h.get(`${path}?archived=all`)
      expect(refused.status).toBe(400)
      expect(await refused.json()).toMatchObject({ code: "query_invalid" })
    }
    // The tools of a thread read the core, archived threads too.
    expect(
      h.core
        .threads()
        .map((one) => one.id)
        .toSorted(),
    ).toEqual([kept, archived].toSorted())

    /** The thread frames of a stream up to `live`, and the stream. */
    const replay = async (query: string, init?: RequestInit) => {
      const stream = messages(await h.get(`/v1/threads/events${query}`, init))
      const read = await readUntil(stream, (m) => m.name === "live")
      return { stream, read }
    }
    const ids = (read: Message[]) =>
      read.flatMap((m) =>
        m.name === "thread"
          ? [(m.data as unknown as { summary: { id: string } }).summary.id]
          : [],
      )
    const only = await replay("?archived=only")
    expect(ids(only.read)).toEqual([archived])
    await only.stream.return(undefined)
    const { stream, read } = await replay("")
    expect(ids(read)).toEqual([kept])
    const cursor = read.findLast((m) => m.id !== null)?.id ?? ""

    // After a cursor, an archive and an unarchive each go out.
    const archivedOf = (m: Message) =>
      (m.data as unknown as { summary?: { id: string; archived: boolean } })
        .summary
    await update(kept, { archived: true })
    await readUntil(
      stream,
      (m) => archivedOf(m)?.id === kept && archivedOf(m)?.archived === true,
    )
    await update(archived, { archived: false })
    await readUntil(
      stream,
      (m) =>
        archivedOf(m)?.id === archived && archivedOf(m)?.archived === false,
    )
    await stream.return(undefined)

    // A reader away for an archive and a later change of the same thread
    // gets the last change, with the archived mark.
    await update(kept, { title: "later" })
    await waitFor(() => summaryOf(kept)?.title === "later", "the rename")
    const back = await replay("?archived=exclude", {
      headers: { "last-event-id": cursor },
    })
    const last = back.read
      .map(archivedOf)
      .findLast((summary) => summary?.id === kept)
    expect(last).toMatchObject({ archived: true, title: "later" })
    await back.stream.return(undefined)
  })
})

describe("the log search", () => {
  test("a query with a quote mark answers 200 and reads it as text, and one with a NUL answers 400", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    await h.post(
      `/v1/threads/${thread}/commands`,
      create(thread, 'Grep for "NEAR(x, y)" in the parser.'),
    )
    await waitFor(
      () => h.core.threads().find((one) => one.id === thread)?.state === "idle",
      "the first turn",
    )
    const search = async (q: string) =>
      h.get(`/v1/search?${new URLSearchParams({ q })}`)

    for (const q of ['"NEAR(x', '"NE']) {
      const found = await search(q)
      expect(found.status).toBe(200)
      expect(
        searchAnswerSchema
          .parse(await found.json())
          .hits.map((hit) => hit.thread),
      ).toEqual([thread])
    }
    // A NUL reached SQLite and answered 500. Blank ends do not count.
    for (const q of ["", "   ", "x".repeat(201), "ab\0"]) {
      const refused = await search(q)
      expect(refused.status).toBe(400)
      expect(await refused.json()).toMatchObject({ code: "query_invalid" })
    }
  })

  // The bug: an archived thread was not found by its own title, and a hit of
  // one named a thread that the reader did not hold.
  test("the answer carries each archived thread that a title or a message finds", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    await h.post(
      `/v1/threads/${thread}/commands`,
      create(thread, "Write the flag parser."),
    )
    await waitFor(
      () => h.core.threads().find((one) => one.id === thread)?.state === "idle",
      "the first turn",
    )
    await h.post(`/v1/threads/${thread}/commands`, {
      type: "thread.update",
      id: crypto.randomUUID(),
      thread,
      title: "Command line",
      archived: true,
    })
    const search = async (q: string) => {
      const found = await h.get(`/v1/search?${new URLSearchParams({ q })}`)
      const { hits, archived } = searchAnswerSchema.parse(await found.json())
      return [
        hits.map((hit) => hit.thread),
        archived?.map((summary) => summary.id),
      ]
    }
    expect(await search("command")).toEqual([[], [thread]])
    // One letter finds titles only.
    expect(await search("c")).toEqual([[], [thread]])
    expect(await search("parser")).toEqual([[thread], [thread]])
  })
})

describe("the settings path", () => {
  // Bug: keep-awake "off" in Settings left the Mac awake through the turn:
  // the route passed only auto-fix, and the core never gave the setting to
  // the keep-awake (runner spec 5.6).
  test("a PATCH of keep-awake off ends the hold of a running turn", async () => {
    const power = keepAwakeOnPower()
    const h = harness({ keepAwake: power.awake })
    h.hold = true
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    await h.drivers[0]?.held()
    expect(power.held()).toBe(true)

    const answer = await h.get("/v1/settings", {
      method: "PATCH",
      body: JSON.stringify({ keepAwake: "off" }),
      headers: { "content-type": "application/json" },
    })

    expect(await answer.json()).toMatchObject({ keepAwake: "off" })
    expect(power.held()).toBe(false)
  })
})

// The bug: a machine with an agent at work says that it runs nothing.
test("a turn that runs is missing in the numbers of the machine", async () => {
  const h = harness()
  h.hold = true
  const thread = crypto.randomUUID()
  await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
  await h.drivers[0]?.held()
  expect(await (await h.get("/v1/machine")).json()).toMatchObject({ runs: 1 })
})

// Thread protocol issue 09: the seen mark (spec 5.16).
describe("the seen mark", () => {
  type Summary = { id: string; seq: number; seenSeq?: number; state: string }

  const summaryOf = (m: Message) =>
    (m.data as { summary?: Summary }).summary ?? null

  function put(h: Harness, thread: string, body: unknown) {
    return h.get(`/v1/threads/${thread}/seen`, {
      method: "PUT",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    })
  }

  /** A thread whose first turn ended, and the list stream after it. */
  async function idleThread(h: Harness) {
    const stream = messages(await h.get("/v1/threads/events"))
    await readUntil(stream, (m) => m.name === "live")
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))
    const read = await readUntil(
      stream,
      (m) => m.name === "thread" && summaryOf(m)?.state === "idle",
    )
    const idle = read.flatMap((m) => summaryOf(m) ?? []).at(-1)
    if (idle === undefined) throw new Error("No idle summary.")
    return { stream, thread, idle }
  }

  // Bug: a smaller mark from a late write, or a mark past the log, moves the
  // mark back or past the end, and a read thread shows as new again.
  test("a seen mark goes back", async () => {
    const h = harness()
    const { stream, thread, idle } = await idleThread(h)
    expect(idle.seq).toBeGreaterThan(3)

    const raised = await put(h, thread, { seq: 3 })
    expect(raised.status).toBe(200)
    expect(await raised.json()).toEqual({ seq: 3 })
    const [frame] = await readUntil(stream, (m) => m.name === "thread")
    expect(frame === undefined ? null : summaryOf(frame)?.seenSeq).toBe(3)

    // A smaller mark keeps the larger one and sends no summary.
    const smaller = await put(h, thread, { seq: 1 })
    expect(await smaller.json()).toEqual({ seq: 3 })
    // A mark past the last entry is lowered to the last entry.
    const past = await put(h, thread, { seq: idle.seq + 50 })
    expect(await past.json()).toEqual({ seq: idle.seq })
    const next = await readUntil(stream, (m) => m.name === "thread")
    expect(next.map((m) => summaryOf(m)?.seenSeq)).toEqual([idle.seq])
    await stream.return(undefined)

    expect((await put(h, thread, { seq: -1 })).status).toBe(400)
    const junk = await h.get(`/v1/threads/${thread}/seen`, {
      method: "PUT",
      body: "{",
    })
    expect(await junk.json()).toMatchObject({ code: "body_invalid" })
    const unknown = await put(h, crypto.randomUUID(), { seq: 1 })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ code: "thread_unknown" })
  })

  // Bug: the owner's own message counts as an entry to read, so each thread
  // that the owner just wrote to shows as new.
  test("the owner's own message shows as new", async () => {
    const h = harness()
    const { stream, thread, idle } = await idleThread(h)
    // The create appends `thread.start`, then the message of the owner.
    expect(idle.seenSeq).toBe(2)

    // A message of the owner from a device raises the mark, and a message of
    // a watch does not.
    const fromDevice = {
      kind: "device" as const,
      device: crypto.randomUUID(),
      name: "Phone",
      client: "ios",
    }
    await h.core.command({ ...send(thread, "b"), from: fromDevice })
    const device = await readUntil(
      stream,
      (m) => m.name === "thread" && summaryOf(m)?.state === "idle",
    )
    const afterDevice = device.flatMap((m) => summaryOf(m) ?? [])
    const raisedTo = afterDevice[0]?.seenSeq ?? 0
    expect(raisedTo).toBe(idle.seq + 1)
    const log = h.core.log(thread) ?? []
    expect(log[raisedTo - 1]?.event.type).toBe("user.message")

    const fromWatch = {
      kind: "watch" as const,
      repository: "example/app",
      number: 7,
    }
    await h.core.command({ ...send(thread, "c"), from: fromWatch })
    const watch = await readUntil(
      stream,
      (m) => m.name === "thread" && summaryOf(m)?.state === "idle",
    )
    for (const m of watch) expect(summaryOf(m)?.seenSeq).toBe(raisedTo)
    await stream.return(undefined)
  })

  // Bug: the mark lives only in memory, so after a restart each thread that
  // the owner read shows as new again.
  test("a seen mark is lost at a restart of the runner", async () => {
    const h = harness()
    const { stream, thread, idle } = await idleThread(h)
    await stream.return(undefined)
    await put(h, thread, { seq: idle.seq })
    await h.server.stop()
    await h.core.stop()

    const again = startRunner({
      folder: h.folder,
      makeDriver: ({ sink }) =>
        makeFakeDriver({ sink, script: () => turn(false) }),
      keepAwake: { setTurns() {}, stop() {} },
    })
    cleanups.push(() => again.stop())
    await again.ready
    const summary = again.threads().find((one) => one.id === thread)
    expect(summary?.seenSeq).toBe(idle.seq)
  })
})

// Runner issue 09: the two attachment paths (runner spec 5.9 and section 9,
// item 7).
describe("the attachment paths", () => {
  const MIB = 1024 * 1024

  /** A PNG head with a size, padded to `size` bytes. */
  function png(size: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(size)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    bytes.set(new TextEncoder().encode("IHDR"), 12)
    const view = new DataView(bytes.buffer)
    view.setUint32(16, 40)
    view.setUint32(20, 30)
    return bytes
  }

  function upload(h: Harness, name: string, body: Uint8Array) {
    return h.get(`/v1/attachments?name=${encodeURIComponent(name)}`, {
      method: "POST",
      body,
    })
  }

  function storedFiles(h: Harness): string[] {
    const folder = join(h.folder, "attachments")
    return existsSync(folder) ? readdirSync(folder) : []
  }

  test("an upload of the same bytes twice stores two files", async () => {
    const h = harness()
    const bytes = png(100)
    const first = await upload(h, "a.png", bytes)
    const second = await upload(h, "b.png", bytes)
    expect([first.status, second.status]).toEqual([201, 201])
    const a = uploadAnswerSchema.parse(await first.json()).attachment
    const b = uploadAnswerSchema.parse(await second.json()).attachment
    expect(a).toEqual({
      id: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      name: "a.png",
      kind: "image",
      bytes: 100,
      mediaType: "image/png",
      width: 40,
      height: 30,
    })
    expect(b).toEqual({ ...a, name: "b.png" })
    expect(storedFiles(h)).toEqual([a.id])

    const read = await h.get(`/v1/attachments/${a.id}`)
    expect(read.status).toBe(200)
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(bytes)
    expect(read.headers.get("content-type")).toBe("image/png")
    expect(read.headers.get("x-content-type-options")).toBe("nosniff")
    expect(read.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    )
    // Only an id of 64 lowercase hex names a file.
    for (const id of [a.id.toUpperCase(), "..%2Fstore.db"]) {
      expect((await h.get(`/v1/attachments/${id}`)).status).toBe(404)
    }
  })

  // Runner issue 18: a disk that cut or grew a file.
  test("a stored file with the wrong size is not served, and a new upload repairs it", async () => {
    const h = harness()
    const bytes = png(100)
    const answer = await upload(h, "a.png", bytes)
    const { id } = uploadAnswerSchema.parse(await answer.json()).attachment
    const path = join(h.folder, "attachments", id)
    for (const damaged of [bytes.subarray(0, 50), png(150)]) {
      writeFileSync(path, damaged)
      const read = await h.get(`/v1/attachments/${id}`)
      expect(read.status).toBe(404)
      expect(await read.json()).toMatchObject({ code: "attachment_unknown" })

      expect((await upload(h, "b.png", bytes)).status).toBe(201)
      const repaired = await h.get(`/v1/attachments/${id}`)
      expect(repaired.status).toBe(200)
      expect(new Uint8Array(await repaired.arrayBuffer())).toEqual(bytes)
    }
  })

  test("an image over 10 MiB is stored", async () => {
    const h = harness()
    const bytes = png(11 * MIB)
    const answer = await upload(h, "big.png", bytes)
    expect(answer.status).toBe(413)
    expect(await answer.json()).toMatchObject({ code: "image_too_large" })
    expect(storedFiles(h)).toEqual([])
    const id = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
    expect(await h.core.attachments.open(id)).toBeNull()
  })

  // The runner answers from the header, so a large body never reaches the
  // disk. The test sends the header and no body.
  test("a file over 50 MiB is read before the refusal", async () => {
    const h = harness()
    const { promise, resolve } = Promise.withResolvers<string>()
    let text = ""
    const socket = await Bun.connect({
      unix: h.server.path,
      socket: {
        data(_socket, data) {
          text += data.toString()
          if (text.includes("\r\n\r\n{")) resolve(text)
        },
      },
    })
    cleanups.push(() => {
      socket.end()
    })
    socket.write(
      [
        "POST /v1/attachments?name=a.bin HTTP/1.1",
        "Host: runner",
        `Protocol-Version: ${PROTOCOL_VERSION}`,
        `Content-Length: ${50 * MIB + 1}`,
        "",
        "",
      ].join("\r\n"),
    )
    const answer = await promise
    expect(answer).toStartWith("HTTP/1.1 413")
    expect(answer).toContain('"code":"file_too_large"')
    expect(storedFiles(h)).toEqual([])
  })

  test("an SVG upload runs a script when the app opens it", async () => {
    const h = harness()
    const bytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    )
    const answer = await upload(h, 'a"b é.svg', bytes)
    expect(answer.status).toBe(201)
    const { attachment } = uploadAnswerSchema.parse(await answer.json())
    expect(attachment).toMatchObject({ kind: "file", name: 'a"b é.svg' })
    expect(attachment.mediaType).toBeUndefined()

    const read = await h.get(`/v1/attachments/${attachment.id}`)
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(bytes)
    expect(Object.fromEntries(read.headers)).toMatchObject({
      "content-type": "application/octet-stream",
      "content-disposition":
        "attachment; filename=\"a_b _.svg\"; filename*=UTF-8''a%22b%20%C3%A9.svg",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=31536000, immutable",
    })
  })

  test("a file name with a line break shows as two lines", async () => {
    const h = harness()
    for (const name of ["a\nb.txt", "a\u0000.txt", "../a.txt", ""]) {
      const answer = await upload(h, name, new Uint8Array([1]))
      expect(answer.status).toBe(400)
      expect(await answer.json()).toMatchObject({ code: "name_invalid" })
    }
    expect(storedFiles(h)).toEqual([])
    // The name names no file, so a device file such as `.gitignore` uploads.
    expect((await upload(h, ".gitignore", new Uint8Array([1]))).status).toBe(
      201,
    )
  })
})

// Thread screens issue 17: the terminals of a thread (runner spec 5.17).
describe("the terminals of a thread", () => {
  /** The SSE blocks of a terminal, and the frames in them. */
  function framesOf(reader: {
    read(): Promise<{ done: true } | { done: false; value: string }>
  }) {
    let rest = ""
    let screen = ""
    /** The next SSE block, with no blank line. */
    async function block(): Promise<string> {
      for (;;) {
        const cut = rest.indexOf("\n\n")
        if (cut !== -1) {
          const text = rest.slice(0, cut)
          rest = rest.slice(cut + 2)
          return text
        }
        const chunk = await reader.read()
        if (chunk.done) {
          throw new Error(`The stream ended. The screen:\n${screen}`)
        }
        rest += chunk.value
      }
    }
    /** Reads frames until the check holds. A frame can end mid-line. */
    async function until(
      check: (frame: TerminalFrame, screen: string) => boolean,
    ): Promise<void> {
      for (;;) {
        const data = /^data: (.*)$/m.exec(await block())?.[1]
        if (data === undefined) continue
        const frame = terminalFrameSchema.parse(JSON.parse(data))
        if (frame.type === "output") screen += frame.data
        if (check(frame, screen)) return
      }
    }
    return { block, until }
  }

  // Bug: the paths answer for a thread that does not exist, or the shell's
  // output never reaches the app. And: a sandboxed agent reaches a shell of
  // the owner through the tool server, which listens on TCP for each thread
  // with a token.
  test("a shell answers on the socket, and on no other server", async () => {
    const folder = tempFolder()
    const home = tempFolder()
    const core = startRunner({
      folder,
      makeDriver: ({ sink }) =>
        makeFakeDriver({ sink, script: () => turn(false) }),
      keepAwake: { setTurns() {}, stop() {} },
    })
    cleanups.push(() => core.stop())
    const terminals = openTerminals({
      core,
      shell: "/bin/sh",
      env: { PATH: process.env.PATH, HOME: home },
      endWaitMs: 500,
    })
    const server = startServer({ folder, core, name: "test mac", terminals })
    cleanups.push(() => server.stop())
    const call = (path: string, method = "GET", body?: unknown) =>
      fetch(`http://runner${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          "Protocol-Version": String(PROTOCOL_VERSION),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        unix: server.path,
      } as RequestInit)

    const thread = crypto.randomUUID()
    await call(`/v1/threads/${thread}/commands`, "POST", create(thread, "a"))
    await waitFor(
      () => core.threads().some((row) => row.id === thread),
      "the thread",
    )

    // The tool server on TCP, with a token of this very thread.
    const registry = makeTokenRegistry()
    const tools = startToolServer({
      registry,
      tools: { thread: [], pr: [], chat: [], automations: [], run: [] },
      log: () => {},
    })
    cleanups.push(() => tools.stop())
    const tcp = await fetch(`${tools.url}/v1/terminals/${thread}`, {
      method: "POST",
      headers: {
        host: new URL(tools.url).host,
        authorization: `Bearer ${registry.issue(thread)}`,
        "content-type": "application/json",
        "Protocol-Version": String(PROTOCOL_VERSION),
      },
      body: JSON.stringify({ cols: 80, rows: 24 }),
    })
    expect(tcp.status).toBe(404)
    expect(terminals.list(thread)).toEqual([])

    const unknown = await call(`/v1/terminals/${crypto.randomUUID()}`, "POST", {
      cols: 80,
      rows: 24,
    })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ code: "thread_unknown" })

    const created = await call(`/v1/terminals/${thread}`, "POST", {
      cols: 80,
      rows: 24,
    })
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: string }

    const read = await call(`/v1/terminals/${thread}/${id}`)
    expect(read.headers.get("content-type")).toBe("text/event-stream")
    if (read.body === null) throw new Error("No body.")
    const reader = read.body.pipeThrough(new TextDecoderStream()).getReader()
    cleanups.push(() => reader.cancel().catch(() => undefined))
    const frames = framesOf(reader)
    // A comment comes at once, before the quiet shell prints a byte, so
    // the bridge of the app does not give up.
    expect(await frames.block()).toBe(": open")
    // The prompt: a shell with a line editor drops input before it.
    await frames.until((_, screen) => /[$#] $/.test(screen))

    const input = await call(`/v1/terminals/${thread}/${id}`, "POST", {
      data: "printf 'h%s\\n' i\n",
    })
    expect(input.status).toBe(204)
    // The output of printf, after the echo of the typed line, which holds
    // no "hi".
    await frames.until((_, screen) => screen.includes("\r\nhi\r\n"))

    const ended = await call(`/v1/terminals/${thread}/${id}`, "DELETE")
    expect(ended.status).toBe(204)
    await frames.until((frame) => frame.type === "exit")
    expect(await (await call(`/v1/terminals/${thread}`)).json()).toEqual({
      terminals: [],
    })
  }, 20_000)
})

// The risk: the new thread page asks for a folder that no thread runs in. A
// folder with no trust mark must give nothing, and a trusted one gives what
// the first message there can name.
describe("the composer of a folder with no thread yet", () => {
  test("only a trusted folder gives its files, its slash commands and its branch", async () => {
    const h = harness()
    const place = mkdtempSync(join(markableTempdir(), "runner-server-place-"))
    cleanups.push(() => rmSync(place, { recursive: true, force: true }))
    writeFileSync(join(place, "notes.md"), "n")
    Bun.spawnSync(["git", "init", "--quiet", "--initial-branch=main"], {
      cwd: place,
    })
    const folder = encodeURIComponent(place)
    const files = async () =>
      (await h.get(`/v1/folder-files?folder=${folder}&q=no`)).json()
    const commands = async () =>
      (
        await h.get(`/v1/folder-commands?provider=claude&folder=${folder}`)
      ).json()
    const branch = async () =>
      (await h.get(`/v1/folder-branch?folder=${folder}`)).json()
    expect(await files()).toEqual({ files: [], truncated: false })
    expect(await branch()).toEqual({ branch: null })

    await h.core.repositories.add(place, true)
    expect(await branch()).toMatchObject({ branch: { current: "main" } })
    expect(await files()).toEqual({
      files: [{ path: "notes.md", kind: "file" }],
      truncated: false,
    })

    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, {
      ...create(thread, "a"),
      provider: "claude",
      place: { folder: place },
    })
    const list = [
      { name: "review", description: "Review.", source: "repository" as const },
    ]
    h.drivers[0]?.reportCommands(list)
    expect(await commands()).toEqual({ commands: list })

    const [row] = h.core.repositories.list()
    if (row === undefined) throw new Error("The list holds no folder.")
    h.core.repositories.trust(row.id, false)
    expect(await commands()).toEqual({ commands: [] })
  })
})

describe("the file list", () => {
  test("a thread lists the files of its folder that git does not ignore", async () => {
    const h = harness()
    // A trust mark refuses a folder in the temp folder (runner spec 5.11).
    const place = mkdtempSync(join(markableTempdir(), "runner-server-place-"))
    cleanups.push(() => rmSync(place, { recursive: true, force: true }))
    Bun.spawnSync(["git", "init", "--quiet"], { cwd: place })
    writeFileSync(join(place, ".gitignore"), "*.log\n")
    writeFileSync(join(place, "notes.md"), "n")
    writeFileSync(join(place, "debug.log"), "d")
    const thread = crypto.randomUUID()
    await h.core.repositories.add(place, true)
    const made = await h.post(`/v1/threads/${thread}/commands`, {
      ...create(thread, "a"),
      place: { folder: place },
    })
    expect(await made.json()).toMatchObject({ state: "accepted" })

    const answer = await h.get(`/v1/threads/${thread}/files?q=`)
    expect(answer.status).toBe(200)
    expect(fileAnswerSchema.parse(await answer.json())).toEqual({
      files: [
        { path: ".gitignore", kind: "file" },
        { path: "notes.md", kind: "file" },
      ],
      truncated: false,
    })
  })

  test("a thread with no place folder gets an empty list", async () => {
    const h = harness()
    const thread = crypto.randomUUID()
    await h.post(`/v1/threads/${thread}/commands`, create(thread, "a"))

    const answer = await h.get(`/v1/threads/${thread}/files?q=a`)
    expect(await answer.json()).toEqual({ files: [], truncated: false })
  })

  test("an unknown thread is a 404", async () => {
    const h = harness()
    const answer = await h.get(`/v1/threads/${crypto.randomUUID()}/files?q=a`)
    expect(answer.status).toBe(404)
    expect(await answer.json()).toMatchObject({ code: "thread_unknown" })
  })
})

describe("the diff of a changed file", () => {
  /** A thread in a repository with an edit, a new file and a clean file. */
  async function place(h: Harness) {
    // A trust mark refuses a folder in the temp folder (runner spec 5.11).
    const folder = mkdtempSync(join(markableTempdir(), "runner-server-place-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    const git = (...args: string[]) => {
      const run = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: folder },
      )
      if (run.exitCode !== 0) throw new Error(run.stderr.toString())
    }
    git("init", "--quiet")
    writeFileSync(join(folder, "edit.txt"), "one\ntwo\n")
    writeFileSync(join(folder, "same.txt"), "same\n")
    git("add", "-A")
    git("commit", "--quiet", "-m", "start")
    writeFileSync(join(folder, "edit.txt"), "one\n2\n")
    writeFileSync(join(folder, "new.txt"), "hello\n")
    await h.core.repositories.add(folder, true)
    const thread = crypto.randomUUID()
    const made = await h.post(`/v1/threads/${thread}/commands`, {
      ...create(thread, "a"),
      place: { folder },
    })
    expect(await made.json()).toMatchObject({ state: "accepted" })
    const diff = (path: string, view = "uncommitted") =>
      h.get(
        `/v1/threads/${thread}/diff?view=${view}&path=${encodeURIComponent(path)}`,
      )
    return { folder, diff }
  }

  test("a new file that git does not track yet shows no diff", async () => {
    const { diff } = await place(harness())
    const answer = await diff("new.txt")
    expect(answer.status).toBe(200)
    expect(fileDiffSchema.parse(await answer.json())).toMatchObject({
      path: "new.txt",
      state: "text",
      diff: "@@ -0,0 +1 @@\n+hello\n",
      cut: false,
    })
  })

  test("a review request reads a file outside the thread's folder", async () => {
    const { folder, diff } = await place(harness())
    const beside = `${folder}-beside.txt`
    writeFileSync(beside, "secret\n")
    cleanups.push(() => rmSync(beside, { force: true }))

    for (const path of [
      `../${basename(beside)}`,
      beside,
      join(folder, "edit.txt"),
      "same.txt",
    ]) {
      const answer = await diff(path)
      expect(answer.status).toBe(404)
      expect(await answer.json()).toMatchObject({ code: "file_unknown" })
    }
    const view = await diff("edit.txt", "all")
    expect(view.status).toBe(400)
    expect(await view.json()).toMatchObject({ code: "query_invalid" })
  })

  test("a failed diff read ends the runner", async () => {
    const h = harness()
    const { folder, diff } = await place(h)
    writeFileSync(join(folder, ".git/index"), "no index")

    const failed = await diff("edit.txt")
    expect(failed.status).toBe(503)
    expect(await failed.json()).toMatchObject({ code: "diff_failed" })

    rmSync(join(folder, ".git/index"))
    expect((await h.get("/v1/threads")).status).toBe(200)
  })
})

// Automations issue 12.
describe("a sentence into a draft of an automation", () => {
  const sentence = (text: string) => ({
    text,
    timeZone: "Europe/Paris",
    provider: "claude",
  })

  // The bug: the owner types the rule, and a model reads it. That costs a
  // call and some seconds, and the model can change the rule.
  test("a cron rule in the field costs a model call", async () => {
    const asked: string[] = []
    const h = harness({
      asks: {
        claude: async ({ prompt }) => {
          asked.push(prompt)
          return null
        },
      },
    })
    const read = async (text: string) =>
      (await h.post("/v1/automations/draft", sentence(text))).json()
    const rule = (cron: string) => ({
      kind: "time",
      rule: { type: "cron", cron, timeZone: "Europe/Paris" },
    })

    expect(await read("0 9 * * 1-5")).toMatchObject({
      state: "read",
      draft: { fields: { trigger: rule("0 9 * * 1-5") }, unread: [] },
    })
    expect(await read("`*/30 8-18 * * *`: run the tests")).toMatchObject({
      state: "read",
      draft: {
        fields: {
          kind: "run",
          prompt: "run the tests",
          trigger: rule("*/30 8-18 * * *"),
        },
      },
    })
    // A rule that is wrong gets the reason of the check, not another reading.
    expect(await read("0 25 * * *")).toMatchObject({
      state: "read",
      draft: { fields: {}, unread: [{ said: "0 25 * * *", field: "trigger" }] },
    })
    expect(asked).toEqual([])
    // A sentence does ask.
    await read("run the tests every morning")
    expect(asked).toHaveLength(1)
  })
})

// The bug: the link that `tiller-runner pair` prints on a machine with no
// screen pairs no phone, or the owner cannot remove the phone again.
test("the link of the pair command pairs a phone, and the owner removes it", async () => {
  const h = harness()
  const printed: string[] = []
  const pair = (...args: string[]) =>
    runPair(args, {
      socket: h.server.path,
      print: (line) => printed.push(line),
    })
  expect(await pair("--origin", "https://tiller.example.com/")).toBe(0)
  const code = /https:\/\/tiller\.example\.com\/pair#(\w{12})/.exec(
    printed.join("\n"),
  )?.[1]
  const made = h.core.access.redeem({
    code: code ?? "",
    name: "Safari on iPhone",
    client: "browser",
  })
  if (!made.ok) throw new Error(made.error)

  const list = await h.get("/v1/devices")
  expect(deviceListSchema.parse(await list.json()).devices).toMatchObject([
    { id: made.device, name: "Safari on iPhone", expired: false },
  ])
  const remove = () => h.get(`/v1/devices/${made.device}`, { method: "DELETE" })
  expect((await remove()).status).toBe(204)
  expect(h.core.access.check(made.credential)).toBeNull()
  expect((await remove()).status).toBe(404)

  // A link over plain http would send the code and the credential in clear.
  printed.length = 0
  expect(await pair("--origin", "http://tiller.example.com")).toBe(2)
  expect(printed.join("\n")).not.toContain("pair#")
})

// The bug: on a machine with no screen I cannot end the access of a phone that
// I lost, or a part of an id ends the access of another one.
test("the device command lists my phones and ends the access of the one that I name", async () => {
  const h = harness()
  const device = async (...args: string[]) => {
    const printed: string[] = []
    const print = (line: string) => printed.push(line)
    const code = await runDevice(args, { socket: h.server.path, print })
    return { code, text: printed.join("\n") }
  }
  const phone = (name: string) => {
    const { code } = h.core.access.makePairing()
    const made = h.core.access.redeem({ code, name, client: "browser" })
    if (!made.ok) throw new Error(made.error)
    return made
  }
  const lost = phone("Safari on iPhone")
  const kept = phone("Pixel")

  const { text } = await device("list")
  expect(text).toMatch(
    new RegExp(
      `${lost.device.slice(0, 8)}  Safari on iPhone  paired \\d+s ago`,
    ),
  )
  expect(text).toContain(kept.device.slice(0, 8))
  expect(text).not.toContain(lost.credential)

  expect((await device("remove", lost.device.slice(0, 3))).code).toBe(2)
  expect((await device("remove", crypto.randomUUID())).code).toBe(1)
  expect(h.core.access.check(lost.credential)).not.toBeNull()

  // Two ids can start with the same characters: the command removes neither.
  const twins = ["1", "2"].map((end) => {
    const id = `aaaaaaaa-0000-4000-8000-00000000000${end}` as const
    const next = spyOn(crypto, "randomUUID")
    // The first id is the one of the pairing.
    next.mockReturnValueOnce(`bbbbbbbb-0000-4000-8000-00000000000${end}`)
    next.mockReturnValueOnce(id)
    try {
      const made = phone("Twin")
      expect(made.device).toBe(id)
      return made
    } finally {
      next.mockRestore()
    }
  })
  expect((await device("remove", "aaaaaaaa")).code).toBe(1)
  for (const { credential } of twins) {
    expect(h.core.access.check(credential)).not.toBeNull()
  }

  expect((await device("remove", lost.device.slice(0, 8))).code).toBe(0)
  expect(h.core.access.check(lost.credential)).toBeNull()
  expect(h.core.access.check(kept.credential)).not.toBeNull()
})

// The bug: on a machine with no screen, no command turns the phone access on,
// or the command says that all is well while the address reaches nothing.
test("the phone command turns the access on, and says that my address is dead", async () => {
  const h = harness()
  const phone = async (...args: string[]) => {
    const printed: string[] = []
    const print = (line: string) => printed.push(line)
    const code = await runPhone(args, { socket: h.server.path, print })
    return { code, text: printed.join("\n") }
  }
  const free = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = String(free.port)
  void free.stop(true)

  expect((await phone("on")).code).toBe(1)
  expect((await phone("on", "--origin", "http://example.com")).code).toBe(2)
  const on = await phone(
    "on",
    "--origin",
    "https://localhost:1",
    "--port",
    port,
  )
  expect(on.code).toBe(0)
  expect(on.text).toContain("No server answers at https://localhost:1.")
  expect((await fetch(`http://127.0.0.1:${port}/v1/info`)).status).toBe(403)

  expect((await phone("off")).code).toBe(0)
  expect((await phone("status")).text).toBe("Phone access is off.")
  await expect(fetch(`http://127.0.0.1:${port}/v1/info`)).rejects.toThrow()
})

// The bug: Settings gives the push key to the runner of the Mac only, so a
// machine with no screen could send no alert to the phone app. The key must
// not show in the terminal, also when it is wrong.
test("the apple-key command gives the push key to a machine with no screen, and never prints it", async () => {
  const h = harness()
  const { key } = throwawayAppleKey()
  const appleKey = async (args: string[], input = "") => {
    const printed: string[] = []
    const code = await runAppleKey(args, {
      socket: h.server.path,
      print: (line) => printed.push(line),
      read: async () => input,
    })
    const text = printed.join("\n")
    for (const line of input.split("\n").filter(Boolean)) {
      expect(text).not.toContain(line)
    }
    return { code, text }
  }
  const ids = ["ABC1234567", "DEF1234567"]

  expect((await appleKey(["add", "short", "DEF1234567"], key)).code).toBe(2)
  expect((await appleKey(["add", ...ids], "some other file")).code).toBe(1)
  expect((await appleKey(["status"])).text).toContain("no push key")
  expect(await appleKey(["add", ...ids], key)).toEqual({
    code: 0,
    text: "The push key ABC1234567 is on this machine.",
  })
  expect((await appleKey(["test"])).code).toBe(1)
  expect((await appleKey(["remove"])).text).toContain("no push key")
})
