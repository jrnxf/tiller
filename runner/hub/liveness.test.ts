import { PROTOCOL_VERSION, type RunnerHub } from "@jrnxf/tiller/chat/protocol"
// The numbers of hub copy spec 5.3, each with a fake clock: the line client
// of `line.ts` with a fake socket, a fake hub pairing and a core with no
// thread. A fake sleep moves the wall clock and fires no timer, as macOS
// does while the Mac sleeps.
import { expect, spyOn, test } from "bun:test"
import * as fs from "node:fs/promises"

import {
  fetchProbe,
  type HubLineOptions,
  openHubLine,
  type Connect,
  type LineCore,
  type LineSocketEvents,
} from "./line"

import type { Timers } from "./liveness"
import type { HubPairing, PairedFile } from "./pairing"

type Pending = { at: number; run: () => void; every: number | null }

/** A clock whose timers fire only when a test moves it. */
function fakeClock() {
  let mono = 0
  let wall = Date.UTC(2026, 0, 1)
  let id = 0
  const pending = new Map<number, Pending>()
  const clock = { random: 1 - 1e-6 }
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
    random: () => clock.random,
  }
  return {
    timers,
    clock,
    /** The time of the timers, in ms from the start of the test. */
    mono: () => mono,
    /** Moves both clocks, and fires each timer that falls due, in order. */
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

/** Lets each promise of the line run. */
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done))
}

type FakeSocket = {
  on: LineSocketEvents
  at: number
  sent: { type: string }[]
  closed: number | null
  terminated: boolean
}

const PAIRED: PairedFile = {
  url: "https://hub.example.com",
  hub: { id: "hub-1", name: "Hub" },
  credentialId: "credential-1",
  credential: "agr_test",
  pairedAt: 0,
}

function fakePairing() {
  const refused: string[] = []
  let paired: PairedFile | null = PAIRED
  const answer = (): RunnerHub =>
    paired === null
      ? { state: "refused", url: PAIRED.url, code: refused.at(-1) ?? "" }
      : { state: "paired", url: PAIRED.url, hub: PAIRED.hub, line: false }
  const pairing: HubPairing = {
    state: async () => answer(),
    // A new pairing writes a new credential.
    pair: async () => {
      paired = { ...PAIRED, credential: "agr_new" }
      return answer()
    },
    leave: async () => ({ state: "none" }),
    line: async () => paired,
    // As `pairing.ts` does: a refusal of a credential of before is skipped.
    refuse: async (code, credential) => {
      if (paired !== null && paired.credential !== credential) return answer()
      refused.push(code)
      paired = null
      return answer()
    },
    // `GET /v1/info` names the hub of the pairing: a 401 gives
    // `signin_required`.
    hubIdAt: async () => PAIRED.hub.id,
    hubId: async () => (paired === null ? null : PAIRED.hub.id),
  }
  return { pairing, refused }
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
    probe?: number | null | (() => Promise<number | null>)
    core?: Partial<LineCore>
    limits?: HubLineOptions["limits"]
  } = {},
) {
  const clock = fakeClock()
  const logs: string[] = []
  const sockets: FakeSocket[] = []
  const connect: Connect = (_url, _authorization, on) => {
    const socket: FakeSocket = {
      on,
      at: clock.mono(),
      sent: [],
      closed: null,
      terminated: false,
    }
    sockets.push(socket)
    return {
      send: (text) => socket.sent.push(JSON.parse(text) as { type: string }),
      close: (code) => {
        socket.closed = code
      },
      terminate: () => {
        socket.terminated = true
      },
    }
  }
  const { pairing, refused } = fakePairing()
  const line = openHubLine({
    core: { ...core, ...input.core },
    pairing,
    name: "Mac",
    folder: import.meta.dir,
    connect,
    probe: async () =>
      typeof input.probe === "function" ? input.probe() : (input.probe ?? null),
    timers: clock.timers,
    log: (message) => logs.push(message),
    ...(input.limits === undefined ? {} : { limits: input.limits }),
  })
  line.start()
  return { line, clock, sockets, refused, logs }
}

function last(sockets: FakeSocket[]): FakeSocket {
  const socket = sockets.at(-1)
  if (socket === undefined) throw new Error("The line opened no socket.")
  return socket
}

async function welcome(socket: FakeSocket) {
  socket.on.open()
  socket.on.message(
    JSON.stringify({
      type: "welcome",
      version: PROTOCOL_VERSION,
      hub: "hub-1",
    }),
  )
  await settle()
}

/** The upgrade of the newest socket fails, and the line waits its backoff. */
async function refuseUpgrade(sockets: FakeSocket[]) {
  last(sockets).on.close(1006, false)
  await settle()
}

/** Moves the clock until the line opens a new socket. Gives the wait. */
async function waitForConnect(
  clock: ReturnType<typeof fakeClock>,
  sockets: FakeSocket[],
): Promise<number> {
  const before = sockets.length
  const from = clock.mono()
  for (let ms = 0; ms <= 120_000 && sockets.length === before; ms += 500) {
    await clock.advance(500)
  }
  if (sockets.length === before)
    throw new Error("The line did not connect again.")
  return last(sockets).at - from
}

test("the runner sends no ping for 20s", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  const socket = last(sockets)
  await welcome(socket)
  await clock.advance(19_999)
  expect(socket.sent.some((frame) => frame.type === "ping")).toBe(false)
  await clock.advance(1)
  expect(socket.sent.filter((frame) => frame.type === "ping")).toHaveLength(1)
  await line.stop()
})

test("a line with no frame for 45s stays open", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  const socket = last(sockets)
  await welcome(socket)
  // A frame of the hub at 20s: the limit counts from the last frame.
  await clock.advance(20_000)
  socket.on.message(JSON.stringify({ type: "pong" }))
  await clock.advance(44_999)
  expect(socket.terminated).toBe(false)
  await clock.advance(1)
  expect(socket.terminated).toBe(true)
  await waitForConnect(clock, sockets)
  expect(sockets).toHaveLength(2)
  await line.stop()
})

// Bug: a server that is not the hub sends frames and never a `welcome`, and
// the line stays open until the 45s limit.
test("a frame before welcome other than ping or pong closes the line with 4400", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  // A server that sends only a ping and a pong: they do not count, so the
  // line drops at the 45s limit from the connect.
  const silent = last(sockets)
  silent.on.open()
  await clock.advance(10_000)
  silent.on.message(JSON.stringify({ type: "ping" }))
  await clock.advance(10_000)
  silent.on.message(JSON.stringify({ type: "pong" }))
  await clock.advance(24_999)
  expect(silent.terminated).toBe(false)
  await clock.advance(1)
  expect(silent.terminated).toBe(true)
  expect(await waitForConnect(clock, sockets)).toBe(999)
  // A ping and a pong before `welcome` leave the line open.
  const socket = last(sockets)
  socket.on.open()
  socket.on.message(JSON.stringify({ type: "ping" }))
  socket.on.message(JSON.stringify({ type: "pong" }))
  await settle()
  expect(socket.closed).toBeNull()
  expect(socket.terminated).toBe(false)
  // Another frame closes it with 4400, and the backoff goes on: the next
  // wait is the second step.
  socket.on.message(
    JSON.stringify({ type: "seen", thread: "thread-1", seq: 1 }),
  )
  await settle()
  expect(socket.closed).toBe(4400)
  expect(await waitForConnect(clock, sockets)).toBe(1_999)
  await line.stop()
})

test("a wake waits for the backoff", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  // Six refused upgrades: the next wait of the backoff is about 5s.
  for (let i = 0; i < 6; i++) {
    await refuseUpgrade(sockets)
    await waitForConnect(clock, sockets)
  }
  await refuseUpgrade(sockets)
  const before = sockets.length
  const refused = clock.mono()
  clock.sleep(10 * 60_000)
  // The next tick of the 5s timer finds the sleep.
  await clock.advance(5_000)
  expect(sockets).toHaveLength(before + 1)
  // The wake connected, not the backoff: its wait of about 5s ends later.
  expect(last(sockets).at).toBeLessThan(refused + 4_999)

  // A wake with a line that died in the sleep: no close event came.
  await welcome(last(sockets))
  const dead = last(sockets)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(dead.terminated).toBe(true)
  expect(sockets).toHaveLength(before + 2)
  await line.stop()
})

test("a sleep of 14s is no wake, and a sleep of 16s is one", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  const socket = last(sockets)
  await welcome(socket)
  // The tick comes 5s plus the sleep after the last one.
  clock.sleep(14_000)
  await clock.advance(5_000)
  expect(socket.terminated).toBe(false)
  expect(sockets).toHaveLength(1)
  clock.sleep(16_000)
  await clock.advance(5_000)
  expect(socket.terminated).toBe(true)
  expect(sockets).toHaveLength(2)
  await line.stop()
})

test("the backoff grows to 5s", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  const waits: number[] = []
  for (let i = 0; i < 10; i++) {
    await refuseUpgrade(sockets)
    waits.push(await waitForConnect(clock, sockets))
  }
  // Full jitter with a random of almost 1: each wait is just under its cap.
  expect(waits.slice(0, 4)).toEqual([999, 1_999, 3_999, 4_999])
  expect(Math.max(...waits)).toBe(4_999)
  expect(waits.slice(-3)).toEqual([4_999, 4_999, 4_999])
  await line.stop()
})

// Full jitter, not equal jitter: a wait can be 0, so many runners spread
// over the whole step after a restart.
test("each wait is random from 0 up to the cap of its step", async () => {
  const { line, clock, sockets } = startLine()
  clock.clock.random = 0.5
  await settle()
  const waits: number[] = []
  for (let i = 0; i < 5; i++) {
    await refuseUpgrade(sockets)
    waits.push(await waitForConnect(clock, sockets))
  }
  expect(waits).toEqual([500, 1_000, 2_000, 2_500, 2_500])
  await line.stop()
})

/** The line got its `welcome`, stays open for `ms`, then closes with `code`. */
async function openFor(
  clock: ReturnType<typeof fakeClock>,
  sockets: FakeSocket[],
  ms: number,
  code: number,
) {
  const socket = last(sockets)
  await welcome(socket)
  await clock.advance(ms)
  socket.on.close(code, true)
  await settle()
}

// Bug: a line that drops after less than 60s keeps the backoff, so the try
// after a hub restart can wait up to 60s (issue 16).
test("the backoff resets at welcome", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  for (let i = 0; i < 8; i++) {
    await refuseUpgrade(sockets)
    await waitForConnect(clock, sockets)
  }
  // A restart of the hub, 5s after the `welcome`: the first wait again.
  await openFor(clock, sockets, 5_000, 1001)
  expect(await waitForConnect(clock, sockets)).toBe(999)
  await line.stop()
})

// Bug: a new pairing kept the failure count of the pairing before, so its
// first retry could wait 5s.
test("a new pairing starts the backoff and the 403 log again", async () => {
  const { line, clock, sockets, logs } = startLine({ probe: 403 })
  const refusals = () =>
    logs.filter((message) => message.includes("(403)")).length
  await settle()
  for (let i = 0; i < 8; i++) {
    await refuseUpgrade(sockets)
    await waitForConnect(clock, sockets)
  }
  expect(refusals()).toBe(1)
  // The owner pairs again: the new line connects at once.
  const before = sockets.length
  await line.pair({ url: PAIRED.url, code: "123456" })
  await settle()
  expect(sockets.length).toBe(before + 1)
  await refuseUpgrade(sockets)
  expect(refusals()).toBe(2)
  expect(await waitForConnect(clock, sockets)).toBe(999)
  await line.stop()
})

test("a close with 4400 after welcome keeps the backoff", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  for (let i = 0; i < 8; i++) {
    await refuseUpgrade(sockets)
    await waitForConnect(clock, sockets)
  }
  // A line open for 30s: a close with 1001 would reset the backoff.
  await openFor(clock, sockets, 30_000, 4400)
  expect(await waitForConnect(clock, sockets)).toBe(4_999)
  await openFor(clock, sockets, 30_000, 1013)
  expect(await waitForConnect(clock, sockets)).toBe(4_999)
  await line.stop()
})

// Bug: a reset at each `welcome` lets a hub that welcomes each line and
// closes it at once get a try each 0.5s, whatever the close code.
test("a hub that closes each line at once after welcome gets the growing wait", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  await refuseUpgrade(sockets)
  const waits = [await waitForConnect(clock, sockets)]
  // Each line lives just under the 5s of the reset.
  const lines: [ms: number, code: number][] = [
    [0, 1001],
    [0, 1000],
    [4_999, 1001],
    [4_999, 1000],
  ]
  for (const [ms, code] of lines) {
    await openFor(clock, sockets, ms, code)
    waits.push(await waitForConnect(clock, sockets))
  }
  expect(waits).toEqual([999, 1_999, 3_999, 4_999, 4_999])
  await line.stop()
})

test("a runner that gets 4426 tries again", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  await welcome(last(sockets))
  last(sockets).on.close(4426, true)
  await settle()
  await clock.advance(10 * 60_000)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(sockets).toHaveLength(1)
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "version_runner",
  })
  await line.stop()
})

test("a 403 on the upgrade keeps the runner knocking and logs once, and a 401 stops it", async () => {
  const forbidden = startLine({ probe: 403 })
  const refusals = () =>
    forbidden.logs.filter((message) => message.includes("(403)")).length
  await settle()
  // A hub that keeps answering 403 logs once, not at each try.
  for (let i = 0; i < 3; i++) {
    await refuseUpgrade(forbidden.sockets)
    await waitForConnect(forbidden.clock, forbidden.sockets)
  }
  expect(forbidden.refused).toEqual([])
  expect(refusals()).toBe(1)
  // After a `welcome`, the next run of 403 answers logs again.
  await welcome(last(forbidden.sockets))
  last(forbidden.sockets).on.close(1001, true)
  await settle()
  await waitForConnect(forbidden.clock, forbidden.sockets)
  await refuseUpgrade(forbidden.sockets)
  expect(refusals()).toBe(2)
  await forbidden.line.stop()

  const removed = startLine({ probe: 401 })
  await settle()
  await refuseUpgrade(removed.sockets)
  await removed.clock.advance(10 * 60_000)
  expect(removed.sockets).toHaveLength(1)
  expect(removed.refused).toEqual(["signin_required"])
  await removed.line.stop()
})

test("a slow command on one thread does not hold back a cancel on another", async () => {
  const slow = "00000000-0000-4000-8000-00000000000a"
  const other = "00000000-0000-4000-8000-00000000000b"
  const ran: string[] = []
  const { line, sockets } = startLine({
    core: {
      // The command on the first thread never ends, as a create that waits
      // for the models probe.
      command: (command) => {
        ran.push(command.type)
        return command.thread === slow
          ? new Promise(() => {})
          : Promise.resolve({ command: command.id, state: "accepted" })
      },
    },
  })
  await settle()
  const socket = last(sockets)
  await welcome(socket)
  const send = (command: Record<string, string>) =>
    socket.on.message(JSON.stringify({ type: "command", command }))
  send({
    type: "turn.retry",
    id: "00000000-0000-4000-8000-000000000001",
    thread: slow,
  })
  send({
    type: "turn.cancel",
    id: "00000000-0000-4000-8000-000000000002",
    thread: other,
    turn: "turn-1",
  })
  await settle()
  expect(ran).toEqual(["turn.retry", "turn.cancel"])
  expect(socket.sent).toContainEqual(
    expect.objectContaining({ type: "receipt", thread: other }),
  )
  await line.stop()
})

test("the runner sends a machine frame at once and each 60s", async () => {
  // Each frame waits for the free disk. A real read can outlast any number
  // of turns on a busy machine, so the read answers at once here, and each
  // frame lands within the settle of the clock.
  let reads = 0
  const statfs = spyOn(fs, "statfs").mockImplementation((async () => {
    reads++
    return { bavail: 1_000, bsize: 4_096 }
  }) as unknown as typeof fs.statfs)
  // The bug: the phone shows no plan usage, because the frame leaves the Mac
  // without the limits that the runner holds.
  const limits = [{ provider: "claude", at: 1, windows: [] }]
  try {
    const { line, clock, sockets } = startLine({ limits: async () => limits })
    await settle()
    const socket = last(sockets)
    await welcome(socket)
    const machines = () =>
      socket.sent.filter((frame) => frame.type === "machine").length
    // A read that misses the stub fails here, not as a missing frame.
    expect(reads).toBe(1)
    expect(machines()).toBe(1)
    // The stub reaches the free-disk read: 1,000 blocks of 4,096 bytes.
    expect(socket.sent.find((frame) => frame.type === "machine")).toMatchObject(
      { disk: { free: 4_096_000 }, limits },
    )
    await clock.advance(30_000)
    socket.on.message(JSON.stringify({ type: "pong" }))
    await clock.advance(29_999)
    expect(machines()).toBe(1)
    await clock.advance(1)
    expect(machines()).toBe(2)
    await line.stop()
  } finally {
    statfs.mockRestore()
  }
})

test("a foreign server with another version is refused as another hub", async () => {
  const { line, sockets, refused } = startLine()
  await settle()
  const socket = last(sockets)
  socket.on.open()
  socket.on.message(
    JSON.stringify({ type: "welcome", version: 99, hub: "hub-2" }),
  )
  await settle()
  expect(refused).toEqual(["hub_mismatch"])
  await line.stop()
})

test("a welcome with no hub id or a bad version stops the tries", async () => {
  // Thread protocol spec 5.7: only a missing or empty id means an old hub.
  // Spec 5.10: the runner stops on a version that it does not speak.
  const old = startLine()
  await settle()
  last(old.sockets).on.open()
  last(old.sockets).on.message(
    JSON.stringify({ type: "welcome", version: PROTOCOL_VERSION }),
  )
  await settle()
  expect(last(old.sockets).closed).toBe(1000)
  await old.clock.advance(120_000)
  expect(old.sockets).toHaveLength(1)
  await old.line.stop()

  const version = startLine()
  await settle()
  last(version.sockets).on.open()
  last(version.sockets).on.message(
    JSON.stringify({ type: "welcome", version: 0, hub: "hub-1" }),
  )
  await settle()
  expect(last(version.sockets).closed).toBe(1000)
  await version.line.stop()
})

test("the probe of a refused upgrade follows no redirect", async () => {
  // A 401 of the server behind a redirect would refuse the pairing.
  const other = Bun.serve({
    port: 0,
    fetch: () => new Response(null, { status: 401 }),
  })
  const hub = Bun.serve({
    port: 0,
    fetch: () => Response.redirect(`http://127.0.0.1:${other.port}/`, 302),
  })
  try {
    expect(await fetchProbe(`http://127.0.0.1:${hub.port}`, "Bearer x")).toBe(
      302,
    )
  } finally {
    await hub.stop(true)
    await other.stop(true)
  }
})

test("a pairing during the probe of a line of before keeps the new line whole", async () => {
  const probe = Promise.withResolvers<number | null>()
  const { line, clock, sockets, refused } = startLine({
    probe: () => probe.promise,
  })
  await settle()
  // Line A fails its upgrade, and its probe holds open.
  await refuseUpgrade(sockets)
  // The owner pairs again: line B opens with the new credential.
  await line.pair({ url: PAIRED.url, code: "123456" })
  await settle()
  expect(sockets).toHaveLength(2)
  await welcome(last(sockets))
  // The probe of line A ends with a 401 for the credential of before.
  probe.resolve(401)
  await settle()
  expect(refused).toEqual([])
  expect(await line.state()).toMatchObject({ state: "paired", line: true })
  // Line B kept the wake timer: a wake drops it and connects again.
  const b = last(sockets)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(b.terminated).toBe(true)
  expect(sockets).toHaveLength(3)
  await line.stop()
})
