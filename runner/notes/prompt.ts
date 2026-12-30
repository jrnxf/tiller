// The prompt text of the notes (notes spec 5.8, issue 02). The runner makes
// it at the hand-off to the driver, and stores none of it (rule 2): the log
// keeps the text of a message as the owner wrote it, and the block can
// change here alone (decision 6, item 1).
//
// Two pure steps. `notePlaces` reads from the log the parts of each place
// that an anchor does not hold: the turn and the kind of a text entry, the
// tool of a tool output, and the name of a page. `notesBlock` makes the
// block from the notes and those places. A part that the log lost is left
// out, and the anchor field that names it goes in its place: the note still
// holds its copy, so the agent still reads the part (rule 1).

import { knownAnchor, type Entry, type Note } from "@jrnxf/tiller/chat/protocol"
import remarkGfm from "remark-gfm"
import remarkParse from "remark-parse"
import { unified } from "unified"

/** The kind of entry that holds the text of a text note. */
export type EntryKind = "answer" | "thinking" | "tool output"

/**
 * What the runner read from the log for one note. Each field is left out
 * when the log does not hold it.
 */
export type NotePlace = {
  /** The turn of the entry of a text note, from 1. */
  turn?: number
  /** The kind of that entry. */
  entry?: EntryKind
  /** The tool of a tool output. */
  tool?: string
  /** The name of the page of a page note. */
  page?: string
}

type Event = Entry["event"]

function text(event: Event, key: string): string | undefined {
  const value = event[key]
  return typeof value === "string" ? value : undefined
}

// The parser of the message renderer: streamdown parses with remark-parse
// and remark-gfm (web/src/components/ai/markdown.tsx). A diagram block of
// the app is a fenced block of that tree, so the runner counts the blocks
// with the same parser, and a `block` number names the same block in both.
const markdownParser = unified().use(remarkParse).use(remarkGfm)

// The few fields of a Markdown syntax tree node that the count reads.
type MarkdownNode = {
  type: string
  lang?: string | null
  position?: { start: { offset?: number } }
  children?: MarkdownNode[]
}

/**
 * The info words of each fenced block of a Markdown text, in order: the
 * first word of the info string, "" for a block with none. The tree gives
 * an indented block a `code` node too. A fenced node starts at its fence,
 * and an indented one at its indent, so the first character tells them
 * apart.
 */
function fencedBlocks(markdown: string): string[] {
  const found: string[] = []
  const walk = (node: MarkdownNode) => {
    if (node.type === "code") {
      const start = node.position?.start.offset
      const first = start === undefined ? "" : markdown.charAt(start)
      if (first === "`" || first === "~") found.push(node.lang ?? "")
      return
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(markdownParser.parse(markdown) as MarkdownNode)
  return found
}

/**
 * The info string of the fenced block `block` (from 0) of a Markdown text,
 * "" for a block with none, or undefined when the text has no such block.
 */
export function fencedBlock(
  markdown: string,
  block: number,
): string | undefined {
  return fencedBlocks(markdown)[block]
}

/**
 * The place of each note, in the order of the notes, from the entries of the
 * log of the thread. A turn starts at the first entry of each `turn` id, in
 * `seq` order (thread protocol 5.14).
 */
export function notePlaces(
  notes: readonly Note[],
  entries: readonly Entry[],
): NotePlace[] {
  const bySeq = new Map<number, Entry>()
  const turnOf = new Map<string, number>()
  const tools = new Map<string, string>()
  const pages = new Map<string, string>()
  for (const entry of entries) {
    bySeq.set(entry.seq, entry)
    if (entry.turn !== undefined && !turnOf.has(entry.turn)) {
      turnOf.set(entry.turn, turnOf.size + 1)
    }
    const { event } = entry
    const useId = text(event, "toolUseId")
    const toolName = text(event, "toolName")
    if (useId !== undefined && toolName !== undefined) {
      tools.set(useId, toolName)
    }
    // Each file that the log names: an agent page of chat.show, and the
    // files of a message, a steer or a note of a resume.
    const files = [event["file"], ...asArray(event["attachments"])]
    for (const file of files) {
      if (typeof file !== "object" || file === null) continue
      const { id, name } = file as { id?: unknown; name?: unknown }
      if (
        typeof id === "string" &&
        typeof name === "string" &&
        !pages.has(id)
      ) {
        pages.set(id, name)
      }
    }
  }

  // The fenced blocks of each message that a note names, parsed once: a
  // turn may carry many notes on the blocks of one long message.
  const blocksBySeq = new Map<number, string[]>()
  function blocksOf(seq: number, markdown: string): string[] {
    const known = blocksBySeq.get(seq)
    if (known !== undefined) return known
    const blocks = fencedBlocks(markdown)
    blocksBySeq.set(seq, blocks)
    return blocks
  }

  function entryPlace(seq: number): NotePlace {
    const entry = bySeq.get(seq)
    if (entry === undefined) return {}
    const turn = entry.turn === undefined ? undefined : turnOf.get(entry.turn)
    const kind = entryKind(entry.event, tools)
    return {
      ...(turn === undefined ? {} : { turn }),
      ...kind,
    }
  }

  return notes.map((note) => {
    const anchor = knownAnchor(note.on)
    switch (anchor?.kind) {
      case "text":
        return entryPlace(anchor.seq)
      case "page": {
        if ("attachment" in anchor.page) {
          const name = pages.get(anchor.page.attachment)
          return name === undefined ? {} : { page: name }
        }
        const { seq, block } = anchor.page
        const entry = bySeq.get(seq)
        const markdown =
          entry === undefined ? undefined : text(entry.event, "text")
        const info =
          markdown === undefined ? undefined : blocksOf(seq, markdown)[block]
        if (info === undefined) return {}
        const turn =
          entry?.turn === undefined ? undefined : turnOf.get(entry.turn)
        return {
          page: info === "" ? "diagram" : `${info} diagram`,
          ...(turn === undefined ? {} : { turn }),
        }
      }
      default:
        return {}
    }
  })
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function entryKind(
  event: Event,
  tools: ReadonlyMap<string, string>,
): Pick<NotePlace, "entry" | "tool"> {
  if (event.type === "step.end") {
    if (event["kind"] === "text") return { entry: "answer" }
    if (event["kind"] === "thinking") return { entry: "thinking" }
    return {}
  }
  if (event.type === "tool.result") {
    const useId = text(event, "toolUseId")
    const tool = useId === undefined ? undefined : tools.get(useId)
    return { entry: "tool output", ...(tool === undefined ? {} : { tool }) }
  }
  return {}
}

/**
 * A copy or a comment as the block holds it: `<` and `>` escaped, so a
 * payload cannot close a tag and forge a note (spec 5.8).
 */
export function escapeText(value: string): string {
  return value.replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

/**
 * A value on one line: each whitespace character but a plain space, and
 * each control character, becomes a space. JavaScript's `\s` leaves out
 * U+0085, so `\p{Cc}` takes it.
 */
function oneLine(value: string): string {
  return value.replaceAll(/(?:[^\S ]|\p{Cc})+/gu, " ")
}

/**
 * An attribute value: one line, with `"` escaped too, so a file name or a
 * page name cannot end its quotes and add an attribute.
 */
function attribute(value: string): string {
  return oneLine(escapeText(value).replaceAll('"', "&quot;"))
}

/** One attribute of a note tag. One with no value is left out. */
type Attr = readonly [string, string | number | undefined]

function attributes(pairs: readonly Attr[]) {
  return pairs
    .filter(
      (pair): pair is readonly [string, string | number] =>
        pair[1] !== undefined,
    )
    .map(([key, value]) => ` ${key}="${attribute(String(value))}"`)
    .join("")
}

/** The tag and the body of one note, by the kind of its anchor. */
function noteParts(
  note: Note,
  place: NotePlace,
): { attrs: Attr[]; body: string[] } {
  const anchor = knownAnchor(note.on)
  switch (anchor?.kind) {
    case "text": {
      const found = place.turn !== undefined || place.entry !== undefined
      return {
        attrs: [
          ["kind", "text"],
          ["turn", place.turn],
          ["entry", place.entry],
          ["tool", place.tool],
          ["seq", found ? undefined : anchor.seq],
        ],
        body: [`<selected>${escapeText(anchor.quote)}</selected>`],
      }
    }
    case "diff": {
      const startSide = anchor.startSide ?? anchor.side
      const lines =
        anchor.start === anchor.end && startSide === anchor.side
          ? String(anchor.end)
          : `${anchor.start}-${anchor.end}`
      return {
        attrs: [
          ["kind", "diff"],
          ["file", anchor.file],
          ["side", anchor.side],
          ["start-side", startSide === anchor.side ? undefined : startSide],
          ["lines", lines],
        ],
        body: ["<selected>", escapeText(anchor.lines), "</selected>"],
      }
    }
    case "page": {
      const { page } = anchor
      // A diagram always gives its block: two diagrams of one turn have
      // the same name.
      const where: Attr[] =
        "attachment" in page
          ? [
              [
                "attachment",
                place.page === undefined ? page.attachment : undefined,
              ],
            ]
          : [
              ["seq", place.page === undefined ? page.seq : undefined],
              ["block", page.block],
            ]
      const selected = anchor.quote ?? anchor.label
      const more = anchor.more ?? []
      return {
        attrs: [
          ["kind", "page"],
          ["page", place.page],
          ["turn", place.page === undefined ? undefined : place.turn],
          ...where,
          ["selector", anchor.selector],
          ["tag", anchor.tag],
        ],
        body: [
          ...(selected === undefined
            ? []
            : [`<selected>${escapeText(selected)}</selected>`]),
          ...(more.length === 0
            ? []
            : [
                "<others>",
                ...more.map((selector) => oneLine(escapeText(selector))),
                "</others>",
              ]),
        ],
      }
    }
    case undefined:
      // A kind that this runner does not know: its comment is all it can
      // give (rule 3).
      return { attrs: [["kind", note.on.kind]], body: [] }
  }
}

/**
 * The notes block of spec 5.8, or "" for no notes. `places` holds the place
 * of each note, in the order of the notes. A note with no place gives the
 * anchor fields in place of what the log would name.
 */
export function notesBlock(
  notes: readonly Note[],
  places: readonly NotePlace[] = [],
): string {
  if (notes.length === 0) return ""
  const lines = [`<notes count="${notes.length}">`]
  for (const [index, note] of notes.entries()) {
    const { attrs, body } = noteParts(note, places[index] ?? {})
    lines.push(`<note${attributes([["n", index + 1], ...attrs])}>`)
    lines.push(...body)
    lines.push(
      note.text === ""
        ? "<comment/>"
        : `<comment>${escapeText(note.text)}</comment>`,
    )
    lines.push("</note>")
  }
  lines.push("</notes>")
  return lines.join("\n")
}

/**
 * The text that the agent gets: the text of the message first, then the
 * notes block. A message with notes and no text gets the block alone
 * (decision 6, item 4).
 */
export function withNotes(
  text: string,
  notes: readonly Note[] | undefined,
  places?: readonly NotePlace[],
): string {
  const block = notesBlock(notes ?? [], places)
  if (block === "") return text
  return text === "" ? block : `${text}\n\n${block}`
}
