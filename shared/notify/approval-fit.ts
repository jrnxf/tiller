// The one rule that says when a request "fits" (phone app spec 5.5): one line
// of text shows the whole of what an Approve allows, so Approve can stand next
// to it. The alert of the phone and the card on its Home both ask this rule. A
// request that does not fit gets "Open" only. A doubt does not fit.
//
// The phone app imports this file, so it needs no Node.
import {
  type ApprovalEvent,
  HIDDEN_CHAR,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import { approvalText } from "./push-text"

/** The most characters of a command that fits: four lines on the card. */
export const FIT_CHARACTERS = 140

/**
 * The letters whose width is known: Latin, Greek, Cyrillic, Chinese, Japanese
 * and Korean. Another one can be five times as wide as a W, so iOS cuts the end
 * of the command. Or it turns the order of the text around, as Hebrew does.
 */
const KNOWN_LETTERS =
  /^[\u0020-\u007E\u00A1-\u017F\p{Mn}\u0370-\u04FF\u2010-\u2026\u3001-\u301F\u3041-\u30FF\p{Script=Han}\uAC00-\uD7A3\uFF01-\uFF60]*$/u

/** A run of nothing that pushes the end of a command away from its start. */
const LONG_BLANK = /[\p{Zs}\u2800]{4,}/u

// The cards of these two show each part of a call that matters. The card of
// another agent holds the words of that agent, and the call can differ.
const WHOLE_CARDS = new Set(["claude", "codex"])

/** The keys of a call that change nothing about what its command can do. */
const SILENT_KEYS = new Set(["command", "description", "timeout"])

/** The rows of a card that add no fact to its command. */
const SILENT_ROWS = new Set([
  "Command",
  // The words of the agent, when they are too long for the top of the card.
  "description",
  // It is about the other answer. A plain approve gives no session grant.
  "Session",
])

/** What the rule reads: an `approval` event has it, and an open card too. */
export type AskedCall = Pick<
  ApprovalEvent,
  "toolName" | "effect" | "options" | "pullRequest"
> &
  Partial<Pick<ApprovalEvent, "calls" | "fields" | "grant" | "input">>

/** The thread that asks. */
export type AskingThread = Pick<ThreadSummary, "place" | "provider">

/** The command alone, or null when it is not the whole of the request. */
function wholeCommand(
  {
    calls,
    effect,
    fields,
    grant,
    input,
    options,
    pullRequest,
    toolName,
  }: AskedCall,
  { place, provider }: AskingThread,
): string | null {
  const command = input?.command
  if (
    toolName !== "Bash" ||
    !WHOLE_CARDS.has(provider) ||
    input === undefined ||
    typeof command !== "string" ||
    command.trim() === "" ||
    fields === undefined ||
    // One answer for more than one call, or for a pull request.
    calls !== 1 ||
    (pullRequest ?? null) !== null ||
    // The call runs in another folder than the one of the thread.
    grant?.folder !== undefined ||
    // An approve also picks the mode that comes next.
    options?.some((option) => option.mode !== undefined) === true
  ) {
    return null
  }
  // A switch that is on, a network host, or a key that nobody knows yet.
  const plain = Object.entries(input).every(
    ([key, value]) =>
      SILENT_KEYS.has(key) ||
      value === false ||
      // Another folder than the one of the thread is a fact.
      (key === "cwd" && value === place.folder),
  )
  const alone = fields.every(
    ({ label }) =>
      SILENT_ROWS.has(label) ||
      // The words of the agent. The "Why" of Claude Code is a fact, such as a
      // path out of the folder.
      (label === "Why" && provider === "codex"),
  )
  const shown =
    fields.some(
      ({ label, value }) => label === "Command" && value === command,
    ) || effect.split("\n").includes(`$ ${command}`)
  return plain && alone && shown ? command : null
}

/**
 * The text of a request, and whether it fits. With `fits`, the text is the
 * whole command. Else it says why the command is not here.
 */
export function approvalFit(
  call: AskedCall,
  thread: AskingThread,
): { fits: boolean; text: string } {
  const command = wholeCommand(call, thread)
  if (command !== null && [...command].length > FIT_CHARACTERS) {
    return { fits: false, text: "The command is too long to show here." }
  }
  // A line break and a tab are hidden characters here.
  if (
    command !== null &&
    KNOWN_LETTERS.test(command) &&
    !HIDDEN_CHAR.test(command) &&
    !LONG_BLANK.test(command)
  ) {
    return { fits: true, text: command }
  }
  return {
    fits: false,
    text: `${approvalText(call.toolName)}. Open it to see the whole request.`,
  }
}
