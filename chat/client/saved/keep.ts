// Keeps the saved copy in step while a page is open: the list of the
// machine, and the newest threads of it, so a thread that the owner did not
// open is readable too.
import { primeThreadLog } from "../thread-log"
import { newestRows, type SavedThreads } from "./store"

import type { SessionSource } from "../../protocol"
import type { ThreadList, ThreadRow } from "../threads"

/** How many of the newest threads the device keeps (no server issue 08). */
const NEWEST = 50
/** The list goes to the device at most once in this time. */
const LIST_MS = 5_000
/** A list with no change is marked as in step this often. */
const TOUCH_MS = 60_000
/** A thread that works, or a read that failed, waits this long for the next. */
const AGAIN_MS = 60_000
/**
 * Each failure of a read doubles its wait, up to this. A link that is too slow
 * gets one such read in about two minutes (`failedAt`), so `NEWEST` threads
 * take 100 minutes. With a shorter wait the first ones take each turn.
 */
const MOST_AGAIN_MS = 2 * 60 * 60_000
/** The most time that one read of a thread takes. */
const READ_MS = 15_000

export type KeepOptions = {
  saved: SavedThreads
  threads: ThreadList
  /** The key of the source of the machine in the list. */
  source: string
  /** The stream of a thread. */
  stream: (thread: string) => SessionSource
}

/** Starts the writes. They go on until the stop that it returns runs. */
export function keepSavedThreads(options: KeepOptions): () => void {
  const { saved, threads, source, stream } = options
  let timer: ReturnType<typeof setTimeout> | null = null
  let wait = 0
  let filling = false
  let stopped = false
  /**
   * The `seq` and the time of the last read of each thread, and how many reads
   * of that `seq` failed one after the other.
   */
  const tried = new Map<string, { seq: number; at: number; fails: number }>()
  /**
   * The start of the last read that failed. All threads share the link, so no
   * other failed one starts within `AGAIN_MS` of it.
   */
  let failedAt = Number.NEGATIVE_INFINITY

  /**
   * The machine while its list is in step, or null. `at` is the time of its
   * last byte: a page that slept, or a machine that lost its power, can look
   * in step for a while, and the time of now would then be wrong.
   */
  const inStep = () => {
    if (stopped) return null
    const state = threads
      .snapshot()
      .sources.find((one) => one.config.key === source)
    const at = threads.heardAt(source)
    return state?.connection === "open" && state.info !== null && at !== null
      ? { info: state.info, at }
      : null
  }
  const rowsOf = () =>
    threads
      .snapshot()
      .all.filter((thread) => thread.source === source)
      .map((thread) => thread.summary)

  const due = (row: ThreadRow, heads: ReadonlyMap<string, number>) => {
    if (row.seq === 0 || heads.get(row.id) === row.seq) return false
    if (saved.follows(row.id)) return false
    const last = tried.get(row.id)
    if (last === undefined) return true
    const now = Date.now()
    const waited = now - last.at
    // A connection that broke gave no copy. A quiet thread gets no new `seq`,
    // so without another read it stays unreadable while the machine is off.
    if (last.seq === row.seq) {
      const wait = Math.min(AGAIN_MS * 2 ** (last.fails - 1), MOST_AGAIN_MS)
      return last.fails > 0 && waited >= wait && now - failedAt >= AGAIN_MS
    }
    return row.state !== "running" || waited >= AGAIN_MS
  }

  /** Starts a round when a read that failed is due again. */
  async function retry() {
    const failed = [...tried].filter(([, { fails }]) => fails > 0)
    if (failed.length === 0 || filling || inStep() === null) return
    const heads = await saved.heads()
    if (heads === null) return
    const rows = rowsOf()
    for (const [id] of failed) {
      const row = rows.find((one) => one.id === id)
      // The thread is gone, or an open view kept its copy.
      if (row === undefined || heads.get(id) === row.seq) tried.delete(id)
    }
    const again = newestRows(rows, NEWEST).some(
      (row) => (tried.get(row.id)?.fails ?? 0) > 0 && due(row, heads),
    )
    if (again && !stopped) soon()
  }

  /** Reads each of the newest threads that the device does not have whole. */
  async function fill() {
    const heads = await saved.heads()
    if (heads === null) return
    for (const { id } of newestRows(rowsOf(), NEWEST)) {
      if (inStep() === null) return
      // The row of now: the reads before this one took time.
      const row = rowsOf().find((one) => one.id === id)
      if (row === undefined || !due(row, heads)) continue
      const at = Date.now()
      const last = tried.get(id)
      const fails = last?.seq === row.seq ? last.fails : 0
      const read = { seq: row.seq, at, fails }
      tried.set(id, read)
      const held = await saved.read(id)
      const log = await primeThreadLog(stream(id), READ_MS, held?.log)
      if (log === null) {
        read.fails += 1
        failedAt = at
        continue
      }
      read.fails = 0
      // A device that keeps nothing now would only cost the machine reads.
      if (!(await saved.save(id, log, { at, usedAt: row.lastAt ?? 0 }))) return
    }
  }

  async function round() {
    timer = null
    const now = inStep()
    if (now === null) return
    wait = LIST_MS
    await saved.saveList(now.info, rowsOf(), now.at)
    if (filling) return
    filling = true
    try {
      // One tab reads for all tabs of the device.
      await (navigator.locks === undefined
        ? fill()
        : navigator.locks.request(
            // Each machine has its own, so a slow one holds back no other.
            `tiller-saved-fill ${source}`,
            { ifAvailable: true },
            async (lock) => {
              if (lock !== null) await fill()
            },
          ))
    } finally {
      filling = false
    }
  }

  const soon = () => {
    timer ??= setTimeout(() => void round().catch(() => undefined), wait)
  }
  const touch = () => {
    const now = inStep()
    if (now !== null) void saved.touchList(now.at)
  }
  let wasOpen = false
  const unsubscribe = threads.subscribe(() => {
    const open = inStep() !== null
    // The list fell out of step: its last byte is the time to keep.
    const at = threads.heardAt(source)
    if (wasOpen && !open && at !== null) void saved.touchList(at)
    // The machine came back, maybe on a better link: the waits start again.
    if (!wasOpen && open) {
      for (const last of tried.values()) last.fails = Math.min(last.fails, 1)
    }
    wasOpen = open
    soon()
  })
  soon()
  const touching = setInterval(() => {
    touch()
    // A quiet machine changes nothing in the list, so no round starts by itself.
    void retry().catch(() => undefined)
  }, TOUCH_MS)
  const hide = () => {
    if (document.visibilityState === "hidden") touch()
  }
  document.addEventListener("visibilitychange", hide)
  return () => {
    stopped = true
    unsubscribe()
    if (timer !== null) clearTimeout(timer)
    clearInterval(touching)
    document.removeEventListener("visibilitychange", hide)
  }
}
