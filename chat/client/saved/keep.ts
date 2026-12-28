// Keeps the saved copy in step while a page is open: the list of the
// machine, and the newest threads of it, so a thread that the owner did not
// open is readable too.
import { primeThreadLog, sleptMs } from "../thread-log"
import { newestRows, type SavedThreads } from "./store"

import type { SessionSource } from "../../protocol"
import type { ThreadList, ThreadRow } from "../threads"

/** How many of the newest threads the device keeps (no server issue 08). */
const NEWEST = 50
/** The list goes to the device at most once in this time. */
const LIST_MS = 5_000
/** A list with no change is marked as in step this often. */
const TOUCH_MS = 60_000
/** A thread that works is read again at most once in this time. */
const WORKING_MS = 60_000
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

/** Starts the writes. They go on for the life of the page. */
export function keepSavedThreads(options: KeepOptions): void {
  const { saved, threads, source, stream } = options
  let timer: ReturnType<typeof setTimeout> | null = null
  let wait = 0
  let filling = false
  /** The `seq` and the time of the last read of each thread. */
  const tried = new Map<string, { seq: number; at: number }>()

  /** The state of the machine while its list is in step, or null. */
  const inStep = () => {
    const state = threads
      .snapshot()
      .sources.find((one) => one.config.key === source)
    return state?.connection === "open" && state.info !== null
      ? { info: state.info }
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
    if (last.seq === row.seq) return false
    return row.state !== "running" || Date.now() - last.at >= WORKING_MS
  }

  /** Reads each of the newest threads that the device does not have whole. */
  async function fill() {
    const heads = await saved.heads()
    for (const { id } of newestRows(rowsOf(), NEWEST)) {
      if (inStep() === null) return
      // The row of now: the reads before this one took time.
      const row = rowsOf().find((one) => one.id === id)
      if (row === undefined || !due(row, heads)) continue
      tried.set(id, { seq: row.seq, at: Date.now() })
      const held = await saved.read(id)
      const log = await primeThreadLog(stream(id), READ_MS, held?.log)
      if (log !== null) await saved.save(id, log, row.lastAt ?? 0)
    }
  }

  async function round() {
    timer = null
    const now = inStep()
    if (now === null) return
    wait = LIST_MS
    await saved.saveList(now.info, rowsOf())
    if (filling) return
    filling = true
    try {
      // One tab reads for all tabs of the device.
      await (navigator.locks === undefined
        ? fill()
        : navigator.locks.request(
            "tiller-saved-fill",
            { ifAvailable: true },
            async (lock) => {
              if (lock !== null) await fill()
            },
          ))
    } finally {
      filling = false
    }
  }

  // After a sleep, the list still says "open" until its stream fails. So a
  // timer that comes late by that much marks nothing as in step.
  const soon = () => {
    if (timer !== null) return
    const due = Date.now() + wait
    timer = setTimeout(() => {
      if (Date.now() - due > sleptMs) {
        timer = null
        soon()
        return
      }
      void round().catch(() => undefined)
    }, wait)
  }
  threads.subscribe(soon)
  soon()
  const touch = () => {
    if (inStep() !== null) void saved.touchList()
  }
  let touchedAt = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - touchedAt <= TOUCH_MS + sleptMs) touch()
    touchedAt = now
  }, TOUCH_MS)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") touch()
  })
}
