import { afterEach, beforeEach, expect, jest, test } from "bun:test"

import { summary } from "../threads/summaries.fixtures"
import { keepSavedThreads } from "./keep"

import type { ThreadList, ThreadListSnapshot } from "../threads"
import type { SavedThreads } from "./store"

const MINUTE = 60_000

beforeEach(() => {
  Object.assign(globalThis, { document: new EventTarget() })
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
  Reflect.deleteProperty(globalThis, "document")
})

async function pass(ms: number) {
  for (let at = 0; at < ms; at += 500) {
    jest.advanceTimersByTime(500)
    for (let step = 0; step < 50; step++) await Promise.resolve()
  }
}

/** A page with quiet threads, newest first. Each read breaks at the start. */
function page(threadCount = 1) {
  const info = {
    kind: "runner",
    id: "mac",
    name: "mac",
    versions: { min: 1, max: 1 },
  }
  const rows = Array.from({ length: threadCount }, () => summary())
  const listeners = new Set<() => void>()
  // A quiet machine: its list is in step, and changes only by hand.
  const machine = {
    /** The threads whose reads break. */
    broken: new Set(rows.map((row) => row.id)),
    connection: "open",
    rows,
    kept: new Map<string, number>(),
    reads: 0,
    lists: 0,
    changed: () => {
      for (const listener of listeners) listener()
    },
  }
  const threads = {
    snapshot: () =>
      ({
        sources: [
          { config: { key: "mac" }, connection: machine.connection, info },
        ],
        all: machine.rows.map((one) => ({ source: "mac", summary: one })),
      }) as unknown as ThreadListSnapshot,
    heardAt: () => Date.now(),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as ThreadList
  // IndexedDB makes no progress on a fake clock.
  const saved = {
    saveList: async () => {
      machine.lists += 1
    },
    touchList: async () => {},
    heads: async () => machine.kept,
    follows: () => false,
    read: async () => {
      machine.reads += 1
      return null
    },
    save: async (thread: string) => {
      const row = machine.rows.find((one) => one.id === thread)
      machine.kept.set(thread, row?.seq ?? 0)
      return true
    },
  } as unknown as SavedThreads
  const stop = keepSavedThreads({
    saved,
    threads,
    source: "mac",
    stream: (thread) => ({
      async *subscribe() {
        if (!machine.broken.has(thread)) yield { type: "live" }
      },
    }),
  })
  return { machine, stop }
}

test("a thread stays unreadable offline after its connection broke one time", async () => {
  const { machine, stop } = page()
  await pass(20_000)
  expect(machine.kept.size).toBe(0)
  machine.broken.clear()
  await pass(2 * MINUTE)
  expect(machine.kept.size).toBe(1)
  stop()
})

test("a link that drops often downloads a thread that never finishes again and again", async () => {
  const { machine, stop } = page()
  for (let at = 0; at < 60 * MINUTE; at += 20_000) {
    machine.connection = "retrying"
    machine.changed()
    machine.connection = "open"
    machine.changed()
    await pass(20_000)
  }
  // One read each minute is 60.
  expect(machine.reads).toBeWithin(2, 16)
  stop()
})

test("a thread whose connection broke one time waits for hours behind threads that never finish", async () => {
  const { machine, stop } = page(10)
  const [working, ...quiet] = machine.rows
  const healthy = quiet.at(-1)
  if (working === undefined || healthy === undefined) throw new Error("no row")
  // Each one has its first read, which takes 15s.
  await pass(3 * MINUTE)
  machine.broken.delete(healthy.id)
  // The newest thread works, so each minute it has a new entry to read.
  for (let minute = 1; minute <= 70; minute++) {
    const seq = working.seq + minute
    machine.rows = [{ ...working, state: "running", seq }, ...quiet]
    machine.changed()
    await pass(MINUTE)
  }
  expect([...machine.kept.keys()]).toEqual([healthy.id])
  // A thread with no try waits for none of them.
  const fresh = summary()
  machine.rows = [...machine.rows, fresh]
  machine.changed()
  await pass(30_000)
  expect(machine.kept.has(fresh.id)).toBe(true)
  stop()
})

test("a page writes its list each minute for a failed thread that is gone or kept", async () => {
  for (const end of ["archived", "kept by its open view"]) {
    const { machine, stop } = page()
    await pass(20_000)
    if (end === "archived") machine.rows = []
    else for (const row of machine.rows) machine.kept.set(row.id, row.seq)
    machine.changed()
    await pass(10_000)
    const { lists } = machine
    await pass(10 * MINUTE)
    expect(machine.lists - lists).toBe(0)
    stop()
  }
})
