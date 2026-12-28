// The end of a run (automations spec 5.4 and 5.8), read from the entries of
// its turns: how its work ended, and the note that it left for the next run.

import {
  AUTOMATION_NOTE_MAX_BYTES,
  type AutomationNoteEvent,
  EMPTY_QUIET_FOLD,
  type Entry,
  foldQuiet,
  quietReason,
  type ResultEvent,
  type TurnEndFacts,
} from "@jrnxf/tiller/chat/protocol"

import { columnText } from "./text"

/** How a run ended. `waitedMs` is the time that it waited on the owner. */
export type RunEnd = {
  /** The cause of a failure, or null for a run that did its work. */
  failed: string | null
  /** It had nothing to report (automations spec 5.7). */
  quiet?: boolean
  /** The start of its answer or its error, or why it was quiet. */
  detail: string | undefined
  waitedMs: number | null
}

export type TurnEnd = Pick<RunEnd, "failed" | "detail" | "quiet">

export type RunNote = { text: string; at: Date }

/**
 * The last note that a run left, or null. A run that failed keeps its note
 * too: the note says how far the work came.
 */
export function noteOf(
  entries: readonly Entry[],
  automation: string,
  now: Date,
): RunNote | null {
  const last = entries.findLast(
    ({ event }) =>
      event.type === "automation.note" &&
      (event as AutomationNoteEvent).automation === automation,
  )
  if (last === undefined) return null
  // The text column refuses U+0000, and a throw here would keep the run open
  // for ever.
  const text = columnText(String((last.event as AutomationNoteEvent).text))
  // The tool of the runner refuses both. A cut note would read as a whole one.
  if (text.trim() === "") return null
  if (Buffer.byteLength(text) > AUTOMATION_NOTE_MAX_BYTES) return null
  // The clock of the Mac can be ahead. The start of the run is no lower limit:
  // a Mac that was away tells of it late, and a note from before a clear of
  // the owner would then count as a new one.
  return { text, at: new Date(Math.min(last.at, now.getTime())) }
}

/** How the turns of a run ended. `result` is the end of the last one. */
export function endOfTurns(
  entries: readonly Entry[],
  facts: TurnEndFacts,
  result: ResultEvent,
): TurnEnd {
  const reason = quietReason(entries.reduce(foldQuiet, EMPTY_QUIET_FOLD))
  return reason === null
    ? endOf(facts, result)
    : { failed: null, quiet: true, detail: reason }
}

function endOf(facts: TurnEndFacts, result: ResultEvent): TurnEnd {
  if (facts.status === "success") {
    return { failed: null, detail: result.text ?? undefined }
  }
  // The owner ended the run, so it did not fail.
  if (facts.cancelled || facts.subtype === "runner_restart_cancel") {
    return { failed: null, detail: "You stopped the run." }
  }
  // Unlike the label of a thread (`turnFailed`), a run that a limit or a
  // restart cut has failed: nothing starts it again. So has one that ends
  // in an error after a deny: the agent goes on after a deny, so the error
  // can be of any later work.
  return {
    failed: facts.limited ? "rate_limited" : facts.subtype,
    detail: result.errors[0] ?? result.text ?? undefined,
  }
}
