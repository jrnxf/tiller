import { expect, jest, test } from "bun:test"

import { summary } from "../threads/summaries.fixtures"
import { keepSavedThreads } from "./keep"

import type { ThreadList, ThreadListSnapshot } from "../threads"
import type { SavedThreads } from "./store"

test("a thread stays unreadable offline after its connection broke one time", async () => {
  const row = summary()
  const info = {
    kind: "runner",
    id: "mac",
    name: "mac",
    versions: { min: 1, max: 1 },
  }
  // A quiet machine: its list is in step, and never changes again.
  const threads = {
    snapshot: () =>
      ({
        sources: [{ config: { key: "mac" }, connection: "open", info }],
        all: [{ source: "mac", summary: row }],
      }) as unknown as ThreadListSnapshot,
    heardAt: () => Date.now(),
    subscribe: () => () => undefined,
  } as unknown as ThreadList
  // IndexedDB makes no progress on a fake clock.
  const kept: string[] = []
  const saved = {
    saveList: async () => {},
    touchList: async () => {},
    heads: async () => new Map(),
    follows: () => false,
    read: async () => null,
    save: async (thread: string) => {
      kept.push(thread)
      return true
    },
  } as unknown as SavedThreads
  let broken = true
  Object.assign(globalThis, { document: new EventTarget() })
  jest.useFakeTimers()
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += 500) {
      jest.advanceTimersByTime(500)
      for (let step = 0; step < 50; step++) await Promise.resolve()
    }
  }
  const stop = keepSavedThreads({
    saved,
    threads,
    source: "mac",
    stream: () => ({
      async *subscribe() {
        if (!broken) yield { type: "live" }
      },
    }),
  })
  try {
    await pass(20_000)
    expect(kept).toEqual([])
    broken = false
    await pass(130_000)
    expect(kept).toEqual([row.id])
  } finally {
    stop()
    jest.useRealTimers()
    Reflect.deleteProperty(globalThis, "document")
  }
})
