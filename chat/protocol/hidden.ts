// The hidden characters of model text. The runner splits each one out of a
// text as its own piece (a chip), and an app refuses a text piece that
// still holds one, so the two read one rule and cannot drift.
import type { BlankRun } from "./events"

/**
 * A combining mark after three others in a row. A stack of marks draws over
 * the text above and below it. Pointed Hebrew, Hindi and vowelled Arabic
 * use up to three marks on one letter, so the fourth one is the first that
 * this matches.
 */
export const MARK_STACK = /(?<=[\p{Mn}\p{Me}]{3})[\p{Mn}\p{Me}]/u

/**
 * Each character that shows nothing or changes how the text around it
 * reads: the C0 and C1 controls and DEL (Cc), the format characters (Cf:
 * the bidi controls and marks, the zero-width characters, the soft hyphen,
 * the tag characters), the line and paragraph separators, lone surrogates,
 * and each Default_Ignorable_Code_Point (the variation selectors, the
 * Hangul fillers, the combining grapheme joiner, and the unassigned code
 * points that a font draws as nothing). A non-spacing mark after three
 * others in a row is hidden as well, so a stack of marks cannot draw over
 * the text next to it (`MARK_STACK`). Pointed Hebrew, Hindi and vowelled
 * Arabic use up to three.
 *
 * It has no `g` flag, so a shared `test` keeps no place between calls. Add
 * the flag to a copy to find each one.
 */
export const HIDDEN_CHAR = new RegExp(
  `[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Cs}\\p{Default_Ignorable_Code_Point}]|${MARK_STACK.source}`,
  "u",
)

/**
 * Whether a text piece holds a hidden character, other than a newline or a
 * tab: the runner keeps those two as text in a piece of lines. Each one
 * counts as a space, so marks on two lines do not join into one stack.
 */
export function holdsHidden(text: string): boolean {
  return HIDDEN_CHAR.test(text.replaceAll(/[\n\t]/g, " "))
}

/**
 * The name as it is, or in double quotes with each hidden character as
 * `\uXXXX`, as git quotes a path (`core.quotePath`): a key or a file name
 * can hold a line break, a terminal escape or a bidi control.
 */
export function quotedName(name: string): string {
  if (!HIDDEN_CHAR.test(name)) return name
  const body = name
    .replaceAll(/["\\]/g, "\\$&")
    .replaceAll(new RegExp(HIDDEN_CHAR.source, "gu"), (char) =>
      // Each UTF-16 unit, as JSON writes it.
      [...Array(char.length).keys()]
        .map((at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, "0")}`)
        .join(""),
    )
  return `"${body}"`
}

/** The words of a long run of nothing: `400 empty lines`, `300 spaces`. */
export function blankName({ blank, count }: BlankRun): string {
  return `${count.toLocaleString("en-US")} ${blank === "lines" ? "empty lines" : "spaces"}`
}
