import { afterEach, expect, jest, test } from "bun:test"

import { HOST_RUNNER, PROTOCOL_VERSION } from "../../protocol"
import { ownerOf } from "../owner-label"
import { makeAlertWatch, type ThreadAlert } from "./alerts"
import { joinLists } from "./join"
import {
  MARKS_KEY,
  memoryStorage,
  readMarks,
  snoozeEndedBy,
  snoozeOf,
  writeMarks,
} from "./marks"
import { needsYouSet, ownerInputOf } from "./needs-you"
import { hubRefusedDevice, type SourceConfig } from "./sources"
import {
  createThreadList,
  MARKS_SAVE_MS,
  SEEN_WRITE_MS,
  type ThreadList,
  type ThreadListSnapshot,
} from "./store"
import {
  fixtureThreads,
  gapSummary,
  HUB_RUNNER_ID,
  lastResult,
  NOW,
  RUNNER_ID,
  summary,
} from "./summaries.fixtures"

import type { ThreadRow } from "./gaps"
import type { Fetch } from "./wire"

const HOUR = 60 * 60_000
const RUNNER_BASE = "http://app.test/runner"

type Call = { method: string; path: string }

type Change = { n: number; row: ThreadRow | null }

type StreamPlan = {
  /** Runs before the stream reads the changes. */
  before?: () => void
  /** The stream gives this many frames, then ends before `live`. */
  cut?: number
}

/**
 * A runner of the protocol: its info, its list, and a list stream with the
 * cursor rules of the runner list (`runner/core/list.ts`). Each change gets
 * the next number, and the cursor is the start of the runner and that
 * number. From no cursor the stream gives each thread; from a cursor of
 * this start, each change after it, a delete as `thread.gone`; from a
 * cursor of another start, `reset` and each thread. Then `live`, and the
 * stream stays open for each new change. The page and the stream from no
 * cursor give only the threads of the `archived` filter (protocol 5.21).
 * With `filters: false`, it is a runner of before the filter: it gives each
 * thread.
 */
function fakeRunner(threads: readonly ThreadRow[], { filters = true } = {}) {
  const calls: Call[] = []
  /** The `seq` of each `PUT /seen`, in order. */
  const seenBodies: number[] = []
  const encoder = new TextEncoder()
  let start = crypto.randomUUID()
  let last = 0
  const changes = new Map<string, Change>()
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>()
  /** What the next list stream does first, and where it ends. */
  let nextStream: StreamPlan | null = null

  const message = (thread: string, change: Change) => {
    const id = `${start}:${change.n}`
    return change.row === null
      ? `event: thread.gone\nid: ${id}\ndata: ${JSON.stringify({ thread })}\n\n`
      : `event: thread\nid: ${id}\ndata: ${JSON.stringify({ summary: change.row })}\n\n`
  }
  const set = (thread: string, row: ThreadRow | null) => {
    last += 1
    const change = { n: last, row }
    changes.set(thread, change)
    for (const stream of open)
      stream.enqueue(encoder.encode(message(thread, change)))
  }
  const end = (stream: ReadableStreamDefaultController<Uint8Array>) => {
    if (open.delete(stream)) stream.close()
  }
  const rows = () =>
    [...changes.values()].flatMap((change) =>
      change.row === null ? [] : [change.row],
    )
  for (const row of threads) set(row.id, row)

  const matches = (row: ThreadRow, archived: string | null) =>
    !filters || row.archived === (archived === "only")
  /** The frames of a new list stream from a cursor. */
  const replay = (cursor: string | null, archived: string | null): string[] => {
    const colon = cursor?.lastIndexOf(":") ?? -1
    const ours = cursor !== null && cursor.slice(0, colon) === start
    const after = ours ? Number(cursor.slice(colon + 1)) : null
    const frames =
      cursor !== null && !ours ? ["event: reset\ndata: {}\n\n"] : []
    const sorted = [...changes.entries()].toSorted(([, a], [, b]) => a.n - b.n)
    for (const [thread, change] of sorted) {
      if (after === null) {
        if (change.row === null || !matches(change.row, archived)) continue
      } else if (change.n <= after) continue
      frames.push(message(thread, change))
    }
    return frames
  }

  const fetch: Fetch = async (input, init) => {
    const url = new URL(input)
    const path = url.pathname.replace("/runner", "")
    const archived = url.searchParams.get("archived")
    calls.push({ method: init?.method ?? "GET", path })
    if (path === "/v1/info") {
      return Response.json({
        kind: "runner",
        id: RUNNER_ID,
        name: "Mac",
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      })
    }
    if (path === "/v1/threads") {
      const threads = rows().filter((row) => matches(row, archived))
      return Response.json({ threads, next: null })
    }
    if (path.endsWith("/commands") && init?.method === "POST") {
      // A hub holds the command of a Mac that sleeps: no receipt yet.
      const body: unknown = JSON.parse(String(init.body))
      const id =
        typeof body === "object" && body !== null && "id" in body
          ? body.id
          : null
      return Response.json({ command: id, state: "waiting" })
    }
    if (path.endsWith("/seen") && init?.method === "PUT") {
      // The runner keeps the larger mark and lists the thread again.
      const thread = decodeURIComponent(path.split("/")[3] ?? "")
      const body: unknown = JSON.parse(String(init.body))
      const seq =
        typeof body === "object" && body !== null && "seq" in body
          ? Number(body.seq)
          : 0
      seenBodies.push(seq)
      const row = changes.get(thread)?.row
      if (row === undefined || row === null) return Response.json({ seq })
      // A seq past the last entry drops to the last entry (spec 5.16).
      const held = Math.max(row.seenSeq ?? 0, Math.min(seq, row.seq))
      if (held > (row.seenSeq ?? 0)) set(thread, { ...row, seenSeq: held })
      return Response.json({ seq: held })
    }
    if (path === "/v1/threads/events") {
      const plan = nextStream
      nextStream = null
      plan?.before?.()
      const frames = replay(
        new Headers(init?.headers).get("last-event-id"),
        archived,
      )
      const cut = plan?.cut ?? null
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (cut !== null) {
            controller.enqueue(encoder.encode(frames.slice(0, cut).join("")))
            controller.close()
            return
          }
          const text = `${frames.join("")}event: live\ndata: {}\n\n`
          controller.enqueue(encoder.encode(text))
          open.add(controller)
          init?.signal?.addEventListener("abort", () => end(controller), {
            once: true,
          })
        },
      })
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })
    }
    return Response.json(
      { code: "not_found", message: "No path." },
      { status: 404 },
    )
  }
  return {
    fetch,
    calls,
    seenBodies,
    /** How many list streams the app opened. */
    streams: () =>
      calls.filter((call) => call.path === "/v1/threads/events").length,
    /** Sets the summary of a thread: a `thread` frame on each open stream. */
    put(row: ThreadRow) {
      set(row.id, row)
    },
    /** Deletes a thread: a `thread.gone` frame on each open stream. */
    remove(thread: string) {
      set(thread, null)
    },
    /** Ends each open stream, as a Mac that sleeps or a network that drops. */
    drop() {
      for (const stream of open) end(stream)
    },
    /** The runner starts again: its cursors are of the old start. */
    restart() {
      for (const stream of open) end(stream)
      const kept = rows()
      start = crypto.randomUUID()
      last = 0
      changes.clear()
      for (const row of kept) set(row.id, row)
    },
    /** Plans the next list stream. */
    planNextStream(plan: StreamPlan) {
      nextStream = plan
    },
  }
}

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

/** The next snapshot that passes `holds`, as the store tells its listeners. */
function until(
  list: ThreadList,
  holds: (snapshot: ThreadListSnapshot) => boolean,
): Promise<ThreadListSnapshot> {
  return new Promise((resolve) => {
    const check = () => {
      const snapshot = list.snapshot()
      if (!holds(snapshot)) return
      stop()
      resolve(snapshot)
    }
    const stop = list.subscribe(check)
    stops.push(stop)
    check()
  })
}

function isLive(snapshot: ThreadListSnapshot): boolean {
  return snapshot.sources.every((source) => source.connection === "open")
}

/** A store on a fake runner, started. */
function startList(runner: ReturnType<typeof fakeRunner>) {
  const storage = memoryStorage()
  const list = createThreadList({
    sources: [{ key: "runner", kind: "runner", baseUrl: RUNNER_BASE }],
    storage,
    fetch: runner.fetch,
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  return { list, storage }
}

/** A store on a fake runner, read until its stream is live. */
async function liveList(
  threads: readonly ThreadRow[],
  runnerOptions?: { filters?: boolean },
) {
  const runner = fakeRunner(threads, runnerOptions)
  const { list, storage } = startList(runner)
  // The source is open at `live`, the last frame of the replay.
  await until(list, isLive)
  return { list, runner, storage }
}

/** A store on a fake runner whose source has the seen path, read until live. */
async function liveSeenList(
  runner: ReturnType<typeof fakeRunner>,
  storage: ReturnType<typeof memoryStorage>,
  now: () => number,
) {
  const list = createThreadList({
    sources: [
      { key: "runner", kind: "runner", baseUrl: RUNNER_BASE, seenPath: true },
    ],
    storage,
    fetch: runner.fetch,
    now,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  await until(list, isLive)
  return list
}

/** The ids of the threads of a snapshot, in the order of the fixtures. */
function idsOf(snapshot: ThreadListSnapshot, order: readonly ThreadRow[]) {
  const ids = new Set(snapshot.all.map((thread) => thread.summary.id))
  return order.filter((row) => ids.has(row.id)).map((row) => row.id)
}

/** The ids of the rows that show, in the order of the fixtures. */
function shownIdsOf(snapshot: ThreadListSnapshot, order: readonly ThreadRow[]) {
  const ids = new Set(snapshot.threads.map((thread) => thread.summary.id))
  return order.filter((row) => ids.has(row.id)).map((row) => row.id)
}

// Bug: a thread showed twice when the hub and the runner both list it.
test("a thread that the runner and the hub both list shows once, from the runner", () => {
  const shared = summary({ title: "Shared", seq: 12 })
  const hubCopy = { ...shared, title: "Shared (hub copy)", seq: 30 }
  const other = summary({ runner: HUB_RUNNER_ID, title: "On the other Mac" })
  const joined = joinLists(
    [
      { source: "hub", kind: "hub", summaries: [hubCopy, other], loaded: true },
      {
        source: "runner",
        kind: "runner",
        runner: RUNNER_ID,
        summaries: [shared],
        loaded: true,
      },
    ],
    RUNNER_ID,
  )
  expect(
    joined.map((thread) => [thread.summary.title, thread.source, thread.place]),
  ).toEqual([
    ["Shared", "runner", "mac"],
    ["On the other Mac", "hub", "remote"],
  ])
})

// Bug: a thread that the owner deleted on this Mac comes back from the copy
// of the hub, which has not caught up with the delete.
test("a hub copy of a thread of this Mac that the runner dropped stays out", () => {
  const deleted = summary({ title: "Deleted on this Mac" })
  const other = summary({ runner: HUB_RUNNER_ID, title: "On the other Mac" })
  const titles = (runnerLoaded: boolean) =>
    joinLists(
      [
        {
          source: "runner",
          kind: "runner",
          runner: RUNNER_ID,
          summaries: [],
          loaded: runnerLoaded,
        },
        {
          source: "hub",
          kind: "hub",
          summaries: [deleted, other],
          loaded: true,
        },
      ],
      RUNNER_ID,
    ).map((thread) => thread.summary.title)
  expect(titles(true)).toEqual(["On the other Mac"])
  // Before the runner gives its list, the copy is all the app has.
  expect(titles(false).toSorted()).toEqual([
    "Deleted on this Mac",
    "On the other Mac",
  ])
})

// Bug: a thread of a machine that the owner added and also paired with the hub
// opens from the copy, so its message goes to the hub; or it comes back after a
// delete there.
test("a machine that the app reads wins over its hub copy", () => {
  const shared = summary({ runner: HUB_RUNNER_ID, title: "Shared", seq: 12 })
  const deleted = summary({ runner: HUB_RUNNER_ID, title: "Deleted there" })
  const rows = (loaded: boolean) =>
    joinLists(
      [
        {
          source: "runner",
          kind: "runner",
          runner: RUNNER_ID,
          summaries: [],
          loaded: true,
        },
        {
          source: "added",
          kind: "runner",
          runner: HUB_RUNNER_ID,
          summaries: loaded ? [shared] : [],
          loaded,
        },
        {
          source: "hub",
          kind: "hub",
          summaries: [{ ...shared, seq: 30 }, deleted],
          loaded: true,
        },
      ],
      RUNNER_ID,
    )
      .map((thread) => `${thread.summary.title} ${thread.source}`)
      .toSorted()
  expect(rows(true)).toEqual(["Shared added"])
  // A machine that never answered hides nothing.
  expect(rows(false)).toEqual(["Deleted there hub", "Shared hub"])
})

// Bug: a hub that the owner pairs while the app runs shows no thread until
// the window loads again; or a hub that the owner leaves keeps its rows and
// its reads.
test("a hub paired while the list runs joins it, and a hub left leaves it", async () => {
  const mac = summary({ title: "On this Mac" })
  const runner = fakeRunner([mac])
  const away = summary({ runner: HUB_RUNNER_ID, title: "On the other Mac" })
  const hub = fakeRunner([away])
  const hubBase = "http://app.test/hub"
  const hubCalls: string[] = []
  const hubSignals: AbortSignal[] = []
  const fetch: Fetch = async (input, init) => {
    if (!input.startsWith(`${hubBase}/`)) return runner.fetch(input, init)
    hubCalls.push(new URL(input).pathname)
    if (init?.signal) hubSignals.push(init.signal)
    return hub.fetch(input.replace(hubBase, "http://app.test"), init)
  }
  const runnerSource: SourceConfig = {
    key: "runner",
    kind: "runner",
    baseUrl: RUNNER_BASE,
  }
  const list = createThreadList({
    sources: [runnerSource],
    storage: memoryStorage(),
    fetch,
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  await until(list, isLive)

  list.setSources([
    runnerSource,
    { key: "hub", kind: "hub", baseUrl: hubBase, seenPath: true },
  ])
  const joined = await until(
    list,
    (each) => each.sources.length === 2 && isLive(each),
  )
  expect(
    joined.threads.map((thread) => thread.summary.title).toSorted(),
  ).toEqual(["On the other Mac", "On this Mac"])

  list.setSources([runnerSource])
  const left = list.snapshot()
  expect(left.sources.map((source) => source.config.key)).toEqual(["runner"])
  expect(left.threads.map((thread) => thread.summary.title)).toEqual([
    "On this Mac",
  ])
  // Each read of the hub stopped, its stream too, and no new one goes.
  expect(hubSignals.every((signal) => signal.aborted)).toBe(true)
  const tries = hubCalls.length
  hub.put({ ...away, title: "Renamed on the other Mac" })
  await Bun.sleep(50)
  expect(hubCalls.length).toBe(tries)
  expect(list.snapshot().threads.map((thread) => thread.summary.title)).toEqual(
    ["On this Mac"],
  )
})

// Bug: the list stays a skeleton while a second machine takes a request and
// gives no answer, as one that lost its power does.
test("a machine that is silent does not hold back the threads of another one", async () => {
  const runner = fakeRunner([summary({ title: "At home" })])
  const silent = "http://other.test"
  const list = createThreadList({
    sources: [
      { key: "runner", kind: "runner", baseUrl: RUNNER_BASE },
      { key: "runner:other", kind: "runner", baseUrl: silent },
    ],
    storage: memoryStorage(),
    fetch: (input, init) =>
      input.startsWith(`${silent}/`)
        ? new Promise(() => undefined)
        : runner.fetch(input, init),
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  const shown = await until(list, ({ loaded }) => loaded)
  expect(shown.threads.map((thread) => thread.summary.title)).toEqual([
    "At home",
  ])
})

const ADDED = "http://added.test"

/** The source of a machine that the owner added, whose runner is `runner`. */
const addedSource = (runner: string): SourceConfig => ({
  key: `runner:${runner}`,
  kind: "runner",
  baseUrl: ADDED,
  runner,
})

/** A started list of this Mac, an added machine and, with `hub`, a hub. */
function startWithAdded(
  added: SourceConfig,
  answers: { runner: Fetch; added: Fetch; hub?: Fetch },
) {
  const { hub } = answers
  const list = createThreadList({
    sources: [
      { key: "runner", kind: "runner", baseUrl: RUNNER_BASE },
      added,
      ...(hub === undefined
        ? []
        : [{ key: "hub", kind: "hub", baseUrl: "http://hub.test" } as const]),
    ],
    storage: memoryStorage(),
    fetch: (input, init) =>
      input.startsWith(ADDED)
        ? answers.added(input, init)
        : hub !== undefined && input.startsWith("http://hub.test")
          ? hub(input, init)
          : answers.runner(input, init),
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  return list
}

// Bug: an added machine that gives the id of another runner in its info hides
// each thread of that runner, or shows its own rows as threads of it.
test("an added machine cannot speak for another runner", async () => {
  const other = summary({ runner: HUB_RUNNER_ID, title: "On the other Mac" })
  const answers = {
    runner: fakeRunner([]).fetch,
    hub: fakeRunner([other]).fetch,
  }
  const lie: Fetch = async (input, init) => {
    const answer = await fakeRunner([]).fetch(input, init)
    if (!input.endsWith("/v1/info")) return answer
    return Response.json({ ...(await answer.json()), id: HUB_RUNNER_ID })
  }
  const list = startWithAdded(addedSource("added-id"), {
    ...answers,
    added: lie,
  })
  const shown = await until(
    list,
    ({ sources }) =>
      sources[1]?.connection !== "connecting" &&
      sources[2]?.connection === "open",
  )
  expect(shown.sources[1]).toMatchObject({ connection: "refused", info: null })
  expect(shown.all.map((thread) => thread.summary.title)).toEqual([
    "On the other Mac",
  ])

  // Its own id, and a row that names the other runner.
  const row = summary({ runner: RUNNER_ID, title: "On the added machine" })
  const own = startWithAdded(addedSource(RUNNER_ID), {
    ...answers,
    added: fakeRunner([row, { ...other, title: "Not of it" }]).fetch,
  })
  const open = await until(own, isLive)
  expect(
    open.all
      .map((thread) => `${thread.summary.title} ${thread.source}`)
      .toSorted(),
  ).toEqual([
    `On the added machine runner:${RUNNER_ID}`,
    "On the other Mac hub",
  ])
})

// Bug: a Mac with no thread shows a skeleton for as long as an added machine
// takes to connect.
test("an added machine that is silent does not hold back an empty list", async () => {
  const list = startWithAdded(addedSource("added-id"), {
    runner: fakeRunner([]).fetch,
    added: () => new Promise(() => undefined),
  })
  const shown = await until(
    list,
    ({ sources }) => sources[0]?.connection === "open",
  )
  expect(shown.loaded).toBe(true)
  const stop = list.followArchived()
  stops.push(stop)
  await until(list, ({ archivedLoaded }) => archivedLoaded)
})

// Bug: an ended thread stays in the sidebar (desktop shell issue 05).
test("a thread that ends or is archived leaves the rows and the groups", async () => {
  const ending = summary({ title: "Ends", state: "running" })
  const archiving = summary({ title: "Archived" })
  const kept = summary({ title: "Kept" })
  const { list, runner } = await liveList([ending, archiving, kept])
  const titles = (snapshot: ThreadListSnapshot) => ({
    rows: snapshot.threads.map((thread) => thread.summary.title),
    groups: snapshot.groups.flatMap((group) =>
      group.threads.map((thread) => thread.summary.title),
    ),
  })
  expect(titles(list.snapshot()).groups.toSorted()).toEqual([
    "Archived",
    "Ends",
    "Kept",
  ])

  runner.put({ ...archiving, archived: true, seq: archiving.seq + 1 })
  runner.put({ ...ending, state: "ended", seq: ending.seq + 1 })
  // Both frames are in. The archived row stays hidden in the list, so the
  // runner still wins over a copy of the hub that is behind (protocol 5.21).
  const after = await until(list, (s) =>
    s.all.some((thread) => thread.summary.state === "ended"),
  )
  const hidden = after.all.find((thread) => thread.summary.id === archiving.id)
  expect(hidden?.summary.archived).toBe(true)
  expect(titles(after)).toEqual({ rows: ["Kept"], groups: ["Kept"] })
})

// Bug: the needs-you count differs from the rows in the filter.
test("the needs-you count is the count of threads for which ownerOf gives you", async () => {
  const threads = fixtureThreads()
  const { list } = await liveList(threads)
  const snapshot = list.snapshot()
  const visible = threads.filter((row) => !row.archived)
  const you = visible.filter(
    (row) =>
      ownerOf(ownerInputOf(row, { seenSeq: row.seenSeq ?? 0, now: NOW }))
        .who === "you",
  )
  expect(you.map((row) => row.title)).toEqual([
    "Add the export button",
    "Bump the parser",
    "Move the cron to UTC",
    "Rewrite the docs index",
  ])
  expect(snapshot.counts).toEqual({ open: 7, needYou: 4, working: 1 })
  expect([...snapshot.needsYou].toSorted()).toEqual(
    you.map((row) => row.id).toSorted(),
  )
})

// Bug: opening a thread sent `PUT /seen`, which the real runner does not serve.
test("with no seen path, opening a thread sends no PUT and moves the local mark", async () => {
  const failed = gapSummary({
    state: "idle",
    seq: 20,
    seenSeq: 14,
    lastResult: lastResult("error", "error_during_execution"),
  })
  const { list, runner, storage } = await liveList([failed])
  expect(list.snapshot().needsYou.has(failed.id)).toBe(true)

  await list.markSeen(failed.id)

  expect(runner.calls.filter((call) => call.method !== "GET")).toEqual([])
  expect(readMarks(storage).seen).toEqual({ [failed.id]: 20 })
  expect(storage.get(MARKS_KEY)).not.toBeNull()
  expect(list.snapshot().needsYou.has(failed.id)).toBe(false)
})

// Bug: an open thread that streams sent one `PUT /seen` for each entry.
test("an open thread sends at most one seen PUT each 2s, with the mark the owner saw", async () => {
  const thread = summary({ state: "running", seq: 12 })
  const runner = fakeRunner([thread])
  let clock = NOW
  const list = await liveSeenList(runner, memoryStorage(), () => clock)

  await list.markSeen(thread.id)
  expect(runner.seenBodies).toEqual([12])

  jest.useFakeTimers()
  try {
    for (const seq of [13, 14]) {
      runner.put({ ...thread, seq, seenSeq: 12 })
      await until(list, (snapshot) =>
        snapshot.all.some((row) => row.summary.seq === seq),
      )
      clock += 100
      await list.markSeen(thread.id)
    }
    expect(runner.seenBodies).toEqual([12])

    clock = NOW + SEEN_WRITE_MS
    jest.advanceTimersByTime(SEEN_WRITE_MS)
    await until(list, (snapshot) =>
      snapshot.all.some((row) => row.summary.seenSeq === 14),
    )
    expect(runner.seenBodies).toEqual([12, 14])
  } finally {
    jest.useRealTimers()
  }
})

// Bug: an open thread that streams read, parsed and wrote the seen mark of
// each thread that the device had seen, at each entry. With 10,000 seen
// threads, that took 20ms of each entry, and a key press waited 96ms.
test("an open thread that streams writes the local marks at most once each 1s, and the last mark at the stop", async () => {
  const thread = summary({ state: "running", seq: 12 })
  const runner = fakeRunner([thread])
  const memory = memoryStorage()
  const written: number[] = []
  const storage = {
    get: (key: string) => memory.get(key),
    set: (key: string, value: string) => {
      memory.set(key, value)
      written.push(readMarks(memory).seen[thread.id] ?? 0)
    },
  }
  const list = createThreadList({
    sources: [{ key: "runner", kind: "runner", baseUrl: RUNNER_BASE }],
    storage,
    fetch: runner.fetch,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  await until(list, isLive)

  const seeUpTo = async (seq: number) => {
    runner.put({ ...thread, seq })
    await until(list, (snapshot) =>
      snapshot.all.some((row) => row.summary.seq === seq),
    )
    await list.markSeen(thread.id)
  }
  jest.useFakeTimers()
  try {
    await list.markSeen(thread.id)
    expect(written).toEqual([12])

    await seeUpTo(13)
    await seeUpTo(14)
    expect(written).toEqual([12])
    expect(list.snapshot().marks.seen[thread.id]).toBe(14)

    jest.advanceTimersByTime(MARKS_SAVE_MS)
    expect(written).toEqual([12, 14])

    await seeUpTo(15)
    expect(written).toEqual([12, 14])
    abort.abort()
    expect(written).toEqual([12, 14, 15])
  } finally {
    jest.useRealTimers()
  }
})

// Bug: a seen write that waited for its 2s was lost when the window closed,
// and a failed write never went again.
test("a local seen mark larger than the runner's goes out at the next load", async () => {
  const thread = summary({ state: "idle", seq: 14, seenSeq: 12 })
  const runner = fakeRunner([thread])
  const storage = memoryStorage()
  writeMarks(storage, { seen: { [thread.id]: 14 }, snoozes: {} })
  const list = await liveSeenList(runner, storage, () => NOW)
  await until(list, (snapshot) =>
    snapshot.all.some((row) => row.summary.seenSeq === 14),
  )
  expect(runner.seenBodies).toEqual([14])
})

// Bug: a local mark past the runner's last entry went out again at each
// change of the list, as the runner keeps only its last entry.
test("a seen mark that the runner lowers goes out once until the local mark changes", async () => {
  const thread = summary({ state: "idle", seq: 14, seenSeq: 12 })
  const runner = fakeRunner([thread])
  const storage = memoryStorage()
  writeMarks(storage, { seen: { [thread.id]: 20 }, snoozes: {} })
  let clock = NOW
  const list = await liveSeenList(runner, storage, () => clock)
  await until(list, (snapshot) =>
    snapshot.all.some((row) => row.summary.seenSeq === 14),
  )
  expect(runner.seenBodies).toEqual([20])

  clock += SEEN_WRITE_MS
  runner.put({ ...thread, title: "Renamed", seenSeq: 14 })
  await until(list, (snapshot) =>
    snapshot.all.some((row) => row.summary.title === "Renamed"),
  )
  expect(runner.seenBodies).toEqual([20])

  clock += SEEN_WRITE_MS
  runner.put({ ...thread, seq: 22, seenSeq: 14 })
  await until(list, (snapshot) =>
    snapshot.all.some((row) => row.summary.seq === 22),
  )
  await list.markSeen(thread.id)
  expect(runner.seenBodies).toEqual([20, 22])
})

// Risk of the runner update that sets `failed`: each old thread whose last
// turn failed turns `failed` at once. The seen mark keeps a thread that the
// owner opened out of the count. A thread with no mark joins it.
test("an old failed thread that the owner saw stays out of the count when the runner sets failed", async () => {
  const seen = summary({ title: "Seen", state: "idle", seq: 12 })
  const unseen = summary({ title: "Unseen", state: "idle", seq: 12 })
  const { list, runner } = await liveList([seen, unseen])
  await list.markSeen(seen.id)
  expect(list.snapshot().counts.needYou).toBe(0)

  // The runner update: no new entry, so the same `seq`, and the state that
  // the new runner reads from the log.
  for (const row of [seen, unseen]) {
    runner.put({ ...row, state: "failed", needsYou: true })
  }
  const after = await until(list, (snapshot) =>
    snapshot.threads.every((thread) => thread.summary.state === "failed"),
  )
  expect([...after.needsYou]).toEqual([unseen.id])
  expect(after.counts.needYou).toBe(1)
})

// Bug: a runner update while the app was open gave one "Failed" alert per
// old unseen thread whose last turn failed: the new runner reads its old
// log as `failed`, and sends `reset` and the whole list.
test("a runner update that marks old threads failed gives no alert, and a new failure still does", async () => {
  const old = summary({ title: "Old", state: "idle", seq: 12 })
  const busy = summary({ title: "Busy", state: "running", seq: 5 })
  const { list, runner } = await liveList([old, busy])
  const watch = makeAlertWatch()
  const alerts: ThreadAlert[] = []
  const take = () => alerts.push(...watch(list.snapshot()))
  take()
  stops.push(list.subscribe(take))

  // The new runner: the same `seq`, the state read from the old log.
  runner.restart()
  runner.put({ ...old, state: "failed", needsYou: true })
  await until(
    list,
    (s) => runner.streams() === 2 && isLive(s) && s.needsYou.has(old.id),
  )
  expect(alerts).toEqual([])

  // A turn that fails now still alerts.
  runner.put({ ...busy, state: "failed", needsYou: true, seq: 6 })
  await until(list, (s) => s.needsYou.has(busy.id))
  expect(alerts).toEqual([
    { kind: "needs-you", thread: busy.id, title: "Busy", line: "Failed" },
  ])
})

// Bug: a thread that waited for the owner (an approval or a question) and
// then failed gave no alert. It was in the set already, so it was no new
// "needs you", and it did not run, so it was no turn end. The owner heard
// "needs you" and then nothing. The same rule must hold for a failure with
// the same `seq`.
test("a thread that waits and then fails alerts Failed once", async () => {
  const waiting = gapSummary({ state: "waiting", seq: 12, lastResult: null })
  const { list, runner } = await liveList([waiting])
  const watch = makeAlertWatch()
  const alerts: ThreadAlert[] = []
  const take = () => alerts.push(...watch(list.snapshot()))
  take()
  stops.push(list.subscribe(take))
  expect(list.snapshot().needsYou.has(waiting.id)).toBe(true)

  runner.put({ ...waiting, state: "failed", needsYou: true, seq: 13 })
  await until(list, (s) => s.threads[0]?.summary.state === "failed")
  // The same state again (a replay of the summary) gives no second alert.
  runner.put({ ...waiting, state: "failed", needsYou: true, seq: 13 })
  await until(list, (s) => s.threads[0]?.summary.seq === 13)
  expect(alerts.map((alert) => [alert.kind, alert.thread, alert.line])).toEqual(
    [["turn-end", waiting.id, "Failed"]],
  )

  // The same failure with no new entry.
  const sameSeq = gapSummary({
    state: "waiting",
    seq: 20,
    lastResult: null,
  })
  const second = await liveList([sameSeq])
  const secondWatch = makeAlertWatch()
  const secondAlerts: ThreadAlert[] = []
  const secondTake = () =>
    secondAlerts.push(...secondWatch(second.list.snapshot()))
  secondTake()
  stops.push(second.list.subscribe(secondTake))
  second.runner.put({ ...sameSeq, state: "failed", needsYou: true })
  await until(second.list, (s) => s.threads[0]?.summary.state === "failed")
  expect(secondAlerts.map((alert) => [alert.kind, alert.line])).toEqual([
    ["turn-end", "Failed"],
  ])
})

// Bug: a host row of an older hub breaks the thread list. A hub of before
// 0.1.0-pre.39 can list a run of an agent in code as a thread, and no page
// opens it any longer.
test("the list leaves out a host row of an older hub, in its page and in its stream", async () => {
  const copy = summary({ title: "Copy" })
  const run = summary({ runner: HOST_RUNNER, title: "Run", needsYou: true })
  const { list, runner } = await liveList([copy, run])
  const ids = () => list.snapshot().all.map((thread) => thread.summary.id)
  expect(ids()).toEqual([copy.id])

  // A change of the run on the open stream adds no row either.
  runner.put({ ...run, seq: run.seq + 1 })
  runner.put({ ...copy, title: "Copy, later" })
  await until(list, (s) =>
    s.all.some((thread) => thread.summary.title === "Copy, later"),
  )
  expect(ids()).toEqual([copy.id])
  expect(list.snapshot().needsYou.size).toBe(0)
})

// Bug: a snoozed thread stayed in the count, or never came back.
test("a snoozed Mac thread leaves the set and comes back at its time or a new turn", async () => {
  const waiting = gapSummary({ state: "waiting", seq: 12, lastResult: null })
  const { list, runner } = await liveList([waiting])
  expect(list.snapshot().counts.needYou).toBe(1)

  await list.snooze(waiting.id, NOW + HOUR)
  const snoozed = list.snapshot()
  expect([snoozed.needsYou.size, snoozed.counts.needYou]).toEqual([0, 0])

  // The clock passes the hour.
  const context = { marks: snoozed.marks, now: NOW + HOUR + 1 }
  expect(needsYouSet(snoozed.threads, context).has(waiting.id)).toBe(true)

  // A new turn starts and waits again, within the hour.
  runner.put({ ...waiting, state: "running", seq: 13, lastAt: NOW })
  runner.put({ ...waiting, state: "waiting", seq: 15, lastAt: NOW })
  const back = await until(list, (snapshot) => snapshot.needsYou.size === 1)
  expect(back.counts.needYou).toBe(1)
})

// Bug: a rename woke a snoozed thread, as the new seq looked like a new turn.
test("a rename of a snoozed thread keeps it snoozed", async () => {
  const waiting = gapSummary({ state: "waiting", seq: 12, lastResult: null })
  const { list, runner } = await liveList([waiting])
  await list.snooze(waiting.id, NOW + HOUR)

  runner.put({ ...waiting, title: "Renamed", seq: 13 })
  const renamed = await until(
    list,
    (snapshot) => snapshot.all[0]?.summary.title === "Renamed",
  )
  expect(renamed.needsYou.size).toBe(0)
})

// Bug: a watch that runs each hour ended each snooze within the hour, with
// nothing new. A run that asks after its start must still end one.
test("a quiet run ends the snooze of its thread", () => {
  const idle = gapSummary({
    state: "idle",
    seq: 12,
    newsSeq: 12,
    lastResult: { ...lastResult("success", "success"), turn: "t1" },
  })
  const snooze = snoozeOf(idle, NOW + HOUR)
  const runs = { ...idle, state: "running", turn: "t2", seq: 14 } as const
  const quiet = {
    ...idle,
    seq: 18,
    lastResult: {
      ...lastResult("success", "success"),
      turn: "t2",
      quiet: true,
    },
  }
  const asks = { ...runs, state: "waiting", seq: 16, newsSeq: 16 } as const
  // The host stopped in the run: no turn, and no result.
  const stops = {
    ...idle,
    state: "failed",
    seq: 15,
    newsSeq: 15,
    lastResult: null,
  } as const
  const stopsAgain = { ...stops, seq: 20, newsSeq: 20 }
  // A rename moves the thread, and the next run may be quiet too.
  const renamed = { ...quiet, seq: 19, lastAt: NOW }
  const runsAgain = { ...runs, turn: "t3", seq: 21, lastAt: NOW }
  expect(
    [runs, quiet, renamed, runsAgain, asks, stops].map((one) =>
      snoozeEndedBy(snooze, one, false),
    ),
  ).toEqual([false, false, false, false, true, true])
  expect(snoozeEndedBy(snoozeOf(runs, NOW + HOUR), stops, false)).toBe(true)
  expect(snoozeEndedBy(snoozeOf(stops, NOW + HOUR), stopsAgain, false)).toBe(
    true,
  )
  expect(snoozeEndedBy(snooze, renamed, true)).toBe(false)
  expect(snoozeEndedBy({ until: NOW + HOUR, seq: 12 }, asks, false)).toBe(true)
})

// Bug: the line of a reminder looked like a new turn after a reconnect.
test("a reminder ends the snooze of its thread after a reconnect", () => {
  const snooze = { until: NOW + HOUR, seq: 12 }
  const thread = { state: "waiting", seq: 13 }
  expect(snoozeEndedBy(snooze, { ...thread, workSeq: 12 }, true)).toBe(false)
  expect(snoozeEndedBy(snooze, thread, true)).toBe(true)
})

// Bug: a snooze past 24.8 days overflowed setTimeout, so the wake timer
// fired at once and armed itself again, without end.
test("a snooze of 30 days wakes no listener before its time", async () => {
  const waiting = gapSummary({ state: "waiting", seq: 12, lastResult: null })
  const { list } = await liveList([waiting])
  await list.snooze(waiting.id, NOW + 30 * 24 * HOUR)
  jest.useFakeTimers()
  try {
    let calls = 0
    stops.push(list.subscribe(() => (calls += 1)))
    jest.advanceTimersByTime(60_000)
    expect(calls).toBe(0)
  } finally {
    jest.useRealTimers()
  }
})

// Bug: a thread deleted while the app was away stayed in the list.
test("a thread deleted while the app was away leaves the list when it reads again", async () => {
  const kept = summary()
  const deleted = summary()
  const last = summary()
  const threads = [kept, deleted, last]
  const { list, runner } = await liveList(threads)

  // The Mac sleeps. The owner deletes a thread on the runner meanwhile, and
  // the app reads on from its cursor.
  runner.drop()
  runner.remove(deleted.id)
  const back = await until(list, (s) => runner.streams() === 2 && isLive(s))
  expect(idsOf(back, threads)).toEqual([kept.id, last.id])

  // The runner starts again with a thread fewer: the cursor of the app is
  // of the old start, so it reads the whole list.
  runner.remove(last.id)
  runner.restart()
  const reset = await until(list, (s) => runner.streams() === 3 && isLive(s))
  expect(idsOf(reset, threads)).toEqual([kept.id])
})

// Bug: the catch-up after a drop painted the whole list once per change, so
// a hub list of 5,410 threads drew for minutes before it reached `live`.
test("the changes of a catch-up paint once, at live", async () => {
  const threads = Array.from({ length: 40 }, () => summary())
  const { list, runner } = await liveList(threads)

  runner.drop()
  for (const row of threads) runner.put({ ...row, title: "Renamed" })
  const shown: number[] = []
  stops.push(
    list.subscribe(() => {
      const renamed = list
        .snapshot()
        .all.filter((thread) => thread.summary.title === "Renamed")
      shown.push(renamed.length)
    }),
  )
  await until(list, (s) => runner.streams() === 2 && isLive(s))
  // Each paint shows none of the changes or all of them.
  expect(shown.filter((count) => count > 0 && count < 40)).toEqual([])
  expect(shown.at(-1)).toBe(40)
})

/** The ids of the archived threads of a snapshot, in the order of the fixtures. */
function archivedIdsOf(
  snapshot: ThreadListSnapshot,
  order: readonly ThreadRow[],
) {
  const ids = new Set(snapshot.archived.map((thread) => thread.summary.id))
  return order.filter((row) => ids.has(row.id)).map((row) => row.id)
}

// Bug: an archived thread comes back in the list after a reload. The list
// gave each archived thread, so the phone paid for each one on each reload
// (protocol 5.21).
test("the list leaves archived threads out, and the Archived view reads them while it is open", async () => {
  const kept = summary()
  const archived = summary({ archived: true })
  const threads = [kept, archived]
  const { list } = await liveList(threads)
  expect(idsOf(list.snapshot(), threads)).toEqual([kept.id])
  expect(list.snapshot().archived).toEqual([])

  // The Archived view reads `archived=only`, and only while it is open.
  const stop = list.followArchived()
  const open = await until(list, (s) => s.archivedLoaded)
  expect(archivedIdsOf(open, threads)).toEqual([archived.id])
  expect(idsOf(open, threads)).toEqual([kept.id])
  stop()
  expect(list.snapshot().archived).toEqual([])
})

// Bug: the list keeps only the last change of a thread, so a reader that
// was away for an archive and a later change missed the archive.
test("a thread archived while the app slept stays in its list", async () => {
  const kept = summary()
  const archiving = summary()
  const threads = [kept, archiving]
  const { list, runner } = await liveList(threads)

  runner.drop()
  runner.put({ ...archiving, archived: true, seq: archiving.seq + 1 })
  runner.put({
    ...archiving,
    archived: true,
    title: "Renamed",
    seq: archiving.seq + 2,
  })
  const back = await until(list, (s) => runner.streams() === 2 && isLive(s))
  expect(shownIdsOf(back, threads)).toEqual([kept.id])
})

// Bug: a runner of before the filter (protocol 5.21) ignores `archived`
// and gives each thread, so archived threads came back to the list.
test("a runner that ignores the archived filter adds no archived row to the list", async () => {
  const kept = summary()
  const archived = summary({ archived: true })
  const threads = [kept, archived]
  const { list } = await liveList(threads, { filters: false })
  expect(idsOf(list.snapshot(), threads)).toEqual([kept.id])
})

// Bug: a thread taken out of the archive does not come back to the list.
// The default list leaves archived threads out, so the row must move.
test("a thread taken out of the archive comes back to the list at once", async () => {
  const kept = summary()
  const archived = summary({ archived: true })
  const threads = [kept, archived]
  const { list, runner } = await liveList(threads)
  const stop = list.followArchived()
  stops.push(stop)
  await until(list, (s) => s.archived.length === 1)

  await list.archive(archived.id, false)
  // It leaves the Archived view and comes back to the list at once.
  const moved = list.snapshot()
  expect(moved.archived).toEqual([])
  expect(shownIdsOf(moved, threads)).toEqual([kept.id, archived.id])

  // The frame of the source then holds the same.
  runner.put({ ...archived, archived: false, seq: archived.seq + 1 })
  const back = await until(list, (s) =>
    s.all.some((thread) => thread.summary.seq === archived.seq + 1),
  )
  expect(shownIdsOf(back, threads)).toEqual([kept.id, archived.id])
  expect(back.archived).toEqual([])
})

// Bug: a stream that dropped in its replay left a deleted thread in the list.
test("a list stream cut before live leaves no deleted thread behind", async () => {
  const kept = summary()
  const deleted = summary()
  const threads = [kept, deleted]
  const runner = fakeRunner(threads)
  // The thread goes after the app reads the list, and the other one changes
  // after that. The replay gives that change, then the stream drops: its
  // cursor is past the delete.
  runner.planNextStream({
    before: () => {
      runner.remove(deleted.id)
      runner.put({ ...kept, seq: kept.seq + 1 })
    },
    cut: 1,
  })
  const { list } = startList(runner)
  const live = await until(list, (s) => runner.streams() === 2 && isLive(s))
  expect(idsOf(live, threads)).toEqual([kept.id])
})

// Bug: the row menu threw "no receipt" at the `waiting` answer of a hub that
// holds the command of a Mac that sleeps, so the row did not change.
test("a command that the hub holds changes the row and goes out once", async () => {
  const kept = summary()
  const { list, runner } = await liveList([kept])
  await list.archive(kept.id, true)
  const row = list.snapshot().all.find((item) => item.summary.id === kept.id)
  expect(row?.summary.archived).toBe(true)
  expect(
    runner.calls.filter((call) => call.path.endsWith("/commands")),
  ).toHaveLength(1)
})

test("a sign-in change while the list stream is down reaches the panel", async () => {
  const encoder = new TextEncoder()
  let github: string | undefined
  const row = summary()
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const fetch: Fetch = async (input, init) => {
    const path = new URL(input).pathname.replace("/runner", "")
    if (path === "/v1/info") {
      return Response.json({
        kind: "runner",
        id: RUNNER_ID,
        name: "Mac",
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        ...(github === undefined ? {} : { github }),
      })
    }
    if (path === "/v1/threads") {
      return Response.json({ threads: [row], next: null })
    }
    if (path === "/v1/threads/events") {
      const cursor = new Headers(init?.headers).get("last-event-id")
      const text =
        cursor === null
          ? `event: thread\nid: start:1\ndata: ${JSON.stringify({ summary: row })}\n\nevent: live\ndata: {}\n\n`
          : `event: live\ndata: {}\n\n`
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(text))
          open.add(controller)
        },
      })
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })
    }
    return Response.json({ code: "not_found" }, { status: 404 })
  }
  const list = createThreadList({
    sources: [
      { key: "runner", kind: "runner", baseUrl: "http://app.test/runner" },
    ],
    storage: memoryStorage(),
    fetch,
    now: () => NOW,
  })
  const abort = new AbortController()
  void list.start(abort.signal)
  try {
    const live = () => list.snapshot().sources[0]?.connection === "open"
    const deadline = (ms: number) => Date.now() + ms
    let until = deadline(3_000)
    while (!live() && Date.now() < until) await Bun.sleep(10)
    expect(live()).toBe(true)

    // The network drops. The runner's first sign-in check ends while no
    // stream is open, so its `info` frame reaches no reader.
    for (const stream of open) stream.close()
    open.clear()
    github = "signed_out"

    until = deadline(4_000)
    const githubOf = () =>
      (list.snapshot().sources[0]?.info as { github?: string } | null)?.github
    while (githubOf() !== "signed_out" && Date.now() < until) {
      await Bun.sleep(20)
    }
    expect(githubOf()).toBe("signed_out")
  } finally {
    abort.abort()
  }
})

// Sign-in issue 08: a device removed from the hub must show "Pair again",
// and must not try the hub on a loop, while the runner threads stay.
test("a removed device shows the console and fails each read", async () => {
  const mac = summary({ title: "On this Mac" })
  const runner = fakeRunner([mac])
  const hubCalls: string[] = []
  const fetch: Fetch = async (input, init) => {
    const url = new URL(input)
    if (!url.pathname.startsWith("/hub")) return runner.fetch(input, init)
    hubCalls.push(url.pathname)
    return Response.json(
      { error: { code: "signin_required", message: "Pair this device." } },
      { status: 401 },
    )
  }
  const list = createThreadList({
    sources: [
      { key: "runner", kind: "runner", baseUrl: RUNNER_BASE },
      { key: "hub", kind: "hub", baseUrl: "http://app.test/hub" },
    ],
    storage: memoryStorage(),
    fetch,
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)

  const snapshot = await until(list, (each) => {
    const hub = each.sources.find((source) => source.config.key === "hub")
    const mine = each.sources.find((source) => source.config.key === "runner")
    return hub?.connection === "refused" && mine?.connection === "open"
  })
  const hub = snapshot.sources.find((source) => source.config.key === "hub")
  expect(hub?.signinRequired).toBe(true)
  expect(hubRefusedDevice(snapshot.sources)).toBe(true)
  expect(snapshot.all.map((thread) => thread.summary.title)).toEqual([
    "On this Mac",
  ])
  // The refusal is the end: no try after it.
  const tries = hubCalls.length
  await Bun.sleep(50)
  expect(hubCalls.length).toBe(tries)
})
