// The local marks of this device (desktop shell spec 5.22): the seen mark of
// each thread and the snooze of each Mac thread. The wire has no snooze, so
// the core keeps it here. The seen mark of a source (protocol 5.16) can lag
// or be missing, so the core keeps a local seen mark too, as a fallback,
// and takes the larger. Both sit behind a storage port that the app gives:
// `localStorage` in the window, a store of the phone later.
import { z } from "zod"

/**
 * Where the marks live. Sync, as `localStorage` is. A port that throws (a
 * private window, a full disk) loses the marks of this session only.
 */
export type StoragePort = {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** A storage port in memory, for tests and for a device with no store. */
export function memoryStorage(): StoragePort {
  const values = new Map<string, string>()
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value)
    },
  }
}

/** The key of the marks in the storage port. */
export const MARKS_KEY = "agents.threads.marks.v1"

/**
 * A snooze: until when, and the last `seq` of the thread when the owner
 * snoozed it, so a new turn after it ends the snooze.
 */
export type Snooze = {
  until: number
  seq: number
  /** What the thread showed then. A snooze of an older app has none. */
  at?: SnoozeMark
}

type SnoozeMark = {
  state: string
  /** The turn that ran or waited, else the last one that ended. */
  turn: string | null
  lastAt: number
}

const marksSchema = z.object({
  seen: z.record(z.string(), z.number().int().nonnegative()).catch({}),
  snoozes: z
    .record(
      z.string(),
      z.object({
        until: z.number(),
        seq: z.number().int().nonnegative(),
        at: z
          .object({
            state: z.string(),
            turn: z.string().nullable(),
            lastAt: z.number(),
          })
          .optional(),
      }),
    )
    .catch({}),
})

export type LocalMarks = {
  /** The seen mark of each thread, by id. */
  readonly seen: Readonly<Record<string, number>>
  /** The snooze of each Mac thread, by id. */
  readonly snoozes: Readonly<Record<string, Snooze>>
}

export const NO_MARKS: LocalMarks = { seen: {}, snoozes: {} }

/**
 * The marks in the port: none when it holds junk, and null when it holds
 * nothing or throws.
 */
function storedMarks(storage: StoragePort): LocalMarks | null {
  let text: string | null = null
  try {
    text = storage.get(MARKS_KEY)
  } catch {
    return null
  }
  if (text === null) return null
  try {
    const parsed = marksSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : NO_MARKS
  } catch {
    return NO_MARKS
  }
}

/** The marks in the port, or none when it holds none or holds junk. */
export function readMarks(storage: StoragePort): LocalMarks {
  return storedMarks(storage) ?? NO_MARKS
}

/**
 * The marks of the port again, before a write: another tab or window may
 * have written them since. The larger seen mark of each thread wins, and
 * the snoozes are those of the port. A port that throws or holds nothing
 * (as after a failed write) keeps the marks of this session.
 */
export function freshMarks(
  storage: StoragePort,
  session: LocalMarks,
): LocalMarks {
  const stored = storedMarks(storage)
  if (stored === null) return session
  const seen: Record<string, number> = { ...stored.seen }
  for (const [id, seq] of Object.entries(session.seen)) {
    seen[id] = Math.max(seen[id] ?? 0, seq)
  }
  return { seen, snoozes: stored.snoozes }
}

export function writeMarks(storage: StoragePort, marks: LocalMarks): void {
  try {
    storage.set(MARKS_KEY, JSON.stringify(marks))
  } catch {
    // The marks stay in memory for this session.
  }
}

/** The marks with a seen mark for a thread. The mark only grows. */
export function withSeen(
  marks: LocalMarks,
  thread: string,
  seq: number,
): LocalMarks {
  if ((marks.seen[thread] ?? 0) >= seq) return marks
  return { ...marks, seen: { ...marks.seen, [thread]: seq } }
}

/** The marks with a snooze, less each snooze whose time has passed. */
export function withSnooze(
  marks: LocalMarks,
  thread: string,
  snooze: Snooze | null,
  now: number,
): LocalMarks {
  const snoozes: Record<string, Snooze> = {}
  for (const [id, held] of Object.entries(marks.snoozes)) {
    if (id !== thread && held.until > now) snoozes[id] = held
  }
  if (snooze !== null) snoozes[thread] = snooze
  return { ...marks, snoozes }
}

/**
 * Whether a snooze holds now: until its time. A new turn ends it too (spec
 * 5.17), and `snoozeEndedBy` says when a summary shows one.
 */
export function snoozeHolds(
  snooze: Snooze | null | undefined,
  now: number,
): boolean {
  return snooze != null && snooze.until > now
}

type SnoozeInput = {
  seq: number
  workSeq?: number
  state: string
  turn?: string
  lastAt?: number | null
  lastResult?: { turn: string | null; quiet?: boolean } | null
}

function turnOf({ turn, lastResult }: SnoozeInput): string | null {
  return turn ?? lastResult?.turn ?? null
}

/** The snooze of a thread from its summary now. */
export function snoozeOf(summary: SnoozeInput, until: number): Snooze {
  return {
    until,
    seq: summary.seq,
    at: {
      state: summary.state,
      turn: turnOf(summary),
      lastAt: summary.lastAt ?? 0,
    },
  }
}

/**
 * Whether a summary shows a new turn after a snooze, which ends it (spec
 * 5.17). A rename or a new model also moves the `seq` with no turn, so a
 * live frame ends a snooze only when it shows the thread running. A frame
 * of the catch-up after a reconnect ends it at any `seq` past the snooze:
 * the app may have missed the frame of the running turn, and sees the
 * thread wait again. The line of a reminder is no turn, so `workSeq` counts.
 *
 * A quiet run of an automation is no news, so it leaves the snooze. A run
 * that may be quiet has not moved the thread (`lastAt`) while it runs, and
 * its first news can come in a frame that is not `running`: another turn, or
 * a thread that now waits or failed.
 */
export function snoozeEndedBy(
  snooze: Snooze,
  summary: SnoozeInput,
  catchUp: boolean,
): boolean {
  if ((summary.workSeq ?? summary.seq) <= snooze.seq) return false
  const { at } = snooze
  const { state } = summary
  if (at === undefined) return catchUp || state === "running"
  const quiet = state === "idle" && summary.lastResult?.quiet === true
  if (state === "running" || (quiet && catchUp)) {
    return (summary.lastAt ?? 0) > at.lastAt
  }
  if (quiet) return false
  return (
    catchUp ||
    at.state === "running" ||
    turnOf(summary) !== at.turn ||
    (state !== "idle" && state !== at.state)
  )
}

/** "Snooze until tomorrow": 09:00 of the next day, in the local time zone. */
export function tomorrowMorning(now: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + 1)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}
