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

/** A title cut to `max` code points, with `…` when it is longer. */
export function cutTitle(title: string, max = TITLE_MAX): string {
  // A title of this many code units has no more code points.
  if (title.length <= max || titleLength(title) <= max) return title
  // A code point has at most two code units, so the head holds the cut.
  const head = Array.from(title.slice(0, max * 2))
  return `${head.slice(0, max - 1).join("")}…`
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

/** The first line of a text with words, without markdown marks. */
export function firstLine(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => plainLine(l.replace(LINE_MARK, "")))
      .find((l) => l !== "") ?? ""
  return cutTitle(line)
}
