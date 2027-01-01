// The line of a turn that a restart of the runner cut (thread screens spec
// 5.9, issue 07). The runner ends such a turn with a `result` whose
// terminal reason is `runner_restart`, and its subtype says what happens
// next. The conversation shows one system line in place of the answer, and
// the line names the action of the owner. Pure, so `bun test` covers it.
import { CUT_TERMINAL_REASON } from "../protocol"
import { cutTurnLine } from "./owner-label"

import type { SessionEvent } from "../protocol"

/**
 * What the owner does after the line.
 * - focus: the turn waits for the owner. The composer takes focus, and the
 *   owner types to continue. No button: the app sends no text of its own.
 * - retry: the runner had no session to resume. "Retry" sends `turn.retry`.
 * - null: nothing. The next turn runs already, or the turn is not the last.
 */
export type CutAction = "focus" | "retry" | null

export type CutLine = {
  /** The subtype of the `result`, such as `runner_restart_approval`. */
  subtype: string
  text: string
  action: CutAction
  /**
   * "Your next message runs after the 2 queued messages." A `message.send`
   * starts the first queued message, and the new message goes to the end
   * of the queue (runner spec 5.5). Null with no queue.
   */
  queue: string | null
}

/** The action of each subtype that shows a line (spec 5.9). */
const ACTIONS: ReadonlyMap<string, CutAction> = new Map([
  ["runner_restart_resume", null],
  ["runner_restart_approval", "focus"],
  ["runner_restart_limit", "focus"],
  ["runner_restart_setting", "focus"],
  ["runner_restart_no_session", "retry"],
])

function queueNote(queued: number): string | null {
  if (queued <= 0) return null
  return queued === 1
    ? "Your next message runs after the queued message."
    : `Your next message runs after the ${queued} queued messages.`
}

/**
 * The cut line of a turn from its events, or null. A turn whose `result`
 * has the subtype `runner_restart_cancel` has none: its cancel came before
 * the restart, so the stop line, or the next turn of "Send now", already
 * says what happened. Only the last turn of the thread takes an action: an
 * older cut turn is history, and the turns after it show what came next.
 */
export function cutLineOf(
  events: readonly SessionEvent[],
  options: {
    /** The turn is the last of the thread. */
    last: boolean
    /** The count of messages in the queue of the thread now. */
    queued: number
  },
): CutLine | null {
  const result = events.findLast((event) => event.type === "result") as
    | (SessionEvent & { terminalReason?: unknown; subtype?: unknown })
    | undefined
  if (result?.terminalReason !== CUT_TERMINAL_REASON) return null
  const subtype = typeof result.subtype === "string" ? result.subtype : ""
  const text = cutTurnLine(subtype)
  if (text === null) return null
  const action = options.last ? (ACTIONS.get(subtype) ?? null) : null
  return {
    subtype,
    text,
    action,
    queue: action === "focus" ? queueNote(options.queued) : null,
  }
}
