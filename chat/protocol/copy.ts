// The rules by which the saved copy of a device (`chat/client/saved/`) follows
// the log of a runner. Pure functions: no I/O and no clock. `nextBatch` cuts
// the log that the page read into batches, and `followEntries` moves the copy
// for each one.
//
// A copy never leads (rule 4). When the copy and the log differ, the device
// drops the copy of that thread and takes the log again. The copy holds a
// tail of the log, as the page reads one (`CopyLog`).
import { type Entry, firstGap, type Log } from "./thread"

import type { Refusal } from "./commands"

/** The most entries in one batch. */
export const MAX_BATCH_ENTRIES = 500

/** The most bytes of one batch, as UTF-8 JSON. */
export const MAX_BATCH_BYTES = 1_000_000

/** Entries of one log, one after another. */
export type EntryBatch = {
  type: "entries"
  thread: string
  log: string
  entries: readonly Entry[]
}

/** The size of a value in bytes, as UTF-8 JSON. */
export function frameBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

/** The codes of the refusals of the copy. */
export const COPY_REFUSAL = {
  /** The batch has more entries or more bytes than a batch may have. */
  tooLarge: "copy_batch_too_large",
  /** The entries of the batch are not one after another. */
  notInOrder: "copy_batch_not_in_order",
} as const

/**
 * The result of a batch for the copy of one thread.
 * - followed: `copy` is the new copy. `added` holds the entries that the copy
 *   took, in order. `dropped` says that the copy that it held is gone.
 * - refused: the copy stays as it was. The device stores nothing.
 */
export type CopyMove =
  | {
      kind: "followed"
      copy: CopyLog
      added: readonly Entry[]
      dropped: boolean
    }
  | { kind: "refused"; copy: CopyLog | null; reason: Refusal }

type Followed = Extract<CopyMove, { kind: "followed" }>

/**
 * A log, or a tail of one. `after` is the `seq` before the first entry of
 * the tail. A log from its start leaves it out.
 */
export type CopyLog = Log & { after?: number }

/**
 * The last `seq` of a copy or a log. With no entry, it is the place that the
 * next entry follows: 0, or the `after` of a tail.
 */
export function lastSeq(log: CopyLog | null): number {
  return log?.entries.at(-1)?.seq ?? log?.after ?? 0
}

/**
 * The move of the copy of a thread for a batch.
 * - The copy takes an entry only when its `seq` is one more than the last
 *   `seq` of the copy, with the same log id. Else it takes nothing.
 * - An entry that the copy holds already is ignored when it is equal. When
 *   it differs, or when the log id differs, the copy that it held goes.
 * - The copy takes only a batch within the limits.
 */
export function followEntries(
  copy: CopyLog | null,
  batch: EntryBatch,
  // The saved copy of the client still gives its owner here.
  _line?: { runner: string; owner: string },
): CopyMove {
  const refusal = refuseBatch(batch)
  if (refusal) return { kind: "refused", copy, reason: refusal }
  if (copy === null || copy.id !== batch.log) {
    const move = take({ id: batch.log, entries: [] }, batch)
    return { ...move, dropped: copy !== null }
  }
  return take(copy, batch)
}

/**
 * The next batch of a log: the entries after `after`, in order, cut at
 * `MAX_BATCH_ENTRIES` entries and `MAX_BATCH_BYTES` bytes. Null when the log
 * has no entry after `after`. The first entry always goes in, so a batch
 * moves the copy on. An entry that alone passes the byte limit makes a batch
 * that `followEntries` refuses: the size limit of an entry must keep it
 * under.
 */
export function nextBatch(
  thread: string,
  log: CopyLog,
  after: number,
): EntryBatch | null {
  // A log has no gap, so the entry `seq` is at the index `seq - 1`, less the
  // entries before a tail.
  const from = Math.max(0, after - (log.after ?? 0))
  const rest = log.entries.slice(from, from + MAX_BATCH_ENTRIES)
  if (rest.length === 0) return null
  const empty: EntryBatch = {
    type: "entries",
    thread,
    log: log.id,
    entries: [],
  }
  let bytes = frameBytes(empty)
  let count = 0
  for (const entry of rest) {
    // Each entry after the first adds a comma.
    bytes += frameBytes(entry) + (count > 0 ? 1 : 0)
    if (count > 0 && bytes > MAX_BATCH_BYTES) break
    count++
  }
  return { ...empty, entries: rest.slice(0, count) }
}

function take(copy: CopyLog, batch: EntryBatch): Followed {
  const { entries } = batch
  const last = lastSeq(copy)
  const first = entries[0]
  if (first === undefined || first.seq > last + 1) {
    return followed(copy, [])
  }
  const before = copy.after ?? 0
  for (const entry of entries) {
    if (entry.seq > last) break
    // A tail says nothing of an entry before it.
    if (entry.seq <= before) continue
    if (!same(copy.entries[entry.seq - before - 1], entry)) {
      // The copy holds another entry at this place, so it is wrong. Take
      // the log again from 1: this batch, when it starts there.
      const move = take({ id: copy.id, entries: [] }, batch)
      return { ...move, dropped: true }
    }
  }
  const added = entries.filter((entry) => entry.seq > last)
  const next =
    added.length === 0
      ? copy
      : { ...copy, entries: [...copy.entries, ...added] }
  return followed(next, added)
}

function refuseBatch(batch: EntryBatch): Refusal | null {
  if (
    batch.entries.length > MAX_BATCH_ENTRIES ||
    frameBytes(batch) > MAX_BATCH_BYTES
  ) {
    return {
      code: COPY_REFUSAL.tooLarge,
      message: `A batch has at most ${MAX_BATCH_ENTRIES} entries and ${MAX_BATCH_BYTES} bytes.`,
    }
  }
  const first = batch.entries[0]
  if (first && firstGap(batch.entries, first.seq - 1) !== null) {
    return {
      code: COPY_REFUSAL.notInOrder,
      message: "The entries of a batch come one after another.",
    }
  }
  return null
}

function followed(copy: CopyLog, added: readonly Entry[]): Followed {
  return { kind: "followed", copy, added, dropped: false }
}

// Two JSON values are the same when they hold the same data. The order of
// the keys of an object does not count.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object") return false
  if (a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false
    return a.length === b.length && a.every((v, i) => same(v, b[i]))
  }
  const pairsA = Object.entries(a)
  const pairsB = new Map(Object.entries(b))
  if (pairsA.length !== pairsB.size) return false
  return pairsA.every(
    ([key, value]) => pairsB.has(key) && same(value, pairsB.get(key)),
  )
}
