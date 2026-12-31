import { afterEach, expect, test } from "bun:test"

import { PROTOCOL_VERSION } from "../../protocol"
import { createCommandGate, rowCommandKey } from "./answers"
import { memoryStorage } from "./marks"
import { needsYouGroups } from "./needs-you"
import {
  createThreadList,
  type ThreadList,
  type ThreadListSnapshot,
} from "./store"
import { fixtureThreads, NOW, RUNNER_ID, summary } from "./summaries.fixtures"
import { TAIL_CAP } from "./tails"

import type { ThreadRow } from "./gaps"
import type { Fetch } from "./wire"

const MINUTE = 60_000
const RUNNER_BASE = "http://app.test/runner"

/**
 * A runner with a list stream and a thread stream for each thread. A thread
 * stream gives the approval of its thread, then `live`, and stays open. The
 * runner counts the open thread streams.
 */
function fakeRunner(threads: readonly ThreadRow[]) {
  const encoder = new TextEncoder()
  const rows = new Map(threads.map((row) => [row.id, row]))
  const lists = new Set<ReadableStreamDefaultController<Uint8Array>>()
  /** The open thread streams, by thread. */
  const tails = new Map<string, number>()
  const reads: string[] = []
  let n = 0

  const frame = (row: ThreadRow) => {
    n += 1
    return `event: thread\nid: start:${n}\ndata: ${JSON.stringify({ summary: row })}\n\n`
  }
  const approval = (thread: string) =>
    `event: approval\nid: c:1\ndata: ${JSON.stringify({
      type: "approval",
      id: `approval-${thread}`,
      step: 1,
      toolName: "pr.open",
      toolUseId: "use-1",
      input: {},
      reason: null,
      question: "Wants to run pr.open",
      effect: "",
      fields: [],
      body: null,
      calls: 1,
      state: "pending",
      seq: 1,
      loggedAt: NOW,
      turnId: "turn-1",
    })}\n\n`

  const stream = (
    signal: AbortSignal | null | undefined,
    text: string,
    onOpen: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
    onClose: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
  ) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(text))
          onOpen(controller)
          signal?.addEventListener("abort", () => onClose(controller), {
            once: true,
          })
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )

  const fetch: Fetch = async (input, init) => {
    const url = new URL(input)
    const path = url.pathname.replace("/runner", "")
    if (path === "/v1/info") {
      return Response.json({
        kind: "runner",
        id: RUNNER_ID,
        name: "Mac",
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      })
    }
    if (path === "/v1/threads") {
      return Response.json({ threads: [...rows.values()], next: null })
    }
    if (path === "/v1/threads/events") {
      const text = `${[...rows.values()].map(frame).join("")}event: live\ndata: {}\n\n`
      return stream(
        init?.signal,
        text,
        (c) => lists.add(c),
        (c) => lists.delete(c),
      )
    }
    const match = /^\/v1\/threads\/([^/]+)\/events$/.exec(path)
    if (match !== null) {
      const thread = decodeURIComponent(match[1] ?? "")
      reads.push(`${thread}?${url.searchParams.toString()}`)
      tails.set(thread, (tails.get(thread) ?? 0) + 1)
      return stream(
        init?.signal,
        `${approval(thread)}event: live\ndata: {}\n\n`,
        () => undefined,
        () => {
          const left = (tails.get(thread) ?? 1) - 1
          if (left === 0) tails.delete(thread)
          else tails.set(thread, left)
        },
      )
    }
    return Response.json(
      { code: "not_found", message: "No path." },
      { status: 404 },
    )
  }

  return {
    fetch,
    reads,
    /** The threads with an open thread stream. */
    tails: () => new Set(tails.keys()),
    put(row: ThreadRow) {
      rows.set(row.id, row)
      for (const list of lists) list.enqueue(encoder.encode(frame(row)))
    },
  }
}

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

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

/** Waits until `holds` is true, for a state that no listener reports. */
async function eventually(holds: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (holds()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  expect(holds()).toBe(true)
}

async function liveList(threads: readonly ThreadRow[]) {
  const runner = fakeRunner(threads)
  const list = createThreadList({
    sources: [{ key: "runner", baseUrl: RUNNER_BASE }],
    storage: memoryStorage(),
    fetch: runner.fetch,
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  await until(list, (snapshot) =>
    snapshot.sources.every((source) => source.connection === "open"),
  )
  return { list, runner }
}

/** 8 waiting threads, the newest first. */
function waitingThreads(): ThreadRow[] {
  return Array.from({ length: 8 }, (_, i) =>
    summary({
      title: `Waiting ${i}`,
      state: "waiting",
      needsYou: true,
      lastAt: NOW - (i + 1) * MINUTE,
    }),
  )
}

const same = (a: ReadonlySet<string>, b: readonly string[]) =>
  a.size === b.length && b.every((id) => a.has(id))

// Bug: a browser opens 6 connections to one origin over HTTP/1.1, so a
// sixth thread stream blocks the list stream and the commands.
test("more than 5 tail streams open at once", async () => {
  const threads = waitingThreads()
  const ids = threads.map((row) => row.id)
  const { list, runner } = await liveList(threads)

  await eventually(() => same(runner.tails(), ids.slice(0, TAIL_CAP)))
  expect(list.tails()).toEqual(new Set(ids.slice(0, TAIL_CAP)))

  // A scroll to the oldest row opens its stream and closes one out of view.
  list.setInView([ids[7] ?? ""])
  await eventually(() =>
    same(runner.tails(), [...ids.slice(0, 4), ids[7] ?? ""]),
  )

  // An open thread has the stream of its page: 4 tails, none for it.
  list.setInView([])
  list.setOpenThread(ids[0] ?? null)
  await eventually(() => same(runner.tails(), ids.slice(1, 5)))
  // The read sends no cursor, so a runner with no tail read gives the log.
  expect(runner.reads.every((read) => read.endsWith("?tail=0"))).toBe(true)
})

// Bug: an archived open thread has its page stream but no row, so 5 tails
// and the page stream block the list stream in a browser.
test("an open thread that the list hides takes no place", async () => {
  const archived = summary({ title: "Archived", archived: true })
  const threads = waitingThreads()
  const ids = threads.map((row) => row.id)
  const { list, runner } = await liveList([archived, ...threads])
  await eventually(() => same(runner.tails(), ids.slice(0, TAIL_CAP)))

  list.setOpenThread(archived.id)
  await eventually(() => same(runner.tails(), ids.slice(0, TAIL_CAP - 1)))
})

// Bug: opening a waiting thread closed its tail stream at once, so the row
// showed the label of its summary until the page gave its card.
test("a row keeps its card while its thread moves to the page stream", async () => {
  const row = summary({ state: "waiting", needsYou: true })
  const { list, runner } = await liveList([row])
  const card = await until(list, (s) => s.openCards.has(row.id))
  const shown = card.openCards.get(row.id)

  list.setOpenThread(row.id)
  await eventually(() => runner.tails().size === 0)
  expect(list.snapshot().openCards.get(row.id)).toEqual(shown)
})

// Bug: a thread that moved on kept a stream, and its row kept a card that
// was answered.
test("a stream stays open for a thread that no longer waits", async () => {
  const row = summary({ state: "waiting", needsYou: true })
  const { list, runner } = await liveList([row])

  const card = await until(list, (s) => s.openCards.has(row.id))
  expect(card.openCards.get(row.id)?.id).toBe(`approval-${row.id}`)

  runner.put({ ...row, state: "running", needsYou: false, seq: row.seq + 1 })
  await until(list, (s) => !s.openCards.has(row.id))
  await eventually(() => runner.tails().size === 0)
  expect(list.tails().size).toBe(0)
})

// Bug: a double click on a choice sent two answers of one question.
test("a question is answered twice from a double click", async () => {
  const gate = createCommandGate()
  const choice = (label: string) =>
    rowCommandKey("t1", {
      type: "question.answer",
      question: "q1",
      answer: { answers: [{ labels: [label] }] },
    })
  const now = choice("Run it now")
  const later = choice("Wait for tonight")
  let sent = 0
  let receipt = () => undefined as void
  const send = () => {
    sent += 1
    return new Promise<void>((resolve) => {
      receipt = resolve
    })
  }
  const first = gate.once(now, send)
  expect(gate.once(now, send)).toBeNull()
  expect(gate.once(later, send)).toBeNull()
  expect(sent).toBe(1)
  receipt()
  await first
  expect(gate.once(now, send)).not.toBeNull()
  expect(sent).toBe(2)
})

// Bug: the filter showed a set of rows other than the one the count line
// counts.
test("the filter count differs from the count line", async () => {
  const { list } = await liveList(fixtureThreads())
  const snapshot = list.snapshot()
  const groups = needsYouGroups(snapshot.groups, snapshot.needsYou)
  const rows = groups.flatMap((group) => group.threads)
  expect(rows.length).toBe(snapshot.counts.needYou)
  expect(new Set(rows.map((thread) => thread.summary.id))).toEqual(
    new Set(snapshot.needsYou),
  )
})
