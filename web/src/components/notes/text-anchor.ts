// The text anchor of notes spec 5.3: a part of the stored text of one entry
// (`step.end.text`), as UTF-16 offsets in its Markdown source, with a copy.
//
// The map from the page to the source has two halves:
//
// 1. At render, the rehype plugin `sourceMap` wraps each text node of the
//    Markdown in a span with the range of that text in the source. The
//    syntax tree gives the source position of each node, as the review
//    Markdown view reads its lines. A text node can show other characters
//    than its source (an escape, an entity), or have no position (a split
//    of remark-breaks). The plugin then finds its text in the source after
//    the text before it. When that fails too, the span gets the bounds of
//    the nearest node and a `data-src-loose` mark.
// 2. At a selection, `anchorOfRange` reads the spans at the two ends of the
//    range. In an exact span the offset in the text node adds to the start
//    of the span. A loose span gives its bounds: the start of the span for
//    the start of the selection, its end for the end.
//
// So the offsets slice the selected words out of the source, and the quote,
// the prefix and the suffix still find the place where the map is loose.

import {
  BOLD_MARK,
  LINE_MARK,
  NOTE_LIMITS,
  type TextAnchor,
} from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

// The few fields of a HTML syntax tree node that the map reads. The types of
// the tree come with streamdown, but not as a dependency of the app.
type Point = { offset?: number }
type HastNode = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  position?: { start: Point; end: Point }
  children?: HastNode[]
}

/** The range of a node in the text, or null when the tree has none. */
function rangeOfNode(node: HastNode): [number, number] | null {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  return start === undefined || end === undefined ? null : [start, end]
}

/**
 * Wraps each text child of `node` in a span with its range in `text`, and
 * walks the child elements. `window` is the range of `node`.
 */
function mapChildren(
  node: HastNode,
  text: string,
  base: number,
  window: [number, number],
) {
  // Where the next text can start: after the text or the element before.
  let cursor = window[0]
  node.children = (node.children ?? []).map((child) => {
    if (child.type === "element") {
      const own = rangeOfNode(child)
      mapChildren(child, text, base, own ?? [cursor, window[1]])
      if (own !== null) cursor = Math.max(cursor, own[1])
      return child
    }
    const value = child.value
    // White space between blocks stays as it is: a span there would sit in
    // a list or a table row, where HTML allows none.
    if (child.type !== "text" || value === undefined || value.trim() === "") {
      return child
    }
    // An inline code node gives its text the range of the whole code span,
    // backticks and all. A text with no range searches from the cursor.
    const [from, to] = rangeOfNode(child) ?? [cursor, window[1]]
    const at = text.indexOf(value, Math.max(from, cursor))
    const exact = at !== -1 && at + value.length <= to
    const [start, end] = exact ? [at, at + value.length] : [from, to]
    if (exact) cursor = end
    return {
      type: "element",
      tagName: "span",
      properties: {
        dataSrcStart: base + start,
        dataSrcEnd: base + end,
        ...(exact ? {} : { dataSrcLoose: true }),
      },
      children: [child],
    }
  })
}

/**
 * A rehype plugin that marks each text of the Markdown `text` with its
 * range in the source. `base` is the offset of `text` in the stored text of
 * its entry, so the marks hold offsets in the stored text.
 */
export function sourceMap(text: string, base: number) {
  return () => (tree: HastNode) => {
    mapChildren(tree, text, base, rangeOfNode(tree) ?? [0, text.length])
  }
}

/**
 * The rehype plugins of a Markdown text at `base` in a stored text, for
 * `MarkdownText` with `static`: the positions of a tree for each block
 * count from the block, not from the text. No plugins with no base.
 */
export function useSourceMap(text: string, base: number | undefined) {
  return React.useMemo(
    () => (base === undefined ? undefined : [sourceMap(text, base)]),
    [text, base],
  )
}

/** A part of a shown line, with its offset in the stored text, if any. */
export type ShownPiece = { text: string; start: number | null }

type ShownChar = { char: string; at: number }

/** True for a blank character. */
function blank(shown: ShownChar | undefined): boolean {
  return shown !== undefined && /\s/.test(shown.char)
}

/**
 * Each character of the line that `firstLine` makes from `text`, with its
 * offset in `text`. It drops the same marks in the same order, with the
 * patterns of `firstLine`: the line mark (`LINE_MARK`), each bold mark
 * (`BOLD_MARK`), and the blank space at each end. It makes no thread names
 * and no cut.
 */
function shownChars(text: string): ShownChar[] {
  const bold = new RegExp(BOLD_MARK.source, "y")
  let start = 0
  for (const line of text.split("\n")) {
    const kept: ShownChar[] = []
    let at = LINE_MARK.exec(line)?.[0].length ?? 0
    while (at < line.length) {
      // The bold marks of `firstLine`, read at this place only.
      bold.lastIndex = at
      const mark = bold.exec(line)
      if (mark !== null) {
        at += mark[0].length
        continue
      }
      kept.push({ char: line.charAt(at), at: start + at })
      at += 1
    }
    let from = 0
    let to = kept.length
    while (from < to && blank(kept[from])) from += 1
    while (to > from && blank(kept[to - 1])) to -= 1
    if (to > from) return kept.slice(from, to)
    start += line.length + 1
  }
  return []
}

/**
 * The parts of `shown`, a line that a row shows for the stored text `text`
 * with its Markdown marks dropped (`firstLine`), each with its offset in
 * `text`. A row draws each part as its own span, so a selection maps back
 * as in a Markdown text. A cut "…" at the end has no offset. Null when
 * `shown` is not that line, as with the name that a thread reference shows.
 */
export function shownPieces(text: string, shown: string): ShownPiece[] | null {
  const chars = shownChars(text)
  const line = chars.map((shownChar) => shownChar.char).join("")
  const cut =
    shown !== line && shown.endsWith("…") && line.startsWith(shown.slice(0, -1))
  if (shown !== line && !cut) return null
  const pieces: ShownPiece[] = []
  for (const { char, at } of cut ? chars.slice(0, shown.length - 1) : chars) {
    const last = pieces.at(-1)
    if (
      last !== undefined &&
      last.start !== null &&
      last.start + last.text.length === at
    ) {
      last.text += char
    } else {
      pieces.push({ text: char, start: at })
    }
  }
  if (pieces.length === 0) return null
  if (cut) pieces.push({ text: "…", start: null })
  return pieces
}

/**
 * The anchor of the source range `start` to `end` of an entry, with the
 * quote and up to 32 characters of the source on each side.
 */
export function textAnchorOf({
  seq,
  source,
  start,
  end,
  quote,
}: {
  seq: number
  source: string
  start: number
  end: number
  quote: string
}): TextAnchor {
  return {
    kind: "text",
    seq,
    start,
    end,
    quote: quote.slice(0, NOTE_LIMITS.textQuote),
    prefix: source.slice(Math.max(0, start - NOTE_LIMITS.context), start),
    suffix: source.slice(end, end + NOTE_LIMITS.context),
  }
}

const SPAN = "[data-src-start]"

type Span = { element: Element; start: number; end: number; loose: boolean }

function spanOf(element: Element): Span {
  return {
    element,
    start: Number(element.getAttribute("data-src-start")),
    end: Number(element.getAttribute("data-src-end")),
    loose: element.hasAttribute("data-src-loose"),
  }
}

function spansIn(root: Element): Span[] {
  return Array.from(root.querySelectorAll(SPAN), spanOf)
}

/**
 * The source offset of the point `offset` characters into the text of a
 * span. A loose span gives its bounds: its start for the start of a
 * selection, its end for the end.
 */
export function offsetInSpan(
  span: { start: number; end: number; loose: boolean },
  offset: number,
  side: "start" | "end",
): number {
  if (span.loose) return side === "start" ? span.start : span.end
  return span.start + Math.min(offset, span.end - span.start)
}

/**
 * The source offset of a point of the page in `root`. A start that falls
 * between two texts takes the start of the next one. An end takes the end
 * of the one before. Null when no text is on that side.
 */
function offsetAt(
  root: Element,
  node: Node,
  offset: number,
  side: "start" | "end",
): number | null {
  const parent = node.nodeType === Node.TEXT_NODE ? node.parentElement : null
  if (parent !== null && parent.matches(SPAN) && root.contains(parent)) {
    return offsetInSpan(spanOf(parent), offset, side)
  }
  const point = document.createRange()
  point.setStart(node, offset)
  const spans = spansIn(root)
  if (side === "start") {
    // comparePoint gives 0 or 1 for a point at or after the range.
    const next = spans.find((s) => point.comparePoint(s.element, 0) >= 0)
    return next?.start ?? null
  }
  const before = spans.findLast(
    (s) => point.comparePoint(s.element, s.element.childNodes.length) <= 0,
  )
  return before?.end ?? null
}

/** A target of text notes: the element of one entry and its stored text. */
export type TextTarget = { root: Element; seq: number; source: string }

/**
 * The anchor of a selection in a target, or null when the selection holds
 * no mapped text.
 */
export function anchorOfRange(
  range: Range,
  target: TextTarget,
): TextAnchor | null {
  const { root, seq, source } = target
  const start = offsetAt(root, range.startContainer, range.startOffset, "start")
  const end = offsetAt(root, range.endContainer, range.endOffset, "end")
  const quote = range.toString().trim()
  if (start === null || end === null || end <= start || quote === "") {
    return null
  }
  return textAnchorOf({ seq, source, start, end, quote })
}

function length(node: Node): number {
  return node.textContent?.length ?? 0
}

/**
 * The range of the page that shows the source range `start` to `end` in
 * `root`, or null when no text of `root` shows a part of it.
 */
export function rangeOfAnchor(
  root: Element,
  start: number,
  end: number,
): Range | null {
  const spans = spansIn(root)
  const first = spans.find((s) => s.end > start)
  const last = spans.findLast((s) => s.start < end)
  const firstText = first?.element.firstChild
  const lastText = last?.element.firstChild
  if (
    first === undefined ||
    last === undefined ||
    firstText == null ||
    lastText == null ||
    first.start >= end
  ) {
    return null
  }
  const range = document.createRange()
  range.setStart(
    firstText,
    first.loose
      ? 0
      : Math.min(Math.max(0, start - first.start), length(firstText)),
  )
  range.setEnd(
    lastText,
    last.loose
      ? length(lastText)
      : Math.min(Math.max(0, end - last.start), length(lastText)),
  )
  return range
}

// The marks of the page (notes spec 5.6): the CSS Custom Highlight API
// paints a range with no change to the DOM, so the marks never split a text
// node that React owns. Each target sets its own ranges. A browser with no
// highlights (Firefox before 140) shows no marks.
const marks = new Map<Element, readonly Range[]>()

function canMark(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS
}

/** The highlight of the notes in the tray. */
export const NOTE_MARK = "tiller-note"
/** The highlight of the selection while its popover is open. */
export const PENDING_MARK = "tiller-note-pending"

/** Sets the marked ranges of one target. An empty list removes them. */
export function markNotes(owner: Element, ranges: readonly Range[]): void {
  if (!canMark()) return
  if (ranges.length === 0) marks.delete(owner)
  else marks.set(owner, ranges)
  const all = [...marks.values()].flat()
  if (all.length === 0) CSS.highlights.delete(NOTE_MARK)
  else CSS.highlights.set(NOTE_MARK, new Highlight(...all))
}

/**
 * Marks the selection of an open popover. The returned function clears the
 * mark, but only while it is still this one: a popover of another target
 * that opened since keeps its mark.
 */
export function markPending(range: Range): () => void {
  if (!canMark()) return () => undefined
  const mark = new Highlight(range)
  CSS.highlights.set(PENDING_MARK, mark)
  return () => {
    if (CSS.highlights.get(PENDING_MARK) === mark) {
      CSS.highlights.delete(PENDING_MARK)
    }
  }
}

/** A selection in a target, with its anchor. */
export type Selected = {
  target: TextTarget
  range: Range
  anchor: TextAnchor
}

// The selection of the page, as one store for every target: one set of
// document listeners, however many answers the thread shows. While a
// pointer is down the owner still drags, so the button waits for the
// pointer to come up. A key (Shift and an arrow) or a long press on a phone
// changes the selection with no pointer down.
const targets = new Set<TextTarget>()
// The readers of the set of targets, for `useTextTargetShown`.
const targetListeners = new Set<() => void>()
const listeners = new Set<() => void>()
let selected: Selected | null = null
let pointerDown = false

function setSelected(next: Selected | null) {
  if (next === selected) return
  selected = next
  for (const listener of listeners) listener()
}

function readSelection() {
  const selection = document.getSelection()
  if (
    selection === null ||
    selection.rangeCount === 0 ||
    selection.isCollapsed
  ) {
    setSelected(null)
    return
  }
  const range = selection.getRangeAt(0)
  const target = [...targets].find(
    (t) =>
      t.root.contains(range.startContainer) &&
      t.root.contains(range.endContainer),
  )
  const anchor = target === undefined ? null : anchorOfRange(range, target)
  setSelected(
    target === undefined || anchor === null
      ? null
      : { target, range: range.cloneRange(), anchor },
  )
}

// A press on the note controls (the button, the popover) keeps the
// selection: they mark themselves with this attribute.
export const NOTE_UI = "data-note-ui"

function onPointerDown(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest(`[${NOTE_UI}]`)) {
    return
  }
  pointerDown = true
  setSelected(null)
}

function onPointerUp() {
  if (!pointerDown) return
  pointerDown = false
  // A click in a selection clears it only after the pointer comes up.
  setTimeout(readSelection, 0)
}

function onSelectionChange() {
  if (!pointerDown) readSelection()
}

/** Adds a target of text notes. The returned function removes it. */
export function addTarget(target: TextTarget): () => void {
  if (targets.size === 0) {
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("pointerup", onPointerUp, true)
    document.addEventListener("pointercancel", onPointerUp, true)
    document.addEventListener("selectionchange", onSelectionChange)
  }
  targets.add(target)
  for (const listener of targetListeners) listener()
  return () => {
    targets.delete(target)
    for (const listener of targetListeners) listener()
    if (selected?.target === target) setSelected(null)
    if (targets.size > 0) return
    document.removeEventListener("pointerdown", onPointerDown, true)
    document.removeEventListener("pointerup", onPointerUp, true)
    document.removeEventListener("pointercancel", onPointerUp, true)
    document.removeEventListener("selectionchange", onSelectionChange)
  }
}

/**
 * The target on the page that shows the stored text of the entry `seq`, or
 * undefined when none shows it (a folded step, an entry out of the range).
 */
export function textTargetOf(seq: number): TextTarget | undefined {
  return [...targets].find((t) => t.seq === seq && t.root.isConnected)
}

function subscribeTargets(listener: () => void): () => void {
  targetListeners.add(listener)
  return () => targetListeners.delete(listener)
}

/**
 * True while the page shows the stored text of the entry `seq`. A fold that
 * opens or closes adds or removes the target, and the caller renders again.
 * Null `seq`: false.
 */
export function useTextTargetShown(seq: number | null): boolean {
  return React.useSyncExternalStore(
    subscribeTargets,
    () => seq !== null && textTargetOf(seq) !== undefined,
    () => false,
  )
}

export function subscribeSelection(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The selection, when it lies in the target of the element `root`. */
export function selectedIn(root: Element): Selected | null {
  return selected?.target.root === root ? selected : null
}

/**
 * A point at the end of a range, for a popover to anchor to: the right
 * edge of its last line. It reads the range each time, so it follows a
 * scroll. `context` is an element of the page by the range, whose scroll
 * parents the popover follows.
 */
export function endOfRange(range: Range, context: Element) {
  return {
    contextElement: context,
    getBoundingClientRect() {
      const rects = range.getClientRects()
      const last = rects.item(rects.length - 1) ?? range.getBoundingClientRect()
      return new DOMRect(last.right, last.top, 0, last.height)
    },
  }
}
