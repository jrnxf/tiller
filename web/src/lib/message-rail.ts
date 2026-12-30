// The rail of a thread: one dash for each turn that a message of the owner
// started, as in T3 Code. This file holds what needs no page: which turns get
// a dash, the size of the rail, and the text of the card.
import { plainLinks } from "@jrnxf/tiller/chat/protocol"
import remarkGfm from "remark-gfm"
import remarkParse from "remark-parse"
import { unified } from "unified"

import type { ThreadTurn } from "@jrnxf/tiller/chat/client"

/** A message of the rail: the item that shows it, and its turn. */
export type RailMessage = { id: string; turn: ThreadTurn }

/** The item that shows each turn. A child chat shows more than one turn. */
export type ItemOf = ReadonlyMap<string, string>

/** The turns with a message of the owner, in order. */
export function railMessages(
  turns: readonly ThreadTurn[],
  itemOf: ItemOf,
): RailMessage[] {
  return turns.flatMap((turn) =>
    turn.messages.length === 0
      ? []
      : [{ id: itemOf.get(turn.id) ?? turn.id, turn }],
  )
}

/**
 * The places in `messages` whose work shows in the view. A turn with no
 * message, such as the end of a task, belongs to the message before it.
 */
export function shownPlaces(
  turns: readonly ThreadTurn[],
  itemOf: ItemOf,
  visible: readonly string[],
): Set<number> {
  const ids = new Set(visible)
  const places = new Set<number>()
  let place = -1
  for (const turn of turns) {
    if (turn.messages.length > 0) place += 1
    if (place >= 0 && ids.has(itemOf.get(turn.id) ?? turn.id)) places.add(place)
  }
  return places
}

/** The space from one dash to the next, and the least that keeps two apart. */
const SPACING = 8
const MIN_SPACING = 5
/** The room over and under the rail, so the card of an end dash fits. */
const MARGIN = 236
const MIN_HEIGHT = 64

/** The height of the rail and its count of dashes, for `count` messages. */
export function railSize(count: number, viewHeight: number) {
  const height = Math.min(
    (count - 1) * SPACING,
    Math.max(MIN_HEIGHT, viewHeight - MARGIN),
  )
  // Too many messages for the height: neighbours share one dash.
  const dashes = Math.min(count, Math.floor(height / MIN_SPACING) + 1)
  return { height, dashes }
}

/** The dash of a message. */
export function dashOf(place: number, count: number, dashes: number): number {
  if (dashes >= count) return place
  return Math.round((place / (count - 1)) * (dashes - 1))
}

/** The message at a share of the height of the rail, from 0 to 1. */
export function placeAt(share: number, count: number): number {
  return Math.round(Math.min(1, Math.max(0, share)) * (count - 1))
}

const parser = unified().use(remarkParse).use(remarkGfm)

type TextNode = {
  type: string
  value?: string
  alt?: string | null
  children?: TextNode[]
}

const INLINE = new Set(["paragraph", "heading", "emphasis", "strong", "delete"])

function textOf(node: TextNode): string {
  if (node.type === "break") return " "
  if (node.type === "image") return node.alt ?? ""
  if (node.type === "html" || node.type === "definition") return ""
  if (node.value !== undefined) return node.value
  const joint = INLINE.has(node.type) || node.type.startsWith("link") ? "" : " "
  return (node.children ?? []).map(textOf).join(joint)
}

/** The first words of a Markdown text on one line, with no marks. */
export function plainText(markdown: string): string {
  // The card shows three lines, so a long answer needs no whole parse.
  return textOf(parser.parse(markdown.slice(0, 1500)))
    .replaceAll(/\s+/g, " ")
    .trim()
}

/** The words of the card: what the owner sent, and the answer to it. */
export function railCard({ turn }: RailMessage): {
  ask: string
  reply: string
} {
  const text = turn.messages
    .map((one) => plainLinks(one.text).trim())
    .find(Boolean)
  const files = turn.messages.flatMap((one) => one.attachments ?? []).length
  const notes = turn.messages.some((one) => one.notes !== undefined)
  const ask =
    text?.slice(0, 300) ??
    (files > 0
      ? files === 1
        ? "1 file"
        : `${files} files`
      : notes
        ? "Notes"
        : "Message")
  const answer = turn.answer
  const reply =
    answer === null
      ? (turn.notes.at(-1)?.text ?? "")
      : `${answer.lead}\n\n${answer.body}`
  return { ask, reply: plainText(reply) }
}
