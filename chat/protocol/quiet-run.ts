// The one rule of a turn whose end is no news. A quiet run (automations spec
// 5.7): the agent of an automation said that it had nothing to report. A card
// turn (more drivers spec 5.5): it opened only for the card of a sub-agent,
// which still works. The runner raises the seen mark with the rule, the
// summary names the turn with it, and the run tracker writes the history of a
// quiet run with it, so they never disagree.

import { isAutomationFrom } from "./session"
import { movesThread } from "./thread"

import type { ResultEvent, RunStartEvent, StepStartEvent } from "./events"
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

/** The id of the step of a line that the runner writes into a turn. */
export function runnerLineId(turn: string, about: string, count: number) {
  return `${turn}:${about}:runner:${count}`
}

/** Whether a step is a line that the runner wrote, by the id of its call. */
export function isRunnerLineId(toolUseId: string): boolean {
  return /:runner:\d+$/.test(toolUseId)
}

/**
 * The id of a call of an agent, as the thread keeps it. An agent can send the
 * id of a runner line, and the page would then hide the call, so such an id
 * gets an end of its own. Two ids stay two.
 */
export function agentCallId(toolUseId: string): string {
  return /:runner:\d+(?::agent)*$/.test(toolUseId)
    ? `${toolUseId}:agent`
    : toolUseId
}

function isRunnerLine({ kind, toolUseId }: StepStartEvent): boolean {
  return kind === "tool" && isRunnerLineId(toolUseId)
}

type QuietRun = {
  /** The turn that does the work of the run now. */
  turn: string
  /** The turn opened for the card of a sub-agent. No automation started it. */
  card: boolean
  /** A card came in it. A card turn with none holds a line for the owner. */
  asked: boolean
  /** The run from before a card turn, which its silent end gives back. */
  before: QuietRun | null
  /** The reason of the last call of `quiet`, or null. */
  reason: string | null
  /**
   * The owner wrote in it or stopped it, or it did not end well. An
   * automation asked the owner. The main agent worked in a card turn.
   */
  loud: boolean
  ended: boolean
}

/** What the rule keeps of a log. `foldQuiet` gives a new one. */
export type QuietFold = {
  /** The quiet run or the card turn that the last turn belongs to, or null. */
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
export function isCopied(
  { copied = 0 }: Pick<QuietFold, "copied">,
  { seq }: { seq: number },
) {
  return seq > 1 && seq <= copied
}

/** The last `seq` that a branch copied, or 0 for a thread that is none. */
export function copiedOf(entries: readonly Pick<Entry, "event">[]): number {
  const start = entries[0]?.event
  return start?.type === "thread.start"
    ? ((start as ThreadStartEvent).branchOf?.copied ?? 0)
    : 0
}

export const EMPTY_QUIET_FOLD: QuietFold = Object.freeze({
  run: null,
  own: 0,
  other: 0,
})

function isSilent(run: QuietRun): boolean {
  return run.card && run.asked && run.ended && !run.loud
}

/** The last run that did the work: a silent card turn is as if it never was. */
function workOf(run: QuietRun | null): QuietRun | null {
  if (run === null || !run.card) return run
  return isSilent(run) ? run.before : null
}

/** The run that starts with the first entry of another turn, or null. */
function startOf(before: QuietRun | null, turn: string, event: Entry["event"]) {
  const fresh: QuietRun = {
    turn,
    card: false,
    asked: false,
    before: null,
    reason: null,
    loud: false,
    ended: false,
  }
  if (event.type !== "user.message") {
    if ((event as RunStartEvent).origin === "approval") {
      return { ...fresh, card: true, before: workOf(before) }
    }
    // The answer to a background task that ended has no message, and is new
    // work of the same automation: it needs a `quiet` of its own.
    return workOf(before) === null ? null : fresh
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
    // An ask with an answer counts too: the owner was in the run. The card
    // of a sub-agent is all that a card turn is for.
    case "approval":
      return run.card ? { ...run, asked: true } : { ...run, loud: true }
    // The message starts the run of an automation, and joins a card turn.
    case "user.message":
      return run.card ? { ...run, loud: true } : run
    // The main agent works. A line of the runner is no work.
    case "step.start":
      return run.card && !isRunnerLine(event as StepStartEvent)
        ? { ...run, loud: true }
        : run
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
  // The copy of a branch ended. A run of the first thread is not the run
  // before the first own turn of the branch.
  if (fold.copied !== undefined && seq > fold.copied) fold = EMPTY_QUIET_FOLD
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
      // The main agent goes on after a restart: that is no card turn.
      run = run === null || run.card ? null : { ...run, turn }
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

/** Why a run had nothing to report, or null when it was not quiet. */
function reasonOf(run: QuietRun | null): string | null {
  return run !== null && !run.card && run.ended && !run.loud ? run.reason : null
}

/** Why the last turn had nothing to report, or null when it was not quiet. */
export function quietReason({ run }: QuietFold): string | null {
  return reasonOf(run)
}

/** The last turn that ended a quiet run, also with a silent turn after it. */
export function quietTurn({ run }: QuietFold): string | null {
  const work = workOf(run)
  return reasonOf(work) === null ? null : (work?.turn ?? null)
}

/**
 * The turn opened only for the card of a sub-agent, and ended well. The
 * sub-agent still works, so the end tells the owner nothing, and each fact
 * about the thread stays as it was before the turn (`summaryFacts`). A turn
 * with no card holds a line that the owner did not see: it is no such turn.
 */
export function endsSilently({ run }: QuietFold): boolean {
  return run !== null && isSilent(run)
}

/** The turns of a log that ended silently (`endsSilently`). */
export function silentTurns(entries: Iterable<Entry>): Set<string> {
  const silent = new Set<string>()
  let fold = EMPTY_QUIET_FOLD
  for (const entry of entries) {
    fold = foldQuiet(fold, entry)
    if (entry.turn === undefined || entry.turn !== fold.run?.turn) continue
    if (endsSilently(fold)) silent.add(entry.turn)
    else silent.delete(entry.turn)
  }
  return silent
}

/**
 * Whether an entry moves its thread up the list (`lastAt`), with the fold
 * after it. A run that may be quiet leaves the thread in its place until it
 * has news: an ask, a message of the owner, a failure, or an end with no call
 * of `quiet`. So a row does not go up at the start of a run and down again
 * at its quiet end. Only its card moves the thread in a card turn, or the end
 * of one that had no card.
 */
function movesUp({ run }: QuietFold, { turn, event }: Entry): boolean {
  if (!movesThread(event)) return false
  if (run === null || turn !== run.turn || run.loud) return true
  if (run.card) return event.type === "approval" || (run.ended && !run.asked)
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

/** The place of a thread, without and with the entries of a quiet run. */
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
  const moves = movesUp(quiet, entry)
  const { run } = quiet
  const inCard = run?.card === true && run.turn === entry.turn
  const next = placeAfter(
    work,
    entry,
    inCard ? moves : movesThread(entry.event),
  )
  return {
    news: placeAfter(news, entry, moves),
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
 * The seen mark after an entry, with the fold after it. A quiet run and a
 * silent card turn raise the mark to their end, but only when the owner saw
 * all that came before the run: a mark covers each entry under it, so it
 * would hide the news of an earlier run.
 */
export function seenOfQuiet(fold: QuietFold, seen: number, seq: number) {
  return (quietReason(fold) !== null || endsSilently(fold)) &&
    seen >= fold.other
    ? Math.max(seen, seq)
    : seen
}
