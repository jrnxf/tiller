// What became of a run (automations spec 5.4 and 5.11): whether the core took
// its command, when it started, what it asks the owner, how its turn ended,
// and which note it left for the next run (spec 5.8). All of it is in the
// store of the runner, so one check at any time gives the whole state, also
// after a crash.
import {
  foldTurn,
  type Entry,
  type Receipt,
  type Refusal,
  RESUMED_SUBTYPE,
  type ResultEvent,
  turnEndFacts,
} from "@jrnxf/tiller/chat/protocol"

import {
  asksOf,
  waitedUntil,
  type RunAsks,
} from "../../shared/automations/asks"
import {
  CATCH_UP_MS,
  LATE_AFTER_MS,
  lateWords,
} from "../../shared/automations/late"
import { automationUrl, missedPush } from "../../shared/automations/push"
import {
  endOfTurns,
  noteOf,
  type RunEnd,
  type TurnEnd,
} from "../../shared/automations/run-end"
import { detailOf } from "../../shared/automations/text"
import { PUSH_TEXT } from "../../shared/notify/push-text"
import { goesOnIn } from "./act"
import { tell, threadUrl, type Work } from "./work"

import type { AutomationRecord } from "../../shared/automations/record"
import type { RunState } from "../../shared/automations/run"
import type { AutomationRunRow } from "../store/automation-runs"

/** The owner hears again of an ask with no answer after this long. */
const ASK_AGAIN_MS = 24 * 3_600_000

const FAILURE = {
  neverStarted: {
    code: "never_started",
    message: "The message left the queue of the thread, so the run never ran.",
  },
  threadGone: {
    code: "thread_gone",
    message: "The thread was deleted before the run ended.",
  },
} satisfies Record<string, Refusal>

/** Where a run is. */
export type Tracked = Exclude<RunState, "held">

/**
 * Brings the row of a run up to date with its command and its thread.
 * `receipt` is what the core just answered: it keeps none of a command to a
 * thread that it does not hold.
 */
export function trackRun(
  work: Work,
  run: string,
  receipt: Receipt | null = null,
): Tracked {
  const row = work.store.automationRuns.get(run)
  if (row === null || row.thread === null) return "ended"
  if (row.sends?.type === "reminder.post") return trackLine(work, row, receipt)
  if (row.outcome !== null && row.outcome !== "waits") return "ended"
  return (
    (row.sends === null ? null : trackSend(work, row, receipt)) ??
    trackTurns(work, row, row.thread)
  )
}

/** A reminder is over from the start. Only its line can still be on its way. */
function trackLine(
  work: Work,
  { id, thread, automationId }: AutomationRunRow,
  given: Receipt | null,
): "ended" {
  const receipt =
    given ?? (thread === null ? null : work.store.receipt(thread, id))
  if (receipt === null) return "ended"
  if (receipt.state === "refused") {
    console.error(
      `The line of the reminder ${id} was refused: ${receipt.reason.code}`,
    )
  }
  return endLine(work, { id, automationId }, receipt.state !== "refused")
}

/**
 * The line of a reminder landed, or never will. A push that no device gets
 * waits for this, and only then does the history say that it reached nobody.
 */
function endLine(
  work: Work,
  { id, automationId }: Pick<AutomationRunRow, "id" | "automationId">,
  landed: boolean,
): "ended" {
  work.store.automationRuns.set(id, {
    sends: null,
    ...(landed ? {} : { thread: null }),
  })
  if (!landed) work.changed.push(automationId)
  work.reminders.push(id)
  return "ended"
}

/** The state of a run whose command the core may not have, or null. */
function trackSend(
  work: Work,
  row: AutomationRunRow,
  given: Receipt | null,
): Tracked | null {
  const { store, now } = work
  const { id, sends } = row
  if (sends === null) return null
  const receipt = given ?? store.receipt(sends.thread, id)
  if (receipt?.state === "accepted") {
    takeSend(work, row)
    return null
  }
  if (receipt?.state === "refused") {
    return failRun(work, row, receipt.reason)
  }
  if (work.isSending(id) || !isTooLate(row, now)) return "works"
  const waited = now.getTime() - row.dueAt.getTime()

  // A crash came between the row and the start, and the runner stayed off.
  // The run becomes a missed due time.
  store.automationRuns.set(id, {
    outcome: "missed",
    reason: "runner_away",
    sends: null,
    thread: null,
  })
  store.automationEvents.missRun(id)
  work.changed.push(row.automationId)
  const automation = store.automations.get(row.automationId)
  if (automation !== null) {
    tell(work, automation, {
      kind: "missed",
      automation: automation.id,
      push: missedPush(automation, missedWords(waited)),
    })
  }
  return "ended"
}

/**
 * Whether a run that did not start yet is too old to start (spec 5.5). The
 * line of a reminder never is.
 */
export const isTooLate = (
  { dueAt, sends }: Pick<AutomationRunRow, "dueAt" | "sends">,
  now: Date,
): boolean =>
  sends?.type !== "reminder.post" &&
  now.getTime() - dueAt.getTime() >= CATCH_UP_MS

/** Why a due time of `late` ms ago started no run. */
export const missedWords = (late: number) =>
  `It was due ${lateWords(late)} ago, while this computer was off or asleep.`

/** The core took the command of a run, so nothing sends it again. */
export function takeSend(work: Work, { id, ...row }: AutomationRunRow): void {
  const { sends, automationId } = row
  const { automationRuns, automations } = work.store
  automationRuns.set(id, { sends: null })
  if (sends?.type !== "thread.create") return
  // The next run goes on in this thread. The owner can have changed the
  // automation since: then it stays as they left it.
  const automation = automations.get(automationId)
  if (
    automation !== null &&
    automation.result !== "new_thread" &&
    automation.provider === sends.provider &&
    Bun.deepEquals(automation.place ?? {}, sends.place) &&
    goesOnIn(work.store, automation) === null
  ) {
    automations.set(automationId, { thread: sends.thread })
    work.changed.push(automationId)
  }
}

function trackTurns(
  work: Work,
  row: AutomationRunRow,
  thread: string,
): Tracked {
  const { store, now } = work
  const { id, dueAt } = row
  // A delete of the thread takes its log too, so only the row says how long
  // the run waited on the owner.
  if (store.thread(thread) === null) {
    const waited =
      row.waitsSince === null
        ? row.waitedMs
        : (row.waitedMs ?? 0) +
          Math.max(0, now.getTime() - row.waitsSince.getTime())
    return failRun(work, row, FAILURE.threadGone, waited)
  }

  let { turn } = row
  if (turn === null) {
    // The queue first: it is short, and the read of a long log is not. One
    // transaction moves a message from the queue to the log.
    const queue = store.queue(thread)?.queued ?? []
    if (queue.some((draft) => draft.id === id)) return "works"
    const message = store.runLog.message(thread, id)
    // Such as a message that the owner took out of the queue. It used
    // nothing, so it has no start.
    if (message === null) return failRun(work, row, FAILURE.neverStarted)
    turn = message.turn
    // The clock can have changed between the two times.
    const at = Math.min(Math.max(message.at, dueAt.getTime()), now.getTime())
    const late = at - dueAt.getTime()
    store.automationRuns.set(id, {
      turn,
      startedAt: new Date(at),
      lateMs: late > LATE_AFTER_MS ? late : null,
    })
    work.changed.push(row.automationId)
  }

  const { entries, end } = readTurns(work, thread, turn)
  const asks = asksOf(entries)
  if (end === null) return setAsk(work, row, thread, asks)
  // Only here: a run ends once, and before its automation starts the next
  // one. So the note of an older run never goes over a newer one.
  const note = noteOf(entries, row.automationId, now)
  if (note !== null) store.automations.setNote(row.automationId, note)
  return endRun(work, row, { ...end, waitedMs: waitedUntil(asks, now) }, true)
}

/**
 * The entries of the turns of a run, from its first one, and how its work
 * ended. The end is null while the work goes on.
 */
function readTurns(
  { store }: Work,
  thread: string,
  first: string,
): { entries: Entry[]; end: TurnEnd | null } {
  const all: Entry[] = []
  let turn = first
  for (;;) {
    const entries = store.runLog.turn(thread, turn)
    all.push(...entries)
    const facts = turnEndFacts(foldTurn(entries.map(({ event }) => event)))
    const last = entries.findLast(({ event }) => event.type === "result")
    if (facts === null || last === undefined || facts.status === "deferred") {
      return { entries: all, end: null }
    }
    const result = last.event as ResultEvent
    if (facts.subtype !== RESUMED_SUBTYPE) {
      return { entries: all, end: endOfTurns(all, facts, result) }
    }
    // A restart of the runner cut the turn, and another one goes on with it.
    const next = store.runLog.resumed(thread, last.seq)
    if (next === null) return { entries: all, end: null }
    turn = next
  }
}

/** Writes what a run waits on, and tells the owner of a new ask. */
function setAsk(
  work: Work,
  { id, automationId, outcome, waitsSince, detail, toldAt }: AutomationRunRow,
  thread: string,
  { open, waitedMs }: RunAsks,
): Tracked {
  const { store, now, changed } = work
  if (open === null) {
    if (outcome === null) return "works"
    store.automationRuns.set(id, {
      outcome: null,
      detail: null,
      waitsSince: null,
      toldAt: null,
      waitedMs,
    })
    changed.push(automationId)
    return "works"
  }
  // Two asks can come in one millisecond, so the words count too.
  const words = detailOf(open.words)
  const same =
    waitsSince?.getTime() === open.since.getTime() && detail === words
  // The clock can go back, and a time to come must not keep the owner from
  // hearing of it.
  const told = Math.abs(now.getTime() - (toldAt?.getTime() ?? 0))
  if (same && told < ASK_AGAIN_MS) return "waits"
  store.automationRuns.set(id, {
    outcome: "waits",
    detail: words,
    waitsSince: open.since,
    waitedMs,
    toldAt: now,
  })
  changed.push(automationId)
  const automation = store.automations.get(automationId)
  if (automation === null) return "waits"
  const waited = lateWords(now.getTime() - open.since.getTime())
  tell(work, automation, {
    kind: "asks",
    automation: automationId,
    run: id,
    thread,
    again: same,
    push: {
      title: automation.name,
      body: same
        ? `Still waits on you after ${waited}. ${open.push}.`
        : open.push,
      url: threadUrl(thread),
    },
  })
  return "waits"
}

/** Ends a run whose command the core never answered. */
export function giveUp(work: Work, row: AutomationRunRow): void {
  // The push of a reminder does not wait for its line.
  if (row.sends?.type === "reminder.post") {
    endLine(work, row, false)
    return
  }
  failRun(work, row, {
    code: "fire_failed",
    message: "The runner could not start the run.",
  })
}

/** Ends a run as failed, with a code and a sentence. */
export function failRun(
  work: Work,
  row: AutomationRunRow,
  { code, message }: Refusal,
  waitedMs: number | null = null,
): "ended" {
  return endRun(work, row, { failed: code, detail: message, waitedMs })
}

function endRun(
  work: Work,
  { id, automationId, thread }: AutomationRunRow,
  { failed, quiet, detail, waitedMs }: RunEnd,
  turn = false,
): "ended" {
  const { store, now } = work
  store.automationRuns.set(id, {
    outcome: failed === null ? (quiet === true ? "quiet" : "ran") : "failed",
    reason: failed,
    detail: detailOf(detail),
    waitsSince: null,
    waitedMs,
    endedAt: now,
    sends: null,
  })
  work.changed.push(automationId)
  const automation = store.automations.get(automationId)
  if (failed !== null && automation !== null) {
    tellFailed(work, automation, { run: id, thread, turn })
  }
  return "ended"
}

/** The thread and the history say why: an error can hold any text. */
export function tellFailed(
  work: Work,
  automation: AutomationRecord,
  { run, thread, turn }: { run: string; thread: string | null; turn: boolean },
): void {
  const opens = thread !== null && work.store.thread(thread) !== null
  tell(work, automation, {
    kind: "failed",
    automation: automation.id,
    run,
    thread,
    turn,
    push: {
      title: automation.name,
      body: PUSH_TEXT.failed,
      url: opens ? threadUrl(thread) : automationUrl(automation.id),
    },
  })
}
