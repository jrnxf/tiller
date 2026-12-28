// The move of a kept log for the log of a page. Pure: no IndexedDB, so the
// store only writes what this says. The rules are those of the copy of the
// hub (`chat/protocol/copy.ts`): an entry goes in only right after the last
// one, a repeat changes nothing, and a kept log that differs goes.
import {
  followEntries,
  lastSeq,
  nextBatch,
  parseCursor,
  type CopyLog,
  type Entry,
} from "../../protocol"
import { entryOf, type ThreadLog } from "../thread-log"

/** What the device holds of a log: the entries after `after`, up to `last`. */
export type KeptLog = {
  /** The id of the log. */
  log: string
  after: number
  last: number
}

export type LogMove = {
  kept: KeptLog
  /** The kept entries go first: they are of another log, or leave a gap. */
  replace: boolean
  /** The entries to write, in `seq` order. */
  put: readonly Entry[]
}

/**
 * What the device writes to follow the log of a page, or null when the page
 * has no entry yet, or when no whole copy is possible (an entry over the
 * limit of a batch).
 *
 * `newest` is the last kept entry. The page sends it again, so an entry that
 * differs at that place shows that the kept log is wrong.
 */
export function followPage(
  thread: string,
  held: KeptLog | null,
  newest: Entry | null,
  page: ThreadLog,
): LogMove | null {
  const at = page.cursor === null ? null : parseCursor(page.cursor)
  const first = page.entries[0]
  const end = page.entries.at(-1)
  if (at === null || first === undefined || end === undefined) return null
  const whole = () =>
    move(thread, { id: at.log, after: first.seq - 1, entries: [] }, page, true)
  if (held === null || newest === null || held.log !== at.log) return whole()
  // The page starts after the end of the kept log: a gap that the device
  // cannot fill. The page has the newer part.
  if (first.seq > held.last + 1) return whole()
  // The page of another tab is behind, with nothing next to the kept log.
  if (end.seq < held.after) return { kept: held, replace: false, put: [] }
  const next = move(
    thread,
    { id: held.log, after: held.last - 1, entries: [newest] },
    page,
    false,
  )
  if (next === "differs") return whole()
  if (next === null) return null
  // The turns that the owner loaded before the tail.
  const before = page.entries.filter((entry) => entry.seq <= held.after)
  return {
    kept: { ...next.kept, after: Math.min(held.after, first.seq - 1) },
    replace: false,
    put: [...before.map(entryOf), ...next.put],
  }
}

function move(
  thread: string,
  from: CopyLog,
  page: ThreadLog,
  replace: true,
): LogMove | null
function move(
  thread: string,
  from: CopyLog,
  page: ThreadLog,
  replace: false,
): LogMove | "differs" | null
function move(
  thread: string,
  from: CopyLog,
  page: ThreadLog,
  replace: boolean,
): LogMove | "differs" | null {
  const start = lastSeq(from) - from.entries.length
  const source: CopyLog = {
    id: from.id,
    after: start,
    entries: page.entries.filter((entry) => entry.seq > start).map(entryOf),
  }
  const put: Entry[] = []
  let copy: CopyLog = from
  // A device reads a thread only from the machine that owns it, so the owner
  // rule of the hub always holds here.
  const line = { runner: thread, owner: thread }
  for (let after = start; ; after = lastSeq(copy)) {
    const batch = nextBatch(thread, source, after)
    if (batch === null) break
    const step = followEntries(copy, batch, line)
    if (step.kind === "refused" || step.copy === null) return null
    if (step.dropped) return replace ? null : "differs"
    if (step.added.length === 0 && after !== start) return null
    put.push(...step.added)
    // The rules need only the last entry of the copy for the next batch.
    const last = step.copy.entries.at(-1)
    if (last === undefined) return null
    copy = { id: from.id, after: last.seq - 1, entries: [last] }
  }
  const last = lastSeq(copy)
  return { kept: { log: from.id, after: from.after ?? 0, last }, replace, put }
}
