// The texts of an approval card, for each driver. A card is a security
// surface: a text of the model must not hide a part of itself, so each hidden
// character comes apart, as a chip of its code point, a long run of nothing
// comes apart as a chip of its size, and each cut says so.
import { blankName, HIDDEN_CHAR } from "@jrnxf/tiller/chat/protocol"

import type { ApprovalParts, TextPart } from "@jrnxf/tiller/chat/protocol"

// Each hidden character (`HIDDEN_CHAR`), found one after another. The app
// refuses a text piece that still holds one, with the same rule.
const hidden = new RegExp(HIDDEN_CHAR.source, "gu")

// The mark that opens a text escape, and the brackets that look like it.
// The text form escapes each one, so in an older app model text cannot
// pass off its own words as an escape. A newer app draws a hidden
// character as a chip, which no text can make, so there these stay text.
// The list cannot hold every lookalike (an ASCII "<" is one): the chip is
// the fix, and the list only narrows what an older app can be shown.
const opener =
  /[\u27E8\u2329\u3008\u276C\u27EA\uFE64\u2039\u29FC\u276E\u2989\u2991\uFF1C\u1438\u02C2\u16B2]/u

// A run of characters that draw nothing but take room: each space, a tab, the
// empty Braille pattern, and the newlines between them. A long one pushes the
// end of a command out of the box of the card.
const blanks = /[\n\t\p{Zs}\u2800]{4,}/gu

/** Code keeps a few empty lines in a row, and its deep indentation. */
const EMPTY_LINES_MAX = 3
const SPACES_MAX = 64
/** The spaces that one tab counts for. */
const TAB_SPACES = 4

/** The blanks of one line: as they are, or a chip when they are many. */
function spacesOf(text: string): TextPart {
  const tabs = text.split("\t").length - 1
  const wide = text.length + tabs * (TAB_SPACES - 1)
  return wide > SPACES_MAX ? { blank: "spaces", count: text.length } : text
}

/** A run of blanks. `first` says that it starts the text. */
function blankParts(run: string, first: boolean): TextPart[] {
  const rows = run.split("\n")
  // The first row ends a line with text, and the last one starts the next.
  const count = rows.length - (first ? 1 : 2)
  if (count <= EMPTY_LINES_MAX) {
    return rows.flatMap((row, index) =>
      index === 0 ? [spacesOf(row)] : ["\n", spacesOf(row)],
    )
  }
  return [
    ...(first ? [] : [spacesOf(rows[0] ?? ""), "\n"]),
    { blank: "lines", count },
    "\n",
    spacesOf(rows.at(-1) ?? ""),
  ]
}

/** The text with each long run of nothing apart. `first`: it starts the value. */
function withBlanks(text: string, first: boolean): TextPart[] {
  const parts: (string | TextPart[])[] = []
  let from = 0
  for (const found of text.matchAll(blanks)) {
    parts.push(
      text.slice(from, found.index),
      blankParts(found[0], first && found.index === 0),
    )
    from = found.index + found[0].length
  }
  return join(...parts, text.slice(from))
}

/**
 * Model text in pieces: each hidden character apart, as a chip of its
 * code point, and each long run of nothing, as a chip of its size. With
 * `lines`, a newline and a tab stay text.
 */
export function partsOf(text: string, lines = false): TextPart[] {
  const parts: TextPart[] = []
  let from = 0
  for (const found of text.matchAll(hidden)) {
    const char = found[0]
    if (lines && (char === "\n" || char === "\t")) continue
    if (found.index > from) {
      parts.push(...withBlanks(text.slice(from, found.index), from === 0))
    }
    parts.push({ hidden: char.codePointAt(0) ?? 0 })
    from = found.index + char.length
  }
  if (from < text.length) {
    parts.push(...withBlanks(text.slice(from), from === 0))
  }
  return parts
}

/** The text escape of one code point, such as `⟨U+202E⟩`. */
function escapeOf(code: number): string {
  return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`
}

/** One character of a string piece in the text form. */
function charText(char: string): string {
  return opener.test(char) ? escapeOf(char.codePointAt(0) ?? 0) : char
}

/** One piece in the text form. */
function pieceText(part: TextPart): string {
  if (typeof part !== "string") {
    return "hidden" in part ? escapeOf(part.hidden) : `⟨${blankName(part)}⟩`
  }
  return opener.test(part) ? Array.from(part, charText).join("") : part
}

/**
 * The text form of the pieces, for an older app and for a log line: each
 * chip as an escape such as `⟨U+202E⟩` or `⟨400 empty lines⟩`, and each
 * mark that opens an escape as an escape too.
 */
export function textOf(parts: readonly TextPart[]): string {
  return parts.map(pieceText).join("")
}

/** True when the text form of the pieces differs from their plain text. */
function escaped(parts: readonly TextPart[]): boolean {
  return parts.some((part) => typeof part !== "string" || opener.test(part))
}

/** The pieces after one another, with the runs of text joined. */
export function join(...items: (string | readonly TextPart[])[]): TextPart[] {
  const parts: TextPart[] = []
  for (const part of items.flatMap((item) =>
    typeof item === "string" ? [item] : item,
  )) {
    const last = parts.at(-1)
    if (typeof part === "string" && typeof last === "string") {
      parts[parts.length - 1] = last + part
    } else if (part !== "") parts.push(part)
  }
  return parts
}

const CUT = " (cut)"

/**
 * The pieces, cut so that their text form holds at most `max` characters
 * with a mark. The cut never splits a chip, an escape or a surrogate pair.
 */
export function capped(parts: readonly TextPart[], max: number): TextPart[] {
  if (textOf(parts).length <= max) return [...parts]
  const room = max - CUT.length
  const kept: TextPart[] = []
  let used = 0
  for (const part of parts) {
    if (typeof part !== "string") {
      const size = pieceText(part).length
      if (used + size > room) break
      kept.push(part)
      used += size
      continue
    }
    let text = ""
    for (const char of part) {
      const size = charText(char).length
      if (used + size > room) break
      text += char
      used += size
    }
    if (text !== "") kept.push(text)
    if (text !== part) break
  }
  return join(kept, CUT)
}

/** The longest line of an effect, and of a value in a title or a label. */
export const EFFECT_MAX = 2000
const SHORT_MAX = 200

/** Text that can hold lines, such as a command. */
export const line = (text: string) => capped(partsOf(text, true), EFFECT_MAX)
// A path, a folder or a host never needs a newline, so it shows one as a
// chip: a newline there cannot push the next line of the effect away.
export const flat = (text: string) => capped(partsOf(text), EFFECT_MAX)
/** A value inside a title or a label. */
export const short = (text: string) => capped(partsOf(text), SHORT_MAX)

/** The lines of an effect, with a newline between two. */
export function lines(items: (readonly TextPart[] | null)[]): TextPart[] {
  return join(
    ...items
      .filter((item) => item !== null)
      .flatMap((item, index) => (index === 0 ? [item] : ["\n", item])),
  )
}

/** The texts of a card, in pieces. */
export type ShownTexts = {
  question: TextPart[]
  effect: TextPart[]
  fields: { label: string; value: TextPart[] }[]
  /** The label of each option, for a card with options. */
  options?: TextPart[][]
}

/**
 * The texts of a card for the event: each text in its text form, and the
 * pieces when a text holds a chip or an escape. An older app reads the
 * text form, and a newer one draws the pieces.
 */
export function shown({ question, effect, fields, options }: ShownTexts) {
  const values = fields.map((field) => field.value)
  const pieces = [question, effect, ...values, ...(options ?? [])]
  return {
    question: textOf(question),
    effect: textOf(effect),
    fields: fields.map(({ label, value }) => ({ label, value: textOf(value) })),
    ...(pieces.some(escaped)
      ? {
          parts: {
            question,
            effect,
            fields: values,
            ...(options === undefined ? {} : { options }),
          } satisfies ApprovalParts,
        }
      : {}),
  }
}
