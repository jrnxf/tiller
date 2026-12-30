// The line at the end of a turn that failed (thread screens spec 5.3 and
// 5.8). Since the runner sets the state `failed`, the row and the band say
// "Failed". The thread view shows what failed, in the words that the runner
// or Claude Code gives, as Claude Code prints the error of a failed request
// in its transcript. Pure, so `bun test` covers it.
import { REFUSAL, turnFailed, type TurnEndFacts } from "../protocol"

export type FailedLine = {
  /** What failed: one line, in the words of the runner. */
  text: string
  /**
   * "Retry" sends `turn.retry`: the turn is the last of the thread, and no
   * turn runs. An older failed turn is history.
   */
  retry: boolean
  /**
   * The runner refused the turn for a git shell setting with no approval
   * (`git_command_unapproved`, the `subtype` of the result). The line then
   * offers "Review" on the Mac (runner spec 5.11).
   */
  unapproved: boolean
}

/** The longest text of the line. An error can hold a whole response body. */
const TEXT_MAX = 280

/** The line when the result gives no words. */
const NO_WORDS = "The turn failed."

/** The first line of a text with words, at most `TEXT_MAX` long. */
function lineOf(text: unknown): string {
  if (typeof text !== "string") return ""
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? ""
  // Cut by code points, so an emoji or other pair never splits.
  const points = Array.from(line)
  return points.length > TEXT_MAX
    ? `${points.slice(0, TEXT_MAX - 1).join("")}…`
    : line
}

/** The parts of a `result` that the line reads. */
export type FailedResult = {
  errors?: unknown
  text?: unknown
  apiErrorStatus?: unknown
}

/**
 * What failed: the first error of the result (the runner writes one, such
 * as "Steer d2 got no answer from Claude Code."), else its text (Claude
 * Code ends a turn that an API error stopped with "API Error: 529 …" as the
 * text of an error result), else "The turn failed.". Only the first line:
 * no stack.
 */
export function failureText(result: FailedResult): string {
  const errors = Array.isArray(result.errors) ? result.errors : []
  for (const error of errors) {
    const line = lineOf(error)
    if (line !== "") return line
  }
  const text = lineOf(result.text)
  if (text !== "") return text
  return typeof result.apiErrorStatus === "number"
    ? `The turn failed with API error ${result.apiErrorStatus}.`
    : NO_WORDS
}

/**
 * The failed line of a turn, or null when the turn did not fail by the rule
 * of `turnFailed`: a stop, a deny or a limit is no failure.
 */
export function failedLineOf(
  result: (FailedResult & TurnEndFacts) | null,
  options: { retry: boolean },
): FailedLine | null {
  if (result === null || !turnFailed(result)) return null
  return {
    text: failureText(result),
    retry: options.retry,
    unapproved: result.subtype === REFUSAL.gitCommandUnapproved,
  }
}
