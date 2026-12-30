import * as React from "react"

/** The lines of one chunk of a long text. */
const CHUNK_LINES = 200

/**
 * A text with fewer lines than this stays one text node, so a short output
 * keeps the markup it had.
 */
const MIN_CHUNKED_LINES = 2 * CHUNK_LINES

/**
 * The chunks of a text: each holds CHUNK_LINES lines and ends with the line
 * end after its last line, so the chunks put together are the text. Null
 * for a text too short to cut.
 */
export function textChunks(text: string): string[] | null {
  const chunks: string[] = []
  let start = 0
  let lines = 0
  let index = text.indexOf("\n")
  while (index !== -1) {
    lines += 1
    if (lines % CHUNK_LINES === 0) {
      chunks.push(text.slice(start, index + 1))
      start = index + 1
    }
    index = text.indexOf("\n", index + 1)
  }
  if (lines < MIN_CHUNKED_LINES) return null
  if (start < text.length) chunks.push(text.slice(start))
  return chunks
}

/** The lines that a chunk shows: a line end at its end starts no line. */
function lineCount(chunk: string): number {
  let count = 1
  for (let index = chunk.indexOf("\n"); index !== -1;) {
    if (index < chunk.length - 1) count += 1
    index = chunk.indexOf("\n", index + 1)
  }
  return count
}

/** The chunks of one section. */
const SECTION_CHUNKS = 10

type Box = { key: number; lines: number }

/** A chunk, laid out only near the view. */
function Chunk({ text, lines }: { text: string; lines: number }) {
  return (
    <span
      data-slot="long-text-chunk"
      // The size before the first layout. A wrapped line can take more.
      className="block [contain-intrinsic-block-size:auto_calc(var(--lines)*1lh)] [content-visibility:auto]"
      style={{ "--lines": lines } as React.CSSProperties}
    >
      {text}
    </span>
  )
}

/**
 * A long text in a code block, as chunks of lines that the browser lays out
 * only near the view (`content-visibility: auto`). One text node of 40,000
 * lines takes the browser over 1s to lay out when the block opens, and the
 * block shows about 12 of them. Each line stays in the page, so find in
 * page, a selection and a copy see the whole text. A chunk ends with its
 * line end, and a block in a `<pre>` adds none, so the lines on the screen
 * and in a copy are those of the text.
 *
 * The chunks sit in sections that skip their layout the same way. The
 * browser watches each such box on each frame, and a box inside a skipped
 * section is not watched: 400,000 lines are 200 sections, not 2,000 chunks.
 */
export function LongText({ text }: { text: string }) {
  const chunks = React.useMemo(() => textChunks(text), [text])
  if (chunks === null) return text
  const sections: (Box & { chunks: (Box & { text: string })[] })[] = []
  for (const [index, chunk] of chunks.entries()) {
    const lines = index === chunks.length - 1 ? lineCount(chunk) : CHUNK_LINES
    if (index % SECTION_CHUNKS === 0) {
      sections.push({ key: index, lines: 0, chunks: [] })
    }
    const section = sections.at(-1)
    if (section === undefined) continue
    section.lines += lines
    section.chunks.push({ key: index, lines, text: chunk })
  }
  // One box for the sections: the code element is a grid.
  return (
    <span data-slot="long-text" className="block">
      {sections.map((section) => (
        <span
          // A section is the place of its lines in the text, so a longer
          // text keeps the sections before its end.
          key={section.key}
          className="block [contain-intrinsic-block-size:auto_calc(var(--lines)*1lh)] [content-visibility:auto]"
          style={{ "--lines": section.lines } as React.CSSProperties}
        >
          {section.chunks.map((chunk) => (
            <Chunk key={chunk.key} text={chunk.text} lines={chunk.lines} />
          ))}
        </span>
      ))}
    </span>
  )
}
