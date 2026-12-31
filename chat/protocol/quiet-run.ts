// The one rule of a quiet run (automations spec 5.7): the agent of an
// automation said that it had nothing to report. The runner raises the seen
// mark with it, the summary names the quiet turn with it, and the run tracker
// writes the history with it, so the three never disagree.

import { isAutomationFrom } from "./session"
import { movesThread } from "./thread"

import type { ResultEvent, RunStartEvent } from "./events"
import type { AutomationQuietEvent, ThreadStartEvent } from "./schema"
import type { UserMessageEvent } from "./session"
import type { Entry } from "./thread"

/** The subtype of a cut turn that the next turn goes on with. */
export const RESUMED_SUBTYPE = "runner_restart_resume"

/** The entries that tell the owner nothing new of the work. */
const NO_NEWS: ReadonlySet<string> = new Set([
  "thread.start",
  "thread.update",
  "task.ended",
  "task.stopped",
  "tasks.ended",
])

type QuietRun = {
  /** The turn that does the work of the run now. */
  turn: string
  /** The reason of the last call of `quiet`, or null. */
  reason: string | null
  /** It asked the owner, the owner wrote in it, or it did not end well. */
  loud: boolean
  ended: boolean
}

/** What the rule keeps of a log. `foldQuiet` gives a new one. */
export type QuietFold = {
  /** The run of a quiet automation that the last turn belongs to, or null. */
  run: QuietRun | null
  /** The `seq` of the last news of that run, or 0. */
  own: number
  /** The `seq` of the last news of anything else, or 0. */
  other: number
  /** The last `seq` that a branch copied (`branchOf`). Unset: no branch. */
  copied?: number
}

/**
 * Whether an entry is one that a branch copied from its first thread. Such an
 * entry is no news and no spend of the branch.
 */
export function isCopied({ copied = 0 }: QuietFold, { seq }: { seq: number }) {
  return seq > 1 && seq <= copied
}

export const EMPTY_QUIET_FOLD: QuietFold = Object.freeze({
  run: null,
  own: 0,
  other: 0,
})

/** The run that starts with the first entry of another turn, or null. */
function startOf(before: QuietRun | null, turn: string, event: Entry["event"]) {
  const fresh: QuietRun = { turn, reason: null, loud: false, ended: false }
  if (event.type !== "user.message") {
    // The answer to a background task that ended has no message, and is new
    // work of the same automation: it needs a `quiet` of its own.
    return before === null ? null : fresh
  }
  const { from } = event as UserMessageEvent
  return from !== undefined && isAutomationFrom(from) && from.quiet === true
    ? fresh
    : null
}

function step(run: QuietRun, event: Entry["event"]): QuietRun {
  switch (event.type) {
    case "automation.quiet":
      return { ...run, reason: (event as AutomationQuietEvent).reason }
    // An ask with an answer counts too: the owner was in the run.
    case "approval":
    case "question":
    case "run.cancel":
    // A message into the turn that runs.
    case "steer":
      return { ...run, loud: true }
    case "result": {
      const { status, subtype } = event as ResultEvent
      if (status === "success") return { ...run, ended: true }
      return status === "deferred" || subtype === RESUMED_SUBTYPE
        ? run
        : { ...run, loud: true }
    }
    default:
      return run
  }
}

/** The fold after one more entry of the log, in `seq` order. */
export function foldQuiet(fold: QuietFold, entry: Entry): QuietFold {
  const { event, turn, seq } = entry
  if (event.type === "thread.start") {
    const copied = (event as ThreadStartEvent).branchOf?.copied
    return copied === undefined ? fold : { ...fold, copied }
  }
  let { run, own, other } = fold
  if (
    turn !== undefined &&
    turn !== run?.turn &&
    (event.type === "user.message" || event.type === "run.start")
  ) {
    // The rest of a turn that a restart cut is the same run.
    const goesOn =
      event.type === "run.start" && (event as RunStartEvent).resumed === true
    if (goesOn) {
      run = run === null ? null : { ...run, turn }
    } else {
      run = startOf(run, turn, event)
      other = Math.max(other, own)
      own = 0
    }
  }
  const isOwn = run !== null && turn === run.turn
  if (run !== null && isOwn) run = step(run, event)
  if (!NO_NEWS.has(event.type)) {
    if (isOwn) own = seq
    else other = seq
  }
  return run === fold.run && own === fold.own && other === fold.other
    ? fold
    : { ...fold, run, own, other }
}

/** Why the last turn had nothing to report, or null when it was not quiet. */
export function quietReason({ run }: QuietFold): string | null {
  return run !== null && run.ended && !run.loud ? run.reason : null
}

/**
 * Whether an entry moves its thread up the list (`lastAt`), with the fold
 * after it. A run that may be quiet leaves the thread in its place until it
 * has news: an ask, a message of the owner, a failure, or an end with no call
 * of `quiet`. So a row does not go up at the start of a run and down again
 * at its quiet end.
 */
function movesUp({ run }: QuietFold, { turn, event }: Entry): boolean {
  if (!movesThread(event)) return false
  if (run === null || turn !== run.turn || run.loud) return true
  return run.ended && run.reason === null
}

/** A place in the list. */
type Place = {
  /** The `at` of the last entry that moved the thread, or null. */
  at: number | null
  /** The last `seq` of a turn that moved the thread, or of a failed restart. */
  turnSeq: number
  /** The `at` from before the archive, while no work came after it. */
  before?: number | null
}

/** The place of a thread, with and without the entries of a quiet run. */
export type PlaceFold = { news: Place; work: Place }

export const EMPTY_PLACE_FOLD: PlaceFold = Object.freeze({
  news: { at: null, turnSeq: 0 },
  work: { at: null, turnSeq: 0 },
})

function placeAfter(place: Place, entry: Entry, moves: boolean): Place {
  const { at, seq, turn, event } = entry
  const { before, ...rest } = place
  if (event.type === "thread.update") {
    // An archive moves the thread, for the order of the Archived view. A
    // thread that leaves the archive with no work in it gets its old place
    // back. A rename or a second archive in between is no work.
    if (event.archived === false) {
      return before === undefined ? place : { ...rest, at: before }
    }
    if (!moves) return place
    const kept =
      before === undefined && event.archived === true ? place.at : before
    return { ...rest, at, ...(kept === undefined ? {} : { before: kept }) }
  }
  if (!moves) return place
  return { at, turnSeq: turn === undefined ? rest.turnSeq : seq }
}

/** The place after one more entry, with the quiet fold after it. */
export function foldPlace(
  { news, work }: PlaceFold,
  quiet: QuietFold,
  entry: Entry,
): PlaceFold {
  // A branch stands where its own start puts it, not where its first thread
  // stood, so it is at the top of the list and does not settle by its age.
  if (isCopied(quiet, entry)) return { news, work }
  const next = placeAfter(work, entry, movesThread(entry.event))
  return {
    news: placeAfter(news, entry, movesUp(quiet, entry)),
    // A failed restart has no turn and keeps the place, but it is a new
    // failure while the thread is `failed`.
    work:
      entry.event.type === "restart.failed"
        ? { ...next, turnSeq: entry.seq }
        : next,
  }
}

/**
 * The `lastAt` and the `newsSeq` of a summary. A thread that fails is news,
 * also when its host stopped in a run that could be quiet.
 */
export function placeOf({ news, work }: PlaceFold, state: string) {
  const { at, turnSeq } = state === "failed" ? work : news
  return { lastAt: at, newsSeq: turnSeq }
}

/**
 * The seen mark after an entry, with the fold after it. A quiet run raises
 * the mark to its end, but only when the owner saw all that came before the
 * run: a mark covers each entry under it, so it would hide the news of an
 * earlier run.
 */
export function seenOfQuiet(fold: QuietFold, seen: number, seq: number) {
  return quietReason(fold) !== null && seen >= fold.other
    ? Math.max(seen, seq)
    : seen
}
