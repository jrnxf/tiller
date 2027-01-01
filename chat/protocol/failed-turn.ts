// The rule of a failed turn (thread screens spec 5.8), and the one fold of
// the events of a turn into the facts that the rule reads. The runner sets
// the state `failed` with it, the owner label derives that state from it for
// a source that does not set it, and the thread view shows the failed line
// of each turn with it. One fold, so the three never disagree.

import type {
  ApprovalUpdateEvent,
  RateLimitSampleEvent,
  ResultEvent,
} from "./events"

/**
 * The subtypes of a turn that a restart of the runner cut, and that did not
 * fail: it waits for the owner, the next turn continues it, or the owner
 * stopped it (thread screens spec 5.9).
 */
const CUT_TURN_NOT_FAILED: ReadonlySet<string> = new Set([
  "runner_restart_approval",
  "runner_restart_limit",
  "runner_restart_setting",
  "runner_restart_resume",
  "runner_restart_cancel",
])

/** How the last turn of a thread ended: its `result` and the facts of its turn. */
export type TurnEndFacts = {
  status: ResultEvent["status"]
  subtype: string
  /** The turn has a `run.cancel`: the owner stopped it, or "Send now" cut it. */
  cancelled: boolean
  /** The last answer of the owner to a card of the turn is a deny. */
  denied: boolean
  /** A usage limit stopped the turn (`limit` of `TurnFold`). */
  limited: boolean
}

/**
 * Whether a turn failed: its `result` has the status `error`, and the owner
 * did not stop it, did not deny its card, no limit stopped it, and no cut
 * turn that did not fail ended it.
 */
export function turnFailed(end: TurnEndFacts): boolean {
  return (
    end.status === "error" &&
    !CUT_TURN_NOT_FAILED.has(end.subtype) &&
    !end.cancelled &&
    !end.denied &&
    !end.limited
  )
}

// --- The fold of a turn ------------------------------------------------------

/**
 * What the fold keeps of the newest `result` of a turn: only what the rule
 * reads. The runner keeps one fold per turn for the life of a thread, so the
 * text and the errors of the `result` stay out of it.
 */
export type TurnResult = Pick<ResultEvent, "status" | "subtype">

/** What the events of one turn say about its end, folded one event at a time. */
export type TurnFold = {
  /** The newest `result` of the turn. Null while the turn has none. */
  result: TurnResult | null
  /** The turn has a `run.cancel`. */
  cancelled: boolean
  /**
   * The last approve or deny of the owner to a card of the turn, with the
   * id of the card. A card that the end of the turn closed (`cancelled`) or
   * that the agent did not use (`not_used`) changes nothing.
   */
  answer: { approval: string; state: "approved" | "denied" } | null
  /**
   * The limit that stopped the turn: the last `rate_limit.sample` with the
   * status `rejected` before the first `result`. Null after a `success`: a
   * turn can use the last of a window and still finish its work.
   */
  limit: RateLimitSampleEvent | null
}

/** The fold of a turn with no event yet. */
export const EMPTY_TURN_FOLD: TurnFold = Object.freeze({
  result: null,
  cancelled: false,
  answer: null,
  limit: null,
})

/**
 * One step of the fold: the fold of a turn after one more of its events, in
 * the order of the log. The first `result` ends the turn: a limit sample
 * after it does not stop the turn, also when the result is `deferred`. A
 * `success` drops the limit: nothing stopped that turn. A turn that failed before its stop or its deny (`failedFirst`) loses both. It
 * returns the same fold for an event that changes nothing.
 */
export function foldTurnEvent(
  fold: TurnFold,
  event: { type: string },
): TurnFold {
  switch (event.type) {
    case "result": {
      const { status, subtype, failedFirst } = event as ResultEvent
      const ended = {
        ...fold,
        result: { status, subtype },
        limit: status === "success" ? null : fold.limit,
      }
      return failedFirst === true
        ? { ...ended, cancelled: false, answer: null }
        : ended
    }
    case "run.cancel":
      return fold.cancelled ? fold : { ...fold, cancelled: true }
    case "rate_limit.sample": {
      const sample = event as RateLimitSampleEvent
      return sample.status === "rejected" && fold.result === null
        ? { ...fold, limit: sample }
        : fold
    }
    case "approval.update": {
      const { id, state } = event as ApprovalUpdateEvent
      return state === "approved" || state === "denied"
        ? { ...fold, answer: { approval: id, state } }
        : fold
    }
    default:
      return fold
  }
}

/** The fold of the events of one turn, in order. */
export function foldTurn(events: Iterable<{ type: string }>): TurnFold {
  let fold = EMPTY_TURN_FOLD
  for (const event of events) fold = foldTurnEvent(fold, event)
  return fold
}

/** The facts of the end of a turn, or null while it has no `result`. */
export function turnEndFacts(fold: TurnFold): TurnEndFacts | null {
  if (fold.result === null) return null
  return {
    status: fold.result.status,
    subtype: fold.result.subtype,
    cancelled: fold.cancelled,
    denied: fold.answer?.state === "denied",
    limited: fold.limit !== null,
  }
}

// --- The turn ends of a thread -----------------------------------------------

/** One entry of a log, as each reader of a log holds it. */
type TurnEntry = { turn?: string | null; event: { type: string } }

/** The fold of each turn of a thread, kept up to date one entry at a time. */
export type ThreadTurnEnds = {
  /** The fold of each turn with an entry. */
  turns: Map<string, TurnFold>
  /** The newest turn: the turn of the last entry that started a turn. */
  newest: string | null
  /** The place of each turn in the log: 0 for the first turn, and so on. */
  order: Map<string, number>
  /**
   * The newest turn with a `result`. A late `result` of an older turn does
   * not take its place: a stop commits its `run.cancel` before the
   * `result`, and a turn that starts or fails in the gap is newer.
   */
  lastEnded: string | null
}

export function emptyTurnEnds(): ThreadTurnEnds {
  return { turns: new Map(), newest: null, order: new Map(), lastEnded: null }
}

/**
 * Adds one entry of the log, in order. An entry with no turn changes
 * nothing. It changes `ends` in place: the runner keeps one for the life of
 * a thread, and a copy of the map at each entry would cost a copy of each
 * turn.
 */
export function noteTurnEntry(ends: ThreadTurnEnds, entry: TurnEntry): void {
  const { turn, event } = entry
  if (turn === undefined || turn === null) return
  const fold = ends.turns.get(turn)
  if (fold === undefined) {
    ends.newest = turn
    ends.order.set(turn, ends.order.size)
  }
  ends.turns.set(turn, foldTurnEvent(fold ?? EMPTY_TURN_FOLD, event))
  if (event.type !== "result") return
  const last = ends.lastEnded === null ? -1 : ends.order.get(ends.lastEnded)
  if ((ends.order.get(turn) ?? 0) >= (last ?? -1)) ends.lastEnded = turn
}

/** The turn ends of the entries of a log, in order. */
export function turnEndsOf(entries: Iterable<TurnEntry>): ThreadTurnEnds {
  const ends = emptyTurnEnds()
  for (const entry of entries) noteTurnEntry(ends, entry)
  return ends
}

/**
 * The fold of the last turn that ended: the newest turn with a `result`.
 * Null when no turn ended, and when the newest turn has no `result` yet: a
 * stop commits its `run.cancel` before the `result`, and the `result` of an
 * older turn does not speak for a newer one.
 */
export function lastTurnEnd(ends: ThreadTurnEnds): TurnFold | null {
  if (ends.lastEnded === null) return null
  const newest = ends.newest === null ? undefined : ends.turns.get(ends.newest)
  if (newest?.result === null) return null
  return ends.turns.get(ends.lastEnded) ?? null
}

/** Whether the last turn of a thread failed, by the rule of `turnFailed`. */
export function lastTurnFailed(ends: ThreadTurnEnds): boolean {
  const end = lastTurnEnd(ends)
  const facts = end === null ? null : turnEndFacts(end)
  return facts !== null && turnFailed(facts)
}
