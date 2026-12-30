// The local marks of this device (desktop shell spec 5.22): the seen mark of
// each thread, and the snoozes that an older app kept here until they moved to
// the runner (thread sections spec 4.8). The seen mark of a source (protocol 5.16) can lag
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
export const MARKS_KEY = "tiller.threads.marks.v1"

/** A snooze that an older app kept on this device: when it ends. */
export type Snooze = { until: number }

const marksSchema = z.object({
  seen: z.record(z.string(), z.number().int().nonnegative()).catch({}),
  snoozes: z.record(z.string(), z.object({ until: z.number() })).catch({}),
})

export type LocalMarks = {
  /** The seen mark of each thread, by id. */
  readonly seen: Readonly<Record<string, number>>
  /** The snoozes that did not move to their runner yet, by id. */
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

/** The marks less the snooze of a thread that moved to its runner. */
export function withoutSnooze(marks: LocalMarks, thread: string): LocalMarks {
  if (marks.snoozes[thread] === undefined) return marks
  const { [thread]: _moved, ...snoozes } = marks.snoozes
  return { ...marks, snoozes }
}

/** "Snooze until tomorrow": 09:00 of the next day, in the local time zone. */
export function tomorrowMorning(now: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + 1)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}
