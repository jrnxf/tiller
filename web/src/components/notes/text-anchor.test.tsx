import { firstLine } from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import {
  offsetInSpan,
  shownPieces,
  sourceMap,
  textAnchorOf,
} from "./text-anchor"
import { MarkdownText } from "@/components/ai/markdown"

type Span = { start: number; end: number; loose: boolean; text: string }

const entities: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
}

/** The marked texts of the page, as the browser would read them. */
function spansOf(source: string): Span[] {
  const html = renderToStaticMarkup(
    <MarkdownText
      text={source}
      static
      rehypePlugins={[sourceMap(source, 0)]}
    />,
  )
  const pattern =
    /<span data-src-start="(\d+)" data-src-end="(\d+)"( data-src-loose="true")?>([^<]*)<\/span>/g
  return Array.from(html.matchAll(pattern), (match) => ({
    start: Number(match[1]),
    end: Number(match[2]),
    loose: match[3] !== undefined,
    text: (match[4] ?? "").replaceAll(
      /&(?:amp|lt|gt|quot|#x27);/g,
      (entity) => entities[entity] ?? entity,
    ),
  }))
}

/**
 * The anchor of a selection of the words `words` on the page, as a drag
 * from the first of them to the last would make it. `at` stands in for the
 * browser: it finds the span and the offset that a selection end gives.
 * `anchorOfRange` needs a DOM Range, and `bun test` has no DOM here. The
 * desktop check (desktop/e2e/notes.spec.ts) runs it in Chromium.
 */
function select(source: string, words: string) {
  const spans = spansOf(source)
  const page = spans.map((span) => span.text).join("")
  const from = page.indexOf(words)
  expect(from).not.toBe(-1)
  const to = from + words.length
  // The span and the offset in its text of a point on the page.
  function at(point: number, side: "start" | "end") {
    let before = 0
    for (const span of spans) {
      const after = before + span.text.length
      if (side === "start" ? point < after : point <= after) {
        return offsetInSpan(span, point - before, side)
      }
      before = after
    }
    throw new Error(`no span at ${point}`)
  }
  return textAnchorOf({
    seq: 7,
    source,
    start: at(from, "start"),
    end: at(to, "end"),
    quote: words,
  })
}

describe("text anchor", () => {
  // The bug: the offsets count the characters of the page, so the slice of
  // the stored text misses the words after the first ** or backtick.
  test("a selection across bold text gives offsets of the rendered text, not the source", () => {
    const source = [
      "Intro line.",
      "",
      "Run **the build** with [the docs](https://example.com/docs) and `bun test` now.",
    ].join("\n")
    const anchor = select(source, "the build with the docs and bun test")
    expect(source.slice(anchor.start, anchor.end)).toBe(
      "the build** with [the docs](https://example.com/docs) and `bun test",
    )
    expect(anchor.prefix).toBe("Intro line.\n\nRun **")
    expect(anchor.suffix.startsWith("` now.")).toBe(true)
    expect(anchor.quote).toBe("the build with the docs and bun test")
  })

  // The bug: a selection in a table cell gives no anchor, so the owner
  // cannot note a row of a table.
  test("a selection in a table cell gives no anchor", () => {
    const source = [
      "| Step | Time |",
      "| --- | --- |",
      "| Lint &amp; format | 12s |",
      "| Unit tests | 2m |",
    ].join("\n")
    const anchor = select(source, "Lint & format")
    expect(anchor.quote).toBe("Lint & format")
    const slice = source.slice(anchor.start, anchor.end)
    expect(slice).toContain("Lint")
    expect(slice).toContain("format")
    expect(anchor.end - anchor.start).toBeLessThan(source.length)
    const cell = select(source, "Unit tests")
    expect(source.slice(cell.start, cell.end)).toBe("Unit tests")
  })

  // The bug: a thinking row shows its first line with the Markdown marks
  // dropped, so the line is no slice of the stored text, and the row takes
  // no note.
  test("a thought with markdown maps its shown line to the stored text", () => {
    const thought = "I think **hard** about it.\n\nThen the clock."
    const pieces = shownPieces(thought, firstLine(thought))
    expect(pieces?.map((piece) => piece.text).join("")).toBe(
      "I think hard about it.",
    )
    for (const piece of pieces ?? []) {
      expect(piece.start).not.toBeNull()
      const start = piece.start ?? 0
      expect(thought.slice(start, start + piece.text.length)).toBe(piece.text)
    }
    // A long line ends in a cut "…" that has no place in the text.
    const long = `**${"tick ".repeat(40)}**`
    const cut = shownPieces(long, firstLine(long))
    expect(cut?.at(-1)).toEqual({ text: "…", start: null })
    expect(cut?.[0]?.start).toBe(2)
  })

  // The bug: the shown line starts with a character that the line mark also
  // has, so the note points at the mark, not at the words.
  test("a shown line that starts like its line mark maps past the mark", () => {
    const cases: [string, { text: string; start: number | null }[]][] = [
      ["- -5 degrees", [{ text: "-5 degrees", start: 2 }]],
      ["* *em* rest", [{ text: "*em* rest", start: 2 }]],
      ["1. 1 apple", [{ text: "1 apple", start: 3 }]],
      [
        "***x***",
        [
          { text: "*x", start: 2 },
          { text: "*", start: 6 },
        ],
      ],
    ]
    for (const [thought, pieces] of cases) {
      expect(shownPieces(thought, firstLine(thought))).toEqual(pieces)
    }
  })
})
