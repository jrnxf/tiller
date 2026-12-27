// The paths of the line client of `line.ts` when the hub refuses a
// `welcome` or `GET /v1/info` names no hub, and when a pairing, a leave or
// a wake comes during a read, a probe or a try. The bugs: a pairing in the
// read of `hub.json` opens a line with the credential of before, a runner
// that left a hub still asks it for its id, a stopped line keeps its wake
// timer, a wake during `GET /v1/info` doubles the next wait, and a read of
// before that finds no hub stops the wake timer of a new pairing. The second
// part runs the files of a command and of a copied thread with a real
// attachment store, and the log of a run of short lines.
//
// A fake socket, a fake hub pairing with the rules of `pairing.ts`, and a
// fake clock whose timers fire only when a test moves it.
import {
  type Entry,
  type GitHubTriggers,
  HUB_FEATURES,
  type Log,
  PROTOCOL_VERSION,
  REFUSAL,
  type ThreadState,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeAttachmentStore } from "../attachments/store"
import { makeTriggerList } from "../events/triggers"
import { openStore } from "../store/store"
import { FILE_RETRY, HUB_OWNER } from "./files"
import {
  openHubLine,
  type Connect,
  type LineCore,
  type LineSocketEvents,
} from "./line"

import type { TriggerList } from "../events/triggers"
import type { Timers } from "./liveness"
import type { HubPairing, PairedFile } from "./pairing"

type Pending = { at: number; run: () => void; every: number | null }

function fakeClock() {
  let mono = 0
  let wall = Date.UTC(2026, 0, 1)
  let id = 0
  const pending = new Map<number, Pending>()
  const add = (run: () => void, ms: number, every: number | null) => {
    id++
    pending.set(id, { at: mono + ms, run, every })
    return id
  }
  const timers: Timers = {
    now: () => wall,
    setTimeout: (run, ms) => add(run, ms, null),
    clearTimeout: (handle) => pending.delete(handle as number),
    setInterval: (run, ms) => add(run, ms, ms),
    clearInterval: (handle) => pending.delete(handle as number),
    // Full jitter with a random of almost 1: each wait is just under its cap.
    random: () => 1 - 1e-6,
  }
  return {
    timers,
    mono: () => mono,
    /** The timers that the line holds. */
    pending: () => pending.size,
    async advance(ms: number) {
      const end = mono + ms
      while (true) {
        let first: [number, Pending] | null = null
        for (const entry of pending) {
          if (
            entry[1].at <= end &&
            (first === null || entry[1].at < first[1].at)
          ) {
            first = entry
          }
        }
        if (first === null) break
        const [key, timer] = first
        wall += timer.at - mono
        mono = timer.at
        if (timer.every === null) pending.delete(key)
        else timer.at += timer.every
        timer.run()
        await settle()
      }
      wall += end - mono
      mono = end
      await settle()
    },
    /** The Mac sleeps: the wall clock moves, and no timer fires. */
    sleep(ms: number) {
      wall += ms
    },
  }
}

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done))
}

type FakeSocket = {
  on: LineSocketEvents
  at: number
  authorization: string
  closed: number | null
}

const PAIRED: PairedFile = {
  url: "https://hub.example.com",
  hub: { id: "hub-1", name: "Hub" },
  credentialId: "credential-1",
  credential: "agr_test",
  pairedAt: 0,
}

/**
 * A hub pairing with the rules of `pairing.ts`: a read gives the file as it
 * was when the read began, and a refusal of a credential that the file no
 * longer holds changes nothing.
 */
function fakePairing(
  input: { refuseFails?: boolean; info?: string | null } = {},
) {
  /** The hub id that `GET /v1/info` of the URL names. */
  let info = input.info === undefined ? PAIRED.hub.id : input.info
  let paired: PairedFile | null = PAIRED
  let refusedCode: string | null = null
  const refused: string[] = []
  const askedIds: string[] = []
  /** Each read waits for the next gate in the list, while one is left. */
  const gates: Promise<void>[] = []
  /** Each `GET /v1/info` waits for the next gate in this list, in the same way. */
  const infoGates: Promise<void>[] = []
  const pairing: HubPairing = {
    state: async () => {
      if (paired !== null) {
        return {
          state: "paired",
          url: paired.url,
          hub: paired.hub,
          line: false,
        }
      }
      return refusedCode === null
        ? { state: "none" }
        : { state: "refused", url: PAIRED.url, code: refusedCode }
    },
    pair: async () => {
      paired = { ...PAIRED, credential: "agr_new" }
      refusedCode = null
      return pairing.state()
    },
    leave: async () => {
      paired = null
      refusedCode = null
      return { state: "none" }
    },
    line: async () => {
      const file = paired
      await gates.shift()
      return file
    },
    refuse: async (code, credential) => {
      if (paired === null || paired.credential !== credential) {
        return pairing.state()
      }
      refused.push(code)
      // The write and the delete of `hub.json` both failed, and the pairing
      // kept no record of the refusal: the file still holds the credential.
      if (input.refuseFails === true) throw new Error("EPERM: hub.json")
      refusedCode = code
      paired = null
      return pairing.state()
    },
    hubIdAt: async (url) => {
      askedIds.push(url)
      await infoGates.shift()
      return info
    },
    hubId: async () =>
      paired !== null || refusedCode !== null ? PAIRED.hub.id : null,
  }
  const setInfo = (id: string | null) => {
    info = id
  }
  return { pairing, refused, askedIds, gates, infoGates, setInfo }
}

const core: LineCore = {
  id: "runner-1",
  command: () => Promise.reject(new Error("no command in this test")),
  refuseFirst: () => null,
  state: () => null,
  follow: () => null,
  threads: () => [],
  thread: () => null,
  markSeen: () => null,
  watch: () => () => {},
  logAfter: () => null,
}

function startLine(
  input: {
    probe?: () => Promise<number | null>
    gates?: Promise<void>[]
    infoGates?: Promise<void>[]
    refuseFails?: boolean
    info?: string | null
    triggers?: TriggerList
  } = {},
) {
  const clock = fakeClock()
  const logs: string[] = []
  const sent: unknown[] = []
  const sockets: FakeSocket[] = []
  const connect: Connect = (_url, authorization, on) => {
    const socket: FakeSocket = {
      on,
      at: clock.mono(),
      authorization,
      closed: null,
    }
    sockets.push(socket)
    return {
      send: (text) => sent.push(JSON.parse(text)),
      close: (code) => {
        socket.closed = code
      },
      terminate: () => {},
    }
  }
  const fake = fakePairing({
    refuseFails: input.refuseFails,
    info: input.info,
  })
  fake.gates.push(...(input.gates ?? []))
  fake.infoGates.push(...(input.infoGates ?? []))
  const line = openHubLine({
    core,
    pairing: fake.pairing,
    name: "Mac",
    folder: import.meta.dir,
    connect,
    probe: input.probe ?? (async () => null),
    timers: clock.timers,
    log: (message) => logs.push(message),
    ...(input.triggers === undefined ? {} : { triggers: input.triggers }),
  })
  line.start()
  return { line, clock, sockets, logs, sent, ...fake }
}

function last(sockets: FakeSocket[]): FakeSocket {
  const socket = sockets.at(-1)
  if (socket === undefined) throw new Error("The line opened no socket.")
  return socket
}

async function answer(socket: FakeSocket, frame: Record<string, unknown>) {
  socket.on.open()
  socket.on.message(JSON.stringify(frame))
  await settle()
}

test("a pairing during the read of hub.json opens a line with the credential of before", async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const { line, sockets } = startLine({
    gates: [first.promise, second.promise],
  })
  await settle()
  // The read of the start holds. The owner pairs again, and the line reads
  // the new file.
  await line.pair({ url: PAIRED.url, code: "123456" })
  // The read of before ends first, with the file of before.
  first.resolve()
  await settle()
  second.resolve()
  await settle()
  expect(sockets.map((socket) => socket.authorization)).toEqual([
    "Bearer agr_new",
  ])
  await line.stop()
})

test("a runner that left a hub asks it for its id after a late 401", async () => {
  const probe = Promise.withResolvers<number | null>()
  const { line, sockets, askedIds, refused } = startLine({
    probe: () => probe.promise,
  })
  await settle()
  // The ask of `GET /v1/info` before the first connect.
  const asked = askedIds.length
  // The upgrade fails, and its probe holds open.
  last(sockets).on.close(1006, false)
  await settle()
  await line.leave()
  probe.resolve(401)
  await settle()
  expect(askedIds).toHaveLength(asked)
  expect(refused).toEqual([])
  expect(await line.state()).toEqual({ state: "none" })
  await line.stop()
})

test("a line that a newer line replaced keeps its wake timer", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  await answer(last(sockets), {
    type: "welcome",
    version: PROTOCOL_VERSION,
    hub: "hub-1",
  })
  last(sockets).on.close(4409, true)
  await settle()
  expect(clock.pending()).toBe(0)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(sockets).toHaveLength(1)
  await line.stop()
})

test("a line that a welcome stopped connects again after a wake", async () => {
  const cases = [
    // A hub older than the hub id: the pairing and its credential stay.
    {
      frame: { type: "welcome", version: PROTOCOL_VERSION },
      refused: [],
      state: { state: "refused", url: PAIRED.url, code: "version_hub" },
    },
    // A version that this runner does not speak: the pairing stays.
    {
      frame: { type: "welcome", version: 0, hub: "hub-1" },
      refused: [],
      state: { state: "refused", url: PAIRED.url, code: "version_hub" },
    },
    // Another hub: the refusal drops the credential.
    {
      frame: { type: "welcome", version: PROTOCOL_VERSION, hub: "hub-2" },
      refused: ["hub_mismatch"],
      state: { state: "refused", url: PAIRED.url, code: "hub_mismatch" },
    },
    // A hub id of another type is another hub too, and the id comes before
    // the version (sign-in spec 5.8).
    {
      frame: { type: "welcome", version: 0, hub: 42 },
      refused: ["hub_mismatch"],
      state: { state: "refused", url: PAIRED.url, code: "hub_mismatch" },
    },
  ] as const
  for (const each of cases) {
    const { line, clock, sockets, refused, pairing } = startLine()
    await settle()
    await answer(last(sockets), each.frame)
    expect(last(sockets).closed).toBe(1000)
    expect(refused).toEqual([...each.refused])
    expect(await line.state()).toEqual(each.state)
    if (each.refused.length === 0) {
      expect(await pairing.line()).toEqual(PAIRED)
    }
    // The stop holds no timer, so a wake opens nothing.
    expect(clock.pending()).toBe(0)
    clock.sleep(10 * 60_000)
    await clock.advance(5_000)
    await clock.advance(120_000)
    expect(sockets).toHaveLength(1)
    await line.stop()
  }
})

test("a foreign server with a bad version keeps the credential", async () => {
  // Sign-in spec 5.8: the hub id before the version. The server got the
  // credential with the upgrade, so the refusal must drop it.
  const { line, sockets, refused, pairing } = startLine()
  await settle()
  await answer(last(sockets), { type: "welcome", version: 0, hub: "hub-2" })
  expect(last(sockets).closed).toBe(1000)
  expect(refused).toEqual(["hub_mismatch"])
  expect(await pairing.line()).toBeNull()
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "hub_mismatch",
  })
  await line.stop()
})

test("a foreign hub id whose refusal hub.json could not keep leaves the line paired", async () => {
  // A hub id of another type is another hub too, whatever the version.
  for (const frame of [
    { type: "welcome", version: PROTOCOL_VERSION, hub: "hub-2" },
    { type: "welcome", version: 0, hub: 42 },
  ]) {
    const { line, clock, sockets, pairing } = startLine({ refuseFails: true })
    await settle()
    await answer(last(sockets), frame)
    expect(last(sockets).closed).toBe(1000)
    // The file still holds the credential, but the line stops all the same.
    expect(await pairing.line()).toEqual(PAIRED)
    expect(await line.state()).toEqual({
      state: "refused",
      url: PAIRED.url,
      code: "hub_mismatch",
    })
    expect(clock.pending()).toBe(0)
    clock.sleep(10 * 60_000)
    await clock.advance(5_000)
    await clock.advance(120_000)
    expect(sockets).toHaveLength(1)
    // A new pairing clears the halt.
    await line.pair({ url: PAIRED.url, code: "123456" })
    await settle()
    expect(sockets.map((socket) => socket.authorization)).toEqual([
      "Bearer agr_test",
      "Bearer agr_new",
    ])
    await line.stop()
  }
})

test("a restart sends the credential that hub.json could not drop to the foreign server again", async () => {
  // A start of the runner: the file still holds the credential after a
  // refusal that it could not record, and the URL names another hub.
  const { line, clock, sockets, refused } = startLine({
    refuseFails: true,
    info: "hub-2",
  })
  await settle()
  expect(sockets).toHaveLength(0)
  expect(refused).toEqual(["hub_mismatch"])
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "hub_mismatch",
  })
  expect(clock.pending()).toBe(0)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  await clock.advance(120_000)
  expect(sockets).toHaveLength(0)
  await line.stop()
})

test("a URL that names no hub gets the credential with each try", async () => {
  // No answer, a redirect, or a server that is not a hub.
  const { line, clock, sockets, askedIds, refused, setInfo } = startLine({
    info: null,
  })
  await settle()
  expect(sockets).toHaveLength(0)
  expect(askedIds).toHaveLength(1)
  // The backoff of the line: 999ms, then 1999ms, with no connect.
  await clock.advance(999)
  expect(askedIds).toHaveLength(2)
  await clock.advance(1_999)
  expect(askedIds).toHaveLength(3)
  expect(sockets).toHaveLength(0)
  expect(refused).toEqual([])
  // The hub answers again: the line connects at the next try.
  setInfo(PAIRED.hub.id)
  await clock.advance(3_999)
  expect(sockets.map((socket) => socket.authorization)).toEqual([
    "Bearer agr_test",
  ])
  await line.stop()
})

test("a 401 from another hub whose refusal hub.json could not keep leaves the line paired", async () => {
  const { line, clock, sockets, askedIds, refused, setInfo } = startLine({
    refuseFails: true,
    probe: async () => 401,
  })
  await settle()
  // `GET /v1/info` named the hub, so the line connected.
  expect(sockets).toHaveLength(1)
  // DNS changed between that request and the upgrade: the other server
  // answers 401, and now names its own id.
  setInfo("hub-2")
  last(sockets).on.close(1006, false)
  await settle()
  expect(refused).toEqual(["hub_mismatch"])
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "hub_mismatch",
  })
  expect(clock.pending()).toBe(0)
  const asked = askedIds.length
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  await clock.advance(120_000)
  expect(sockets).toHaveLength(1)
  // No later try asks the URL again.
  expect(askedIds).toHaveLength(asked)
  await line.stop()
})

test("a wake during GET /v1/info asks it again and doubles the next wait", async () => {
  // The bug: no socket is open while the line asks the URL for its id, so a
  // wake in that wait ran a second try beside the first. Both read no id
  // and each moved the backoff, so the next try came after 1999ms, not 999ms.
  let answer = () => {}
  const held = new Promise<void>((done) => {
    answer = done
  })
  const { line, clock, sockets, askedIds } = startLine({
    info: null,
    infoGates: [held],
  })
  await settle()
  expect(askedIds).toHaveLength(1)
  // The Mac sleeps and wakes while the first request waits.
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  answer()
  await settle()
  expect(askedIds).toHaveLength(1)
  // One try: the backoff gives 999ms, so the next request comes then.
  await clock.advance(998)
  expect(askedIds).toHaveLength(1)
  await clock.advance(1)
  expect(askedIds).toHaveLength(2)
  expect(sockets).toHaveLength(0)
  await line.stop()
})

test("a read of before that finds no hub keeps the wake timer of a new pairing", async () => {
  // The bug: a pairing during a read starts a new try beside the read of
  // before. When that read ends with no hub, it stopped the wake timer of
  // the new line, so the line stayed shut after the Mac woke.
  const { line, clock, sockets, gates } = startLine()
  await settle()
  await line.leave()
  await line.stop()
  let release = () => {}
  gates.push(
    new Promise<void>((done) => {
      release = done
    }),
  )
  line.start()
  await settle()
  // The read of the start holds with no hub. The owner pairs, and the new
  // try connects.
  await line.pair({ url: PAIRED.url, code: "123456" })
  await settle()
  await answer(last(sockets), {
    type: "welcome",
    version: PROTOCOL_VERSION,
    hub: PAIRED.hub.id,
  })
  expect(sockets).toHaveLength(2)
  release()
  await settle()
  expect(clock.pending()).toBeGreaterThan(0)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(sockets).toHaveLength(3)
  await line.stop()
})

type FileRoute = (request: Request) => Response | Promise<Response>

/**
 * A line with a real attachment store, paired with a local hub whose file
 * route is `files`. Its core refuses a message whose file the Mac does not
 * hold, as the thread host does. `other` is the file route of a second hub,
 * `hub-2`, that the runner can pair with.
 */
function startFileLine(files: FileRoute, input: { other?: FileRoute } = {}) {
  const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: files })
  const other =
    input.other === undefined
      ? null
      : Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: input.other })
  const folder = mkdtempSync(join(tmpdir(), "runner-line-files-"))
  const rows = openStore({ folder })
  const attachments = makeAttachmentStore({ folder, rows: rows.attachments })
  const idAt = (url: string) =>
    other !== null && url === other.url.origin ? "hub-2" : PAIRED.hub.id
  let paired: PairedFile | null = { ...PAIRED, url: hub.url.origin }
  const pairing: HubPairing = {
    ...fakePairing().pairing,
    state: async () =>
      paired === null
        ? { state: "none" }
        : { state: "paired", url: paired.url, hub: paired.hub, line: false },
    pair: async (body) => {
      const url = new URL(body.url).origin
      paired = {
        ...PAIRED,
        url,
        hub: { id: idAt(url), name: "Hub" },
        credential: "agr_other",
      }
      return pairing.state()
    },
    leave: async () => {
      paired = null
      return { state: "none" }
    },
    line: async () => paired,
    hubIdAt: async (url) => idAt(url),
    hubId: async () => paired?.hub.id ?? null,
  }
  const sent: unknown[] = []
  const sockets: FakeSocket[] = []
  const clock = fakeClock()
  // The logs of the threads of the Mac, by thread id.
  const logs = new Map<string, Log>()
  const summaryOf = (thread: string, log: Log): ThreadSummary => ({
    id: thread,
    runner: core.id,
    state: "idle",
    needsYou: false,
    place: {},
    provider: "claude",
    model: "model",
    firstAt: null,
    lastAt: null,
    seq: log.entries.length,
    archived: false,
  })
  const withFiles: LineCore = {
    ...core,
    threads: () => [...logs].map(([thread, log]) => summaryOf(thread, log)),
    thread: (thread) => {
      const log = logs.get(thread)
      return log === undefined ? null : summaryOf(thread, log)
    },
    logAfter: (thread, after, limit) => {
      const log = logs.get(thread)
      return log === undefined
        ? null
        : { id: log.id, entries: log.entries.slice(after, after + limit) }
    },
    attachments,
    // A thread whose id starts with "00000000" is one that the Mac does not hold.
    refuseFirst: (command) =>
      command.thread.startsWith("00000000")
        ? {
            command: command.id,
            state: "refused",
            reason: { code: "thread_unknown", message: "none" },
          }
        : null,
    command: async (command) => {
      const named =
        command.type === "message.send" ? command.draft.attachments : []
      for (const file of named ?? []) {
        if ((await attachments.open(file.id)) === null) {
          return {
            command: command.id,
            state: "refused",
            reason: { code: REFUSAL.attachmentUnknown, message: "none" },
          }
        }
      }
      return { command: command.id, state: "accepted" }
    },
  }
  const line = openHubLine({
    core: withFiles,
    pairing,
    name: "Mac",
    folder,
    connect: (_url, authorization, on) => {
      sockets.push({ on, at: 0, authorization, closed: null })
      return {
        send: (text) => sent.push(JSON.parse(text)),
        close: () => {},
        terminate: () => {},
      }
    },
    probe: async () => null,
    timers: clock.timers,
    log: () => {},
  })
  line.start()
  const welcome = () =>
    answer(last(sockets), {
      type: "welcome",
      version: PROTOCOL_VERSION,
      hub: paired?.hub.id,
    })
  /** A thread of the Mac whose log holds `entries`. */
  const thread = (entries: Entry[]) => {
    const id = crypto.randomUUID()
    logs.set(id, { id: `log-${id}`, entries })
    return id
  }
  const hear = async (frame: Record<string, unknown>) => {
    last(sockets).on.message(JSON.stringify(frame))
    await settle()
  }
  /** The hub asks for the log of `id` after `seq`. */
  const want = (id: string, seq = 0) => hear({ type: "want", thread: id, seq })
  /**
   * The hub acks the last batch of `id` that the line sent, up to its last
   * entry, or up to `seq` of `log` when the test names them.
   */
  const ack = async (id: string, at: { seq?: number; log?: string } = {}) => {
    const batch = sent.findLast(
      (frame) =>
        (frame as { type?: unknown }).type === "entries" &&
        (frame as { thread?: unknown }).thread === id,
    ) as { log: string; entries: Entry[] } | undefined
    if (batch === undefined) throw new Error("The line sent no batch.")
    await hear({
      type: "ack",
      thread: id,
      log: at.log ?? batch.log,
      seq: at.seq ?? batch.entries.at(-1)?.seq ?? 0,
    })
  }
  /** Sends a `message.send` of `thread` down the line, with these files. */
  const command = (thread: string, files: { id: string; bytes: number }[]) => {
    const id = crypto.randomUUID()
    last(sockets).on.message(
      JSON.stringify({
        type: "command",
        command: {
          id,
          thread,
          type: "message.send",
          how: "auto",
          draft: {
            id: crypto.randomUUID(),
            text: "Look at this.",
            attachments: files.map((file) => ({
              ...file,
              name: "photo.png",
              kind: "image",
            })),
          },
        },
      }),
    )
    return id
  }
  /** The receipt frame of `id`, or null after 1s. */
  const receipt = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const found = sent.find(
        (frame) =>
          (frame as { type?: unknown }).type === "receipt" &&
          (frame as { receipt: { command: string } }).receipt.command === id,
      )
      if (found !== undefined) return found
      await Bun.sleep(5)
    }
    return null
  }
  const stop = async () => {
    await line.stop()
    rows.close()
    rmSync(folder, { recursive: true, force: true })
    await hub.stop(true)
    await other?.stop(true)
  }
  return {
    line,
    clock,
    sockets,
    attachments,
    other,
    welcome,
    thread,
    hear,
    want,
    ack,
    command,
    receipt,
    stop,
  }
}

// Bug: the hub keeps the file of a phone message, and the line passed the
// command to the core with no fetch, so the Mac refused each message with
// an image as `attachment_unknown` (hub copy spec 5.10).
test("a message from the phone with an image is refused by the Mac", async () => {
  const image = new TextEncoder().encode("the bytes of a photo")
  const id = new Bun.CryptoHasher("sha256").update(image).digest("hex")
  const asked: (string | null)[] = []
  const files = startFileLine((request) => {
    asked.push(request.headers.get("authorization"))
    return new URL(request.url).pathname === `/v1/runner/files/${id}`
      ? new Response(image)
      : new Response("", { status: 404 })
  })
  try {
    await settle()
    await files.welcome()
    const thread = crypto.randomUUID()
    const command = files.command(thread, [{ id, bytes: image.length }])

    expect(await files.receipt(command)).toEqual({
      type: "receipt",
      thread,
      receipt: { command, state: "accepted" },
    })
    expect(asked).toEqual([`Bearer ${PAIRED.credential}`])
  } finally {
    await files.stop()
  }
})

// Bug: a phone message with a large file to a thread that is gone on the
// Mac downloaded the whole file, and only then did the Mac refuse it.
test("a message to a thread that the Mac does not hold fetches no file", async () => {
  const asked: string[] = []
  const files = startFileLine((request) => {
    asked.push(new URL(request.url).pathname)
    return new Response("the bytes of a video")
  })
  try {
    await settle()
    await files.welcome()
    const thread = `00000000${crypto.randomUUID().slice(8)}`
    const command = files.command(thread, [{ id: "b".repeat(64), bytes: 20 }])

    expect(await files.receipt(command)).toEqual({
      type: "receipt",
      thread,
      receipt: {
        command,
        state: "refused",
        reason: { code: "thread_unknown", message: "none" },
      },
    })
    expect(asked).toEqual([])
  } finally {
    await files.stop()
  }
})

// Bug: a fetch of a file that the hub never answered held the commands of
// its thread for good, even after its line closed, so no later command of
// the thread ran on the next line.
test("a file that the hub never sends stops its thread after the line closes", async () => {
  const id = "a".repeat(64)
  const asked = Promise.withResolvers<void>()
  const files = startFileLine(() => {
    asked.resolve()
    return new Promise<Response>(() => {})
  })
  try {
    await settle()
    await files.welcome()
    const thread = crypto.randomUUID()
    files.command(thread, [{ id, bytes: 10 }])
    await asked.promise
    files.sockets.at(-1)?.on.close(1006, true)
    await files.clock.advance(60_000)
    await files.welcome()
    const next = files.command(thread, [])

    expect(await files.receipt(next)).toEqual({
      type: "receipt",
      thread,
      receipt: { command: next, state: "accepted" },
    })
  } finally {
    await files.stop()
  }
})

// Bug: a fetch of a file ran on for up to 1s after its line closed, since
// only a check each 1s saw the close. It held the next commands of the
// thread, which the hub sends again on the next line.
test("a file fetch stops at once when its line closes", async () => {
  const asked = Promise.withResolvers<void>()
  const aborted = Promise.withResolvers<void>()
  const files = startFileLine(
    (request) => {
      request.signal.addEventListener("abort", () => aborted.resolve())
      asked.resolve()
      return new Promise<Response>(() => {})
    },
    { other: () => new Response("", { status: 404 }) },
  )
  try {
    const other = files.other
    if (other === null) throw new Error("No second hub.")
    await settle()
    await files.welcome()
    const thread = crypto.randomUUID()
    files.command(thread, [{ id: "a".repeat(64), bytes: 10 }])
    await asked.promise
    // A pairing with another hub closes the line and opens a new one with
    // no wait of the backoff. The fake clock does not move: the check of
    // before ran each 1s of it.
    await files.line.pair({ url: other.url.origin, code: "123456" })
    await settle()
    await files.welcome()
    const next = files.command(thread, [])

    expect(
      await Promise.race([
        aborted.promise.then(() => "aborted"),
        Bun.sleep(2_000).then(() => "running"),
      ]),
    ).toBe("aborted")
    // The fetch of the old line ended as closed, so the next command of
    // the thread runs on the new line.
    expect(await files.receipt(next)).toEqual({
      type: "receipt",
      thread,
      receipt: { command: next, state: "accepted" },
    })
  } finally {
    await files.stop()
  }
})

/** An entry of a message of the owner with this image. */
function imageEntry(seq: number, file: { id: string; bytes: number }): Entry {
  return {
    seq,
    at: seq,
    event: {
      type: "user.message",
      text: "Look at this.",
      attachments: [{ ...file, name: "photo.png", kind: "image" }],
    },
  }
}

/** Waits up to 2s for `done`. */
async function until(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5)
}

const photo = () => new TextEncoder().encode("the bytes of a photo")

// Bug: no code sent the files of a copied thread to the hub, so the phone
// showed "On the Mac. Not copied yet." for each image of a Mac thread, even
// while the Mac was awake (hub copy spec 5.10).
test("an image of a copied thread reaches the hub after its batch is acked", async () => {
  const puts: { path: string; auth: string | null; body: string }[] = []
  const files = startFileLine(async (request) => {
    puts.push({
      path: new URL(request.url).pathname,
      auth: request.headers.get("authorization"),
      body: await request.text(),
    })
    return new Response("{}", { status: 201 })
  })
  try {
    const image = await files.attachments.put(photo(), "photo.png")
    const thread = files.thread([imageEntry(1, image)])
    await settle()
    await files.welcome()
    await files.want(thread)
    // The batch is out, and the copy does not hold it yet.
    await Bun.sleep(50)
    expect(puts).toEqual([])
    await files.ack(thread)
    await until(() => puts.length > 0)

    expect(puts).toEqual([
      {
        path: `/v1/runner/files/${image.id}`,
        auth: `Bearer ${PAIRED.credential}`,
        body: "the bytes of a photo",
      },
    ])
  } finally {
    await files.stop()
  }
})

// The owner removed the hub: its files must not go to it after the leave,
// and the hub holds none of them in the store of the Mac.
test("the files of a runner that leaves the hub stay on the Mac", async () => {
  let puts = 0
  const files = startFileLine(() => {
    puts += 1
    return new Response("", { status: 503 })
  })
  try {
    const image = await files.attachments.put(photo(), "photo.png")
    const thread = files.thread([imageEntry(1, image)])
    await settle()
    await files.welcome()
    await files.want(thread)
    await files.ack(thread)
    await until(() => puts > 0)
    await files.line.leave()
    // The next try of the file would come after the first wait.
    await Bun.sleep(FILE_RETRY.firstMs + 500)

    expect(puts).toBe(1)
    expect(files.attachments.held(HUB_OWNER)).toEqual([])
  } finally {
    await files.stop()
  }
})

// The owner paired with another hub while a put to the first hub hung: the
// file must go to the new hub, and nothing more to the first one.
test("a runner that pairs with another hub sends its files to that hub only", async () => {
  let first = 0
  const asked = Promise.withResolvers<void>()
  const second: { auth: string | null; body: string }[] = []
  const files = startFileLine(
    () => {
      first += 1
      asked.resolve()
      return new Promise<Response>(() => {})
    },
    {
      other: async (request) => {
        second.push({
          auth: request.headers.get("authorization"),
          body: await request.text(),
        })
        return new Response("{}", { status: 201 })
      },
    },
  )
  try {
    const other = files.other
    if (other === null) throw new Error("No second hub.")
    const image = await files.attachments.put(photo(), "photo.png")
    const thread = files.thread([imageEntry(1, image)])
    await settle()
    await files.welcome()
    await files.want(thread)
    await files.ack(thread)
    await asked.promise
    await files.line.pair({ url: other.url.origin, code: "123456" })
    await settle()
    await files.welcome()
    await files.want(thread)
    await files.ack(thread)
    await until(() => second.length > 0)

    expect(second).toEqual([
      { auth: "Bearer agr_other", body: "the bytes of a photo" },
    ])
    expect(first).toBe(1)
  } finally {
    await files.stop()
  }
})

// Bug: the sender heard only an `ack`, and a thread that the hub copied
// before it gets no `ack` for its old entries, so the phone showed each
// image of that thread as "On the Mac. Not copied yet." for good.
test("an image of a thread that the hub copied before the file sender reaches the hub", async () => {
  const puts: { path: string; body: string }[] = []
  const files = startFileLine(async (request) => {
    puts.push({
      path: new URL(request.url).pathname,
      body: await request.text(),
    })
    return new Response("{}", { status: 201 })
  })
  try {
    const image = await files.attachments.put(photo(), "photo.png")
    await settle()
    await files.welcome()
    // The copy holds the entry already: the hub sends no `want` for it, and
    // lists the file that it lacks.
    await files.hear({ type: "files", ids: [image.id] })
    await until(() => puts.length > 0)
    // Bug (review of issue 18): an ack can name the file too, so its put
    // can end before the frame comes. The file does not go a second time.
    await until(() => files.attachments.held(HUB_OWNER).length === 0)
    await files.hear({ type: "files", ids: [image.id] })

    expect(files.attachments.held(HUB_OWNER)).toEqual([])
    expect(puts).toEqual([
      { path: `/v1/runner/files/${image.id}`, body: "the bytes of a photo" },
    ])
  } finally {
    await files.stop()
  }
})

// A put must wait while no line got `welcome`, and go after the next one.
// Only the entries that an ack of their own log covers name files for the
// hub.
test("an image waits while the line is down and goes after the next welcome", async () => {
  const puts: {
    path: string
    status: number
    auth: string | null
    body: string
  }[] = []
  const files = startFileLine(async (request) => {
    const status = puts.length === 0 ? 503 : 201
    puts.push({
      path: new URL(request.url).pathname,
      status,
      auth: request.headers.get("authorization"),
      body: await request.text(),
    })
    return new Response("{}", { status })
  })
  try {
    const first = await files.attachments.put(photo(), "a.png")
    const second = await files.attachments.put(
      new TextEncoder().encode("the bytes of another photo"),
      "b.png",
    )
    const thread = files.thread([imageEntry(1, first), imageEntry(2, second)])
    await settle()
    await files.welcome()
    await files.want(thread)
    // The hub holds the first entry of the batch, not the second.
    await files.ack(thread, { seq: 1 })
    await until(() => puts.length > 0)
    files.sockets.at(-1)?.on.close(1006, true)
    // A new socket opens, and it gets no `welcome` yet.
    await files.clock.advance(60_000)
    expect(files.sockets.length).toBeGreaterThan(1)
    // The try after the first wait finds no line that got `welcome`.
    await Bun.sleep(FILE_RETRY.firstMs + 500)
    expect(puts).toHaveLength(1)
    expect(files.attachments.held(HUB_OWNER)).toEqual([first.id])

    // The `welcome` alone sends the file: no new ack.
    await files.welcome()
    await until(() => puts.length > 1)
    await until(() => files.attachments.held(HUB_OWNER).length === 0)
    expect(files.attachments.held(HUB_OWNER)).toEqual([])
    // The batch of the second entry, then an ack of another log.
    await files.want(thread, 1)
    await files.ack(thread, { log: "log-other", seq: 2 })
    await Bun.sleep(200)

    const path = `/v1/runner/files/${first.id}`
    const auth = `Bearer ${PAIRED.credential}`
    expect(puts).toEqual([
      { path, status: 503, auth, body: "the bytes of a photo" },
      { path, status: 201, auth, body: "the bytes of a photo" },
    ])
  } finally {
    await files.stop()
  }
})

// Bug: a hub that welcomes each line and closes it at once logged "open" at
// each try: about 1,440 an hour at the 5s cap with the jitter (mean wait
// 2.5s), and 720 here, where each wait is just under 5s.
test("a hub that closes each line at once after welcome logs once, and the line that stays open logs the count", async () => {
  const { line, clock, sockets, logs } = startLine()
  await settle()
  const welcome = { type: "welcome", version: PROTOCOL_VERSION, hub: "hub-1" }
  for (let i = 0; i < 20; i++) {
    await answer(last(sockets), welcome)
    last(sockets).on.close(1000, true)
    await settle()
    await clock.advance(5_000)
  }
  expect(sockets).toHaveLength(21)
  expect(logs).toEqual([
    "The line to the hub Hub is open.",
    "The hub Hub closed the line right after it opened. The runner tries again with the backoff, and logs again when a line stays open.",
  ])
  // A line that stays open 5s from its welcome ends the run.
  await answer(last(sockets), welcome)
  await clock.advance(5_000)
  expect(logs.slice(2)).toEqual([
    "The line to the hub Hub is open, after 20 lines that closed right after they opened.",
  ])
  // That line lives on and closes: the next welcome logs "open" at once,
  // and the next short line starts a new run.
  await clock.advance(10_000)
  last(sockets).on.close(1000, true)
  await settle()
  await clock.advance(5_000)
  await answer(last(sockets), welcome)
  last(sockets).on.close(1000, true)
  await settle()
  expect(logs.slice(3)).toEqual([
    "The line to the hub Hub is open.",
    "The hub Hub closed the line right after it opened. The runner tries again with the backoff, and logs again when a line stays open.",
  ])
  // The clock jumps 6s while the steady timer waits: the close ends the run.
  await clock.advance(5_000)
  await answer(last(sockets), welcome)
  clock.sleep(6_000)
  last(sockets).on.close(1000, true)
  await settle()
  expect(logs.slice(5)).toEqual([
    "The line to the hub Hub is open, after 1 line that closed right after it opened.",
  ])
  // The run ended at that close: the next welcome logs "open".
  await clock.advance(5_000)
  await answer(last(sockets), welcome)
  expect(logs.slice(6)).toEqual(["The line to the hub Hub is open."])
  // One short line, then a line that stays open 5s: the steady timer.
  last(sockets).on.close(1000, true)
  await settle()
  await clock.advance(5_000)
  await answer(last(sockets), welcome)
  await clock.advance(5_000)
  expect(logs.slice(7)).toEqual([
    "The hub Hub closed the line right after it opened. The runner tries again with the backoff, and logs again when a line stays open.",
    "The line to the hub Hub is open, after 1 line that closed right after it opened.",
  ])
  await line.stop()
})

const HELLO = {
  type: "welcome",
  version: PROTOCOL_VERSION,
  hub: PAIRED.hub.id,
}

/**
 * A line of a core with the threads of `commands`, each with a list of one
 * slash command. `change` calls the core watch for a thread.
 */
async function startStates(commands: Map<string, string>) {
  const clock = fakeClock()
  const sent: { type: string; thread?: string; state?: unknown }[] = []
  const sockets: FakeSocket[] = []
  const watchers: ((thread: string) => void)[] = []
  const names = new Map<string, string>()
  const summaryOf = (thread: string): ThreadSummary => ({
    id: thread,
    runner: core.id,
    state: "idle",
    needsYou: false,
    place: {},
    provider: "claude",
    model: "model",
    firstAt: null,
    lastAt: null,
    seq: 0,
    archived: false,
  })
  const line = openHubLine({
    core: {
      ...core,
      threads: () => [...commands.keys()].map(summaryOf),
      thread: (thread) => (commands.has(thread) ? summaryOf(thread) : null),
      logAfter: (thread) => ({ id: `log-${thread}`, entries: [] }),
      state: (thread) =>
        ({
          state: names.get(thread) ?? "idle",
          commands: [{ name: commands.get(thread) }],
        }) as unknown as ThreadState,
      watch: (listener) => {
        watchers.push(listener)
        return () => {}
      },
    },
    pairing: fakePairing().pairing,
    name: "Mac",
    folder: import.meta.dir,
    connect: (_url, authorization, on) => {
      sockets.push({ on, at: 0, authorization, closed: null })
      return {
        send: (text) => sent.push(JSON.parse(text)),
        close: () => {},
        terminate: () => {},
      }
    },
    probe: async () => null,
    timers: clock.timers,
    log: () => {},
  })
  line.start()
  await settle()
  return {
    line,
    clock,
    sockets,
    states: (thread: string) =>
      sent
        .filter((frame) => frame.type === "state" && frame.thread === thread)
        .map((frame) => frame.state),
    async want(thread: string) {
      last(sockets).on.message(JSON.stringify({ type: "want", thread, seq: 0 }))
      await settle()
    },
    async change(thread: string, state?: string) {
      if (state !== undefined) names.set(thread, state)
      for (const listener of watchers) listener(thread)
      await settle()
    },
  }
}

// Bug risk: the line reads the state of only the threads that the core
// names, so a state that changes with no call of the watch (a thread of the
// same folder got a new list of slash commands) must still reach the hub,
// or the phone shows the old list until the thread itself changes.
test("a state that changes with no call of the core watch reaches the hub after the next change of another thread", async () => {
  const busy = crypto.randomUUID()
  const quiet = crypto.randomUUID()
  const commands = new Map([
    [busy, "one"],
    [quiet, "one"],
  ])
  const h = await startStates(commands)
  await answer(last(h.sockets), HELLO)
  for (const thread of [busy, quiet]) await h.want(thread)

  // Both threads get a new list, and the core names only the busy one.
  commands.set(busy, "two")
  commands.set(quiet, "two")
  await h.change(busy)
  await h.clock.advance(1_000)

  const two = { state: "idle", commands: [{ name: "two" }] }
  expect(h.states(busy).at(-1)).toEqual(two)
  expect(h.states(quiet).at(-1)).toEqual(two)
  await h.line.stop()
})

// Bugs: the runner sends up to 64 KiB of slash commands to the hub with each
// state. A hub from before the rule stores a state with no list, and a hub
// that dropped its copy, or that is on a new line, never gets the list: the
// slash menu of the phone is then empty.
test("the hub gets the slash commands on a change only, and an older hub in each state", async () => {
  const thread = crypto.randomUUID()
  const commands = new Map([[thread, "one"]])
  const h = await startStates(commands)
  const newHub = { ...HELLO, features: Object.values(HUB_FEATURES) }
  const full = (state: string, name = "one") => ({
    state,
    commands: [{ name }],
  })
  const kept = (state: string) => ({ state, commandsKept: true })

  await answer(last(h.sockets), newHub)
  await h.want(thread)
  await h.change(thread, "running")
  commands.set(thread, "two")
  await h.change(thread)
  await h.change(thread, "idle")
  // The hub dropped its copy.
  await h.want(thread)
  expect(h.states(thread)).toEqual([
    full("idle"),
    kept("running"),
    full("running", "two"),
    kept("idle"),
    full("idle", "two"),
  ])

  // A new line, to the same hub and then to an older one.
  for (const [hub, second] of [
    [newHub, kept("idle")],
    [HELLO, full("idle", "two")],
  ] as const) {
    const before = h.states(thread).length
    last(h.sockets).on.close(1000, true)
    await settle()
    await h.clock.advance(5_000)
    await answer(last(h.sockets), hub)
    await h.want(thread)
    await h.change(thread, "running")
    await h.change(thread, "idle")
    expect(h.states(thread).slice(before)).toEqual([
      full("idle", "two"),
      { ...second, state: "running" },
      second,
    ])
  }
  await h.line.stop()
})

// Bug: a runner with no loop of the reads says that it can read events, so
// the owner waits for a run that no event starts.
test("a runner that cannot read events says that it can", async () => {
  for (const triggers of [undefined, makeTriggerList()]) {
    const { line, sockets, sent } = startLine({ triggers })
    await settle()
    await answer(last(sockets), HELLO)
    const hello = sent[0] as { features: string[] }
    expect(hello.features).toContain("turn.setup")
    expect(hello.features.includes("triggers.github")).toBe(
      triggers !== undefined,
    )
    await line.stop()
  }
})

// Bug: one entry that this runner cannot read, from a newer hub, stops the
// reads of each other repository. Or a runner that left its hub reads on.
test("one bad entry of the list stops the reads of each repository", async () => {
  const triggers = makeTriggerList()
  const { line, sockets } = startLine({ triggers })
  await settle()
  await answer(last(sockets), HELLO)
  const hear = async (github: unknown) => {
    last(sockets).on.message(JSON.stringify({ type: "triggers", github }))
    await settle()
  }
  const good: GitHubTriggers = {
    repository: "octo/shop",
    events: ["issue.opened"],
  }
  const checks = { defaultBranch: true, pullRequests: false }
  await hear([
    { ...good, events: ["issue.opened", "release.published"] },
    { repository: "--flag", events: ["issue.opened"] },
    {
      repository: "octo/docs",
      events: ["check.failed"],
      checks: { ...checks, branches: ['main") { id }'] },
    },
  ])
  expect(triggers.current()).toEqual([good])
  await hear("no list")
  expect(triggers.current()).toEqual([good])
  expect(last(sockets).closed).toBeNull()
  await line.leave()
  expect(triggers.current()).toEqual([])
  await line.stop()
})
