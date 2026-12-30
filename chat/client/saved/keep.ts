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
  /** The `seq`, the time and the end of the last read of each thread. */
  const tried = new Map<string, { seq: number; at: number; failed: boolean }>()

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
    const waited = Date.now() - last.at >= AGAIN_MS
    // A connection that broke gave no copy. A quiet thread gets no new `seq`,
    // so without another read it stays unreadable while the machine is off.
    if (last.seq === row.seq) return last.failed && waited
    return row.state !== "running" || waited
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
      const read = { seq: row.seq, at, failed: false }
      tried.set(id, read)
      const held = await saved.read(id)
      const log = await primeThreadLog(stream(id), READ_MS, held?.log)
      if (log === null) {
        read.failed = true
        continue
      }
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
    wasOpen = open
    soon()
  })
  soon()
  const touching = setInterval(() => {
    touch()
    // A quiet machine changes nothing in the list, so no round starts by itself.
    if ([...tried.values()].some(({ failed }) => failed)) soon()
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
