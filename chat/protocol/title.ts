// The title rule of a thread, shared by the runner and the views: the first
// line of a text with words, without markdown marks (thread screens spec
// 5.2). The runner gives it to the summary of a thread that has no title,
// and the header of a thread shows the same words.

import { z } from "zod"

import { messageParts, nameOf } from "./thread-reference"

/**
 * The longest title, as `titleLength` counts it: the first line of a message,
 * and a name that a person types in Rename or an agent gives.
 */
export const TITLE_MAX = 120

/** The length of a title in code points, so an emoji counts as one. */
export function titleLength(title: string): number {
  let length = 0
  for (const _ of title) length++
  return length
}

/** The name of a rename: the dialog, the runner and the agent tool share it. */
export const titleSchema = z
  .string()
  .trim()
  .min(1)
  .refine((title) => titleLength(title) <= TITLE_MAX, {
    message: `A title has at most ${TITLE_MAX} characters.`,
  })

/**
 * The mark at the start of a line that `firstLine` drops: a heading, a list
 * item or a quote. The thinking row of a note maps its line back with it.
 */
export const LINE_MARK = /^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+\.\s+)/

/** The bold marks that `firstLine` drops, each place of them. */
export const BOLD_MARK = /\*\*|__/g

/** A code span: a run of backticks, its text, and the same run again. */
export const CODE_SPAN = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g

/** The text of a code span. A space at each end pads it (CommonMark). */
export function codeText(text: string): string {
  const padded = text.length > 2 && text.startsWith(" ") && text.endsWith(" ")
  return padded ? text.slice(1, -1) : text
}

/**
 * A title as plain text, for each place that shows one: the marks of its
 * code spans go, "Fix the `deploy` script" to "Fix the deploy script". Null
 * for no title. The stored title keeps its marks, and Rename starts with it.
 */
export function plainTitle(title: string | null | undefined): string | null {
  const text = (title ?? "")
    .replace(CODE_SPAN, (_whole, _ticks: string, code: string) =>
      codeText(code),
    )
    .trim()
  return text === "" ? null : text
}

/** A line with no bold marks. The name of a link keeps its own: `__init__`. */
function plainLine(line: string): string {
  return messageParts(line)
    .map((part) =>
      typeof part === "string" ? part.replace(BOLD_MARK, "") : nameOf(part),
    )
    .join("")
    .trim()
}

/**
 * The head of a line, with no mark of a code span that the cut leaves with no
 * partner. A lone mark that the writer typed is in no span, so it stays.
 */
function withoutCutMark(line: string, head: string): string {
  for (const span of line.matchAll(CODE_SPAN)) {
    const end = span.index + span[0].length
    if (span.index >= head.length) break
    if (end <= head.length) continue
    const marks = span[1]?.length ?? 0
    // The cut can also fall between the marks of the end.
    const text = head.slice(span.index + marks, end - marks)
    return head.slice(0, span.index) + text
  }
  return head
}

/** The first line of a text with words, without markdown marks. */
export function firstLine(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => plainLine(l.replace(LINE_MARK, "")))
      .find((l) => l !== "") ?? ""
  // A line of this many code units has no more code points.
  if (line.length <= TITLE_MAX || titleLength(line) <= TITLE_MAX) return line
  // A code point has at most two code units, so the head holds the cut.
  const head = Array.from(line.slice(0, TITLE_MAX * 2))
  return `${withoutCutMark(line, head.slice(0, TITLE_MAX - 1).join(""))}…`
}

/**
 * The commands of an agent that only change or show its session. The list of
 * an agent also holds commands that start work, so it does not tell.
 */
const SESSION_COMMAND =
  /^\s*\/(?:clear|compact|config|context|cost|effort|fast|model|new|permissions|reset|status|usage)(?:[ \t].*)?\s*$/i

/**
 * The message is a command such as `/model haiku` or `/clear`: it says nothing
 * about the work, so it names no thread (thread screens spec 5.2). A command
 * of the owner, such as `/review the login form`, does.
 */
export function isSessionCommand(text: string): boolean {
  return SESSION_COMMAND.test(text)
}
