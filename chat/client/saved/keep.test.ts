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

/** A page with quiet threads, whose reads break until `broken` is false. */
function page(threadCount = 1) {
  const info = {
    kind: "runner",
    id: "mac",
    name: "mac",
    versions: { min: 1, max: 1 },
  }
  const row = summary()
  const listeners = new Set<() => void>()
  // A quiet machine: its list is in step, and changes only by hand.
  const machine = {
    broken: true,
    connection: "open",
    rows: [row, ...Array.from({ length: threadCount - 1 }, () => summary())],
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
      machine.kept.set(thread, row.seq)
      return true
    },
  } as unknown as SavedThreads
  const stop = keepSavedThreads({
    saved,
    threads,
    source: "mac",
    stream: () => ({
      async *subscribe() {
        if (!machine.broken) yield { type: "live" }
      },
    }),
  })
  return { machine, row, stop }
}

test("a thread stays unreadable offline after its connection broke one time", async () => {
  const { machine, row, stop } = page()
  await pass(20_000)
  expect(machine.kept.size).toBe(0)
  machine.broken = false
  await pass(130_000)
  expect([...machine.kept.keys()]).toEqual([row.id])
  stop()
})

test("a thread that a slow link never finishes is downloaded again each minute", async () => {
  const { machine, row, stop } = page()
  const readsIn = async (ms: number) => {
    const before = machine.reads
    await pass(ms)
    return machine.reads - before
  }
  // The wait doubles from a minute: 60 reads in the first hour without it.
  expect(await readsIn(60 * MINUTE)).toBeWithin(5, 8)
  // It stays at two hours.
  expect(await readsIn(20 * 60 * MINUTE)).toBeWithin(9, 12)
  // The machine comes back: its thread does not wait for hours.
  machine.connection = "retrying"
  machine.changed()
  machine.connection = "open"
  machine.changed()
  expect(await readsIn(10 * MINUTE)).toBeWithin(3, 5)
  // A new entry starts the waits again too.
  machine.rows = [{ ...row, seq: row.seq + 1 }]
  machine.changed()
  expect(await readsIn(10 * MINUTE)).toBeWithin(3, 5)
  stop()
})

test("fifty threads that a slow link never finishes keep it busy all the time", async () => {
  const { machine, stop } = page(50)
  // Each one has its first read, which takes 15s.
  await pass(13 * MINUTE)
  expect(machine.reads).toBeWithin(50, 52)
  await pass(60 * MINUTE)
  expect(machine.reads).toBeWithin(70, 90)
  // The link is good again: the next round reads all that are due.
  machine.broken = false
  await pass(130 * MINUTE)
  expect(machine.kept.size).toBe(50)
  stop()
})

test("a page writes its list each minute for a failed thread that is gone or kept", async () => {
  for (const end of ["archived", "kept by its open view"]) {
    const { machine, row, stop } = page()
    await pass(20_000)
    if (end === "archived") machine.rows = []
    else machine.kept.set(row.id, row.seq)
    machine.changed()
    await pass(10_000)
    const { lists } = machine
    await pass(10 * MINUTE)
    expect(machine.lists - lists).toBe(0)
    stop()
  }
})
