// The texts of an agent in the history of a run.

const DETAIL_MAX = 200

/**
 * A text of an agent as a text column gives it back: the column refuses
 * U+0000, and changes half of an emoji.
 */
export function columnText(text: string): string {
  return text.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "\uFFFD")
}

/** The one line of the history. The cut is by code point. */
export function detailOf(text: string | undefined): string | null {
  const line = columnText(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  return line ? Array.from(line).slice(0, DETAIL_MAX).join("") : null
}
