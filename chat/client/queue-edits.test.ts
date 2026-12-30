import { expect, test } from "bun:test"

import { queueEditStore, type QueueEdit } from "./queue-edits"
import { memoryStorage } from "./threads"

const soon = (ms = 5) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The locks of the browser: one holder of a name, the next in order. */
function locksOf(): Pick<LockManager, "request"> {
  const last = new Map<string, Promise<unknown>>()
  const request = async (
    name: string,
    { signal }: { signal: AbortSignal },
    work: () => Promise<unknown>,
  ) => {
    const before = last.get(name)
    const mine = (async () => {
      await before
      signal.throwIfAborted()
      return work()
    })()
    last.set(
      name,
      mine.catch(() => undefined),
    )
    return mine
  }
  return { request } as unknown as Pick<LockManager, "request">
}

const edit: QueueEdit = {
  message: { id: "m", text: "second message" },
  command: { type: "queue.remove", id: "c", thread: "t", queued: "m" },
}

// The thread was open in two tabs, and the answer to the pencil came late. The
// message came to the field of the other tab, and mine stayed empty.
test("a lost answer put my message in another tab", async () => {
  const storage = memoryStorage()
  const locks = locksOf()
  const got: string[] = []
  let on = false
  let asked = 0
  const tab = (name: string) => {
    const store = queueEditStore(storage, locks, 10)
    const page = new AbortController()
    let lost = 0
    const done = () =>
      store.take(edit, {
        signal: page.signal,
        ask: async () => {
          asked += 1
          return on ? null : "lost"
        },
        onLost: () => (lost += 1),
        onSign: () => () => undefined,
        onAnswer: () => got.push(name),
      })
    return { store, page, done, lost: () => lost }
  }

  const [a, b] = [tab("a"), tab("b")]
  expect(a.store.keep(edit)).toBe(true)
  const both = [a.done(), b.done()]
  while (a.lost() < 3) await soon()
  // It says so once, because a browser can stop the tab that asks.
  expect(b.lost()).toBe(1)
  on = true
  await Promise.all(both)
  expect(got).toEqual(["a"])
  expect(b.store.of("t")).toEqual([])

  // The tab that asked is gone, so the other one gets the message.
  on = false
  const [c, d] = [tab("c"), tab("d")]
  c.store.keep(edit)
  const next = [c.done(), d.done()]
  while (c.lost() === 0) await soon()
  c.page.abort()
  on = true
  await Promise.all(next)
  expect(got).toEqual(["a", "d"])
  expect(asked).toBeGreaterThan(4)
})

// Each answer of a slow machine came after the time for it, so my message
// never came back.
test("a slow answer never counted", async () => {
  const store = queueEditStore(memoryStorage(), null, 10)
  store.keep(edit)
  const got: unknown[] = []
  await store.take<string>(edit, {
    signal: new AbortController().signal,
    ask: async () => {
      await soon(15)
      return "slow"
    },
    onLost: () => undefined,
    onSign: () => () => undefined,
    onAnswer: (answer) => got.push(answer),
  })
  expect(got).toEqual(["slow"])
})
