// The texts of an approval card, for each driver. A card is a security
// surface: a text of the model must not hide a part of itself, so each hidden
// character comes apart, as a chip of its code point, a long run of nothing
// comes apart as a chip of its size, and each cut says so.
import {
  blankName,
  ENTRY_MAX_BYTES,
  HIDDEN_CHAR,
  quotedName,
} from "@jrnxf/tiller/chat/protocol"

import { tooDeep } from "../thread/cut"

import type {
  ApprovalParts,
  JsonObject,
  TextPart,
} from "@jrnxf/tiller/chat/protocol"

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
  parts.push(text.slice(from))
  return joined(parts)
}

/**
 * Model text in pieces: each hidden character apart, as a chip of its
 * code point, and each long run of nothing, as a chip of its size. With
 * `lines`, a newline and a tab stay text.
 */
export function partsOf(text: string, lines = false): TextPart[] {
  const parts: TextPart[] = []
  // One at a time: a spread of a long list into a call overflows the stack.
  const add = (piece: string, first: boolean) => {
    for (const part of withBlanks(piece, first)) parts.push(part)
  }
  let from = 0
  for (const found of text.matchAll(hidden)) {
    // A piece takes a byte or more of the entry, so no card reaches the rest:
    // it stays in one piece, for the count of the cut. Without this, 30 MB of
    // hidden characters block the runner for 7s.
    if (parts.length > ENTRY_MAX_BYTES) {
      parts.push(text.slice(from))
      return parts
    }
    const char = found[0]
    if (lines && (char === "\n" || char === "\t")) continue
    if (found.index > from) add(text.slice(from, found.index), from === 0)
    parts.push({ hidden: char.codePointAt(0) ?? 0 })
    from = found.index + char.length
  }
  if (from < text.length) add(text.slice(from), from === 0)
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

/** The pieces of each item after one another, with the runs of text joined. */
function joined(items: readonly (string | readonly TextPart[])[]): TextPart[] {
  const parts: TextPart[] = []
  for (const item of items) {
    for (const part of typeof item === "string" ? [item] : item) {
      const last = parts.at(-1)
      if (typeof part === "string" && typeof last === "string") {
        parts[parts.length - 1] = last + part
      } else if (part !== "") parts.push(part)
    }
  }
  return parts
}

/** `joined` for a few items. A long list goes to `lines` or `joined`. */
export function join(...items: (string | readonly TextPart[])[]): TextPart[] {
  return joined(items)
}

const CUT = " (cut)"

/** What a piece, or a part of a string piece, takes of the room of a text. */
type Cost = (part: TextPart) => number

const textLength: Cost = (part) => pieceText(part).length

function costOf(parts: readonly TextPart[], cost: Cost): number {
  return parts.reduce<number>((sum, part) => sum + cost(part), 0)
}

/**
 * The pieces, cut so that they cost at most `max` with a mark: by default,
 * so that their text form holds at most `max` characters. The cut never
 * splits a chip, an escape or a surrogate pair.
 */
export function capped(
  parts: readonly TextPart[],
  max: number,
  cost: Cost = textLength,
): TextPart[] {
  if (costOf(parts, cost) <= max) return [...parts]
  let room = max - cost(CUT)
  const kept: TextPart[] = []
  for (const part of parts) {
    if (typeof part !== "string") {
      room -= cost(part)
      if (room < 0) break
      kept.push(part)
      continue
    }
    let text = ""
    for (const char of part) {
      room -= cost(char)
      if (room < 0) break
      text += char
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
  return joined(
    items
      .filter((item) => item !== null)
      .flatMap((item, index) => (index === 0 ? [item] : ["\n", item])),
  )
}

/**
 * A fact of a card, in pieces. `raw`: the label is a name out of the call,
 * not a word of the card.
 */
export type Field = { label: string; value: TextPart[]; raw?: boolean }

export function isText(value: unknown): value is string {
  return typeof value === "string"
}

/** A key that the card has no word for: it shows as it is, as code. */
export function rawField(key: string, value: unknown, mark = ""): Field {
  const name = key === "" ? '""' : quotedName(key)
  return { label: `${name}${mark}`, value: valueOf(value), raw: true }
}

/**
 * The most levels of a value that shows with indentation. Below them, the
 * spaces grow with the square of the depth: 70 KB of JSON takes gigabytes.
 */
const INDENTED_LEVELS = 16

const fits = (json: string) => Buffer.byteLength(json) <= ENTRY_MAX_BYTES

/**
 * A value of the input. An empty text shows as `""`, not as nothing. The
 * JSON has indentation only when it still fits a card with it: the spaces of
 * a long value would push more of it out of the card.
 */
export function valueOf(value: unknown): TextPart[] {
  if (value === "") return ['""']
  if (isText(value)) return partsOf(value, true)
  const compact = JSON.stringify(value) ?? String(value)
  if (!fits(compact) || tooDeep(value, INDENTED_LEVELS)) {
    return partsOf(compact, true)
  }
  const indented = JSON.stringify(value, null, 2) ?? compact
  return partsOf(fits(indented) ? indented : compact, true)
}

/** A path, a URL or a list of hosts: a line break in one shows as a chip. */
export function nameOf(value: unknown): TextPart[] {
  if (isText(value) && value !== "") return partsOf(value)
  if (Array.isArray(value) && value.length > 0 && value.every(isText)) {
    return lines(value.map((one) => partsOf(one)))
  }
  return valueOf(value)
}

/** The old and the new text of a change to a file. */
export function changeFields(
  before: string,
  after: string,
  mark = "",
): Field[] {
  if (before !== "" && after === "") {
    return [{ label: `Delete${mark}`, value: valueOf(before) }]
  }
  return [
    ...(before === ""
      ? []
      : [{ label: `Replace${mark}`, value: valueOf(before) }]),
    {
      label: `${before === "" ? "Write" : "With"}${mark}`,
      value: valueOf(after),
    },
  ]
}

/** The texts of a card, in pieces. */
export type ShownTexts = {
  question: TextPart[]
  effect: TextPart[]
  fields: Field[]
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
    fields: fields.map((field) => ({ ...field, value: textOf(field.value) })),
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

/**
 * The room of a card for what the host and the driver add to its texts and
 * its input: the ids, the names, the short reason and the row of the cut.
 */
const REST_BYTES = 2048
/** The input of the call gives way to the texts of the card, down to this. */
const INPUT_BYTES = 8192
/** The JSON of a field with no text in it, and of its list of pieces. */
const FIELD_BYTES = 45
/**
 * The most fields of a card. Many small values pass the size limit of the
 * entry, where only a long string can give way. A card keeps the last ones
 * too: a driver puts what the call does there, such as the command.
 */
const FIELDS_MAX = 100
const LAST_FIELDS = 20
/** The longest label. The model can write one, as a key of the input. */
const LABEL_MAX = 60
/** The JSON between a chip and the strings next to it. */
const CHIP_BYTES = 4

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
/** The JSON of a string, with no quotes. */
const innerBytes = (text: string) => jsonBytes(text) - 2

/**
 * The bytes of a piece in the event: in the text form, and again in the
 * pieces when the card sends them (`doubled`).
 */
function byteCost(doubled: boolean): Cost {
  return (part) => {
    const text = innerBytes(pieceText(part))
    if (!doubled) return text
    return (
      text +
      (typeof part === "string"
        ? innerBytes(part)
        : jsonBytes(part) + CHIP_BYTES)
    )
  }
}

/**
 * The most that one value can take, so that all of them fit the room. A
 * short value takes what it needs, and the long ones share the rest.
 */
function shareOf(sizes: readonly number[], room: number): number {
  let left = room
  for (const [index, size] of sizes.toSorted((a, b) => a - b).entries()) {
    const share = Math.floor(left / (sizes.length - index))
    if (size > share) return Math.max(share, 0)
    left -= size
  }
  return Infinity
}

/** A label on one line, with its cut and its long runs of nothing marked. */
function labelOf(label: string) {
  const parts = partsOf(label)
  const text = textOf(capped(parts, LABEL_MAX))
  return { label: text, cut: text !== textOf(parts) }
}

/** The count with its noun and its verb: `1 value is`, `12 values are`. */
function countOf(count: number, noun: string, one: string, many: string) {
  return count === 1 ? `1 ${noun} ${one}` : `${counted(count)} ${noun}s ${many}`
}

/** The characters of the model's text in the pieces. */
const charsOf = (parts: readonly TextPart[]) =>
  costOf(parts, (part) => {
    if (typeof part === "string") return part.length
    return "hidden" in part ? 1 : part.count
  })

const counted = (count: number) => count.toLocaleString("en-US")

/**
 * The input within `max` bytes of JSON. The short values stay whole, such as
 * the `description` that the thread shows after the answer, and the long ones
 * share the rest. Each cut has its mark.
 */
function inputWithin(input: JsonObject, max: number): JsonObject {
  if (jsonBytes(input) <= max) return input
  const kept = new Map<string, JsonObject[string]>()
  const sized = Object.entries(input)
    .map(([key, value]) => {
      // The key, its colon and its comma.
      const name = jsonBytes(key) + 2
      return { key, value, name, size: name + jsonBytes(value) }
    })
    .toSorted((one, other) => one.size - other.size)
  let room = max - 2
  for (const [index, { key, value, name, size }] of sized.entries()) {
    const share = Math.floor(room / (sized.length - index))
    if (size <= share) {
      kept.set(key, value)
      room -= size
      continue
    }
    const text = typeof value === "string" ? value : JSON.stringify(value)
    const start = textLeft(text, share - name - 2)
    // With many keys a share holds nothing, so the shortest values go first.
    const left = start ?? (size <= room ? value : null)
    if (left === null) continue
    kept.set(key, left)
    room -= name + jsonBytes(left)
  }
  return Object.fromEntries(
    Object.keys(input).flatMap((key) => {
      const value = kept.get(key)
      return value === undefined ? [] : [[key, value]]
    }),
  )
}

/** The start of a text in `room` bytes of JSON, or null with no room. */
function textLeft(text: string, room: number): string | null {
  if (room <= CUT.length) return null
  const [start] = capped([text], room, (part) =>
    typeof part === "string" ? innerBytes(part) : 0,
  )
  return typeof start === "string" ? start : null
}

/**
 * The texts of a card and the input of its call, within the size limit of an
 * entry, so the host never cuts them. The limit counts the bytes of the
 * JSON, where a text with a chip in it is there two times. When a value does
 * not fit, the first field says so: the owner must not find a cut only at
 * the end of a long text. The step of the call keeps the whole input.
 */
export function shownCall(texts: ShownTexts, input: JsonObject) {
  const { question, effect, options = [] } = texts
  const hidden = Math.max(texts.fields.length - FIELDS_MAX, 0)
  const end = hidden === 0 ? FIELDS_MAX : FIELDS_MAX - LAST_FIELDS
  let labels = 0
  const fields = [
    ...texts.fields.slice(0, end),
    ...texts.fields.slice(end + hidden),
  ].map((field) => {
    const { label, cut } = labelOf(field.label)
    if (cut) labels += 1
    return { ...field, label }
  })
  const values = fields.map((field) => field.value)
  const others = [question, effect, ...options]
  const cost = byteCost([...others, ...values].some(escaped))
  const limit = ENTRY_MAX_BYTES - REST_BYTES
  let room = limit - Math.min(jsonBytes(input), INPUT_BYTES)
  for (const parts of others) room -= costOf(parts, cost) + FIELD_BYTES
  for (const { label } of fields) room -= innerBytes(label) + FIELD_BYTES
  const sizes = values.map((value) => costOf(value, cost))
  const share = shareOf(sizes, room)

  let cuts = 0
  let whole = 0
  let left = 0
  const rows = fields.map((field, index) => {
    if ((sizes[index] ?? 0) <= share) return field
    const value = capped(field.value, share, cost)
    cuts += 1
    whole += charsOf(field.value)
    left += charsOf(value) - CUT.length
    return { ...field, value }
  })
  const notes = [
    cuts > 0
      ? `${countOf(cuts, "value", "is", "are")} cut: ${counted(left)} of ${counted(whole)} characters show.`
      : null,
    labels > 0 ? `${countOf(labels, "name", "is", "are")} cut.` : null,
    hidden > 0 ? `${countOf(hidden, "value", "does", "do")} not show.` : null,
  ].filter((note) => note !== null)
  if (hidden > 0) {
    rows.splice(end, 0, {
      label: "Not shown",
      value: [`${counted(hidden)} ${hidden === 1 ? "value" : "values"}`],
    })
  }
  if (notes.length > 0) {
    rows.unshift({ label: "Cut", value: [notes.join("\n")] })
  }
  const card = shown({ ...texts, fields: rows })
  return { ...card, input: inputWithin(input, limit - jsonBytes(card)) }
}
