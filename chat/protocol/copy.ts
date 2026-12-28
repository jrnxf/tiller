// The rules by which the copy of the hub follows the log of a runner (thread
// protocol spec 5.7). Pure functions: no I/O and no clock. The hub calls
// `followIndex` and `followEntries` for each frame that comes up the line,
// stores the copy that they give back and sends their reply. The runner
// calls `nextBatch` for each `want` and `ack`, and for new entries. The
// rules are the same over any transport (question 7.1).
//
// A copy never leads (rule 4). When the copy and the log differ, the hub
// drops the copy of that thread and takes the log from 1.
//
// The saved copy of a device (`chat/client/saved/`) follows by the same
// rules. It holds a tail of the log, as the page reads one (`CopyLog`).
import {
  frameBytes,
  type HubFrame,
  type IndexThread,
  type LineEntries,
  MAX_BATCH_BYTES,
  MAX_BATCH_ENTRIES,
} from "./line"
import { type Entry, firstGap, type Log } from "./thread"

import type { Refusal } from "./commands"

/** The codes of the refusals of the copy. */
export const COPY_REFUSAL = {
  /** The runner of the line does not own the thread. */
  notOwner: "copy_not_owner",
  /** The batch has more entries or more bytes than a batch may have. */
  tooLarge: "copy_batch_too_large",
  /** The entries of the batch are not one after another. */
  notInOrder: "copy_batch_not_in_order",
  /** The seen mark is larger than the hub can store. */
  seenTooLarge: "copy_seen_too_large",
  /** The `seq` of an entry or a state is larger than the hub can store. */
  seqTooLarge: "copy_seq_too_large",
  /** The `at` of an entry is not a whole number of ms that the hub can store. */
  badTime: "copy_entry_time_invalid",
  /** The log id, or the `turn` or the `type` of an entry, holds U+0000, which a text column refuses. */
  badText: "copy_entry_text_invalid",
} as const

/**
 * Who sends and who owns. `runner` is the runner of the line. `owner` is the
 * runner that owns the thread, as the hub knows it, or null when the hub
 * knows no owner for the thread.
 */
export type CopyLine = { runner: string; owner: string | null }

/**
 * The result of a frame for the copy of one thread.
 * - followed: `copy` is the new copy, or null when the hub holds none.
 *   `added` holds the entries that the copy took, in order. `dropped` says
 *   that the hub dropped the copy that it held. `reply` holds the frames to
 *   send down the line.
 * - refused: the copy stays as it was. The hub stores nothing.
 */
export type CopyMove =
  | {
      kind: "followed"
      copy: CopyLog | null
      added: readonly Entry[]
      dropped: boolean
      reply: readonly HubFrame[]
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
 * The move of the copy of a thread for its line in an `index` frame. The hub
 * asks for what it does not have. A log with another id, or one that is
 * shorter than the copy, means that the runner built its log again: the hub
 * drops the copy and asks from the beginning.
 */
export function followIndex(
  copy: Log | null,
  item: IndexThread,
  line: CopyLine,
): CopyMove {
  const refusal = refuseOwner(line)
  if (refusal) return { kind: "refused", copy, reason: refusal }
  const thread = item.thread
  if (copy === null) {
    return followed(null, [], false, [want(thread, 0)])
  }
  if (copy.id !== item.log || item.seq < lastSeq(copy)) {
    return followed({ id: item.log, entries: [] }, [], true, [want(thread, 0)])
  }
  if (item.seq > lastSeq(copy)) {
    return followed(copy, [], false, [want(thread, lastSeq(copy))])
  }
  return followed(copy, [], false, [ack(thread, copy)])
}

/**
 * The move of the copy of a thread for an `entries` frame.
 * - The copy stores an entry only when its `seq` is one more than the last
 *   `seq` of the copy, with the same log id. Else the hub asks again with
 *   `want`.
 * - An entry that the copy holds already is ignored when it is equal. When
 *   it differs, or when the log id differs, the hub drops the copy and takes
 *   the log from 1.
 * - The hub takes entries only from the runner that owns the thread, and
 *   only in a batch within the limits.
 */
export function followEntries(
  copy: CopyLog | null,
  frame: LineEntries,
  line: CopyLine,
): CopyMove {
  const refusal = refuseOwner(line) ?? refuseBatch(frame)
  if (refusal) return { kind: "refused", copy, reason: refusal }
  if (copy === null || copy.id !== frame.log) {
    const move = take({ id: frame.log, entries: [] }, frame)
    return { ...move, dropped: copy !== null }
  }
  return take(copy, frame)
}

/**
 * The next `entries` frame of a log: the entries after `after`, in order,
 * cut at `MAX_BATCH_ENTRIES` entries and `MAX_BATCH_BYTES` bytes. Null when
 * the log has no entry after `after`. The first entry always goes in, so a
 * batch moves the copy on. An entry that alone passes the byte limit makes a
 * batch that the hub refuses: the size limit of an entry (question 7.4)
 * must keep it under.
 *
 * The runner asks for a batch only from a `seq` that the hub gave. When a
 * line opens, the runner does not know what the last line carried, so it
 * pushes nothing until the first `want` or `ack` of the thread names the
 * `seq` of the copy. A push from the `seq` that the runner sent on the last
 * line sends batches that the copy cannot take, and each one brings a `want`
 * that sends the rest of the log again.
 */
export function nextBatch(
  thread: string,
  log: CopyLog,
  after: number,
): LineEntries | null {
  // A log has no gap, so the entry `seq` is at the index `seq - 1`, less the
  // entries before a tail.
  const from = Math.max(0, after - (log.after ?? 0))
  const rest = log.entries.slice(from, from + MAX_BATCH_ENTRIES)
  if (rest.length === 0) return null
  const empty: LineEntries = {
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

function take(copy: CopyLog, frame: LineEntries): Followed {
  const { thread, entries } = frame
  const last = lastSeq(copy)
  const first = entries[0]
  if (first === undefined)
    return followed(copy, [], false, [want(thread, last)])
  if (first.seq > last + 1)
    return followed(copy, [], false, [want(thread, last)])
  const before = copy.after ?? 0
  for (const entry of entries) {
    if (entry.seq > last) break
    // A tail says nothing of an entry before it.
    if (entry.seq <= before) continue
    if (!same(copy.entries[entry.seq - before - 1], entry)) {
      // The copy holds another entry at this place, so it is wrong. Take
      // the log again from 1: this batch, when it starts there.
      const move = take({ id: copy.id, entries: [] }, frame)
      return { ...move, dropped: true }
    }
  }
  const added = entries.filter((entry) => entry.seq > last)
  const next =
    added.length === 0
      ? copy
      : { ...copy, entries: [...copy.entries, ...added] }
  return followed(next, added, false, [ack(thread, next)])
}

function refuseOwner(line: CopyLine): Refusal | null {
  if (line.owner === line.runner) return null
  return {
    code: COPY_REFUSAL.notOwner,
    message: "The runner of this line does not own the thread.",
  }
}

// The size is of the frame as `JSON.stringify` writes it again, not of the
// bytes that came on the wire. The two differ only in white space and in
// the escapes of the text.
function refuseBatch(frame: LineEntries): Refusal | null {
  if (
    frame.entries.length > MAX_BATCH_ENTRIES ||
    frameBytes(frame) > MAX_BATCH_BYTES
  ) {
    return {
      code: COPY_REFUSAL.tooLarge,
      message: `A batch has at most ${MAX_BATCH_ENTRIES} entries and ${MAX_BATCH_BYTES} bytes.`,
    }
  }
  const first = frame.entries[0]
  if (first && firstGap(frame.entries, first.seq - 1) !== null) {
    return {
      code: COPY_REFUSAL.notInOrder,
      message: "The entries of a batch come one after another.",
    }
  }
  return null
}

function followed(
  copy: CopyLog | null,
  added: readonly Entry[],
  dropped: boolean,
  reply: readonly HubFrame[],
): Followed {
  return { kind: "followed", copy, added, dropped, reply }
}

function want(thread: string, seq: number): HubFrame {
  return { type: "want", thread, seq }
}

function ack(thread: string, copy: Log): HubFrame {
  return { type: "ack", thread, log: copy.id, seq: lastSeq(copy) }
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
