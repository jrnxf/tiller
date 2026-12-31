// The text of a line of code. The browser orders a line with right-to-left
// text by its own rules: the marks between two such words turn round with
// them, so `"a" // b` reads as `b // "a"`. Each text in a right-to-left script
// stands alone here, so the code keeps its order. A bidi control character
// shows nothing and turns the text after it round, so it shows as a chip.
import * as React from "react"

import { hiddenChip } from "@/components/shown-text"
import { cn } from "@/lib/utils"

/** The right-to-left scripts, with the marks that they share. */
const SCRIPTS = ["Hebrew", "Arabic", "Syriac", "Thaana", "Nko"]
  .map((script) => `\\p{scx=${script}}`)
  .join("")

/**
 * A word, with its vowel marks. A joiner between two letters shows nothing,
 * and Persian has it in the middle of a word. Each character can match in one
 * way only: with two ways for a mark, the time of a line would grow with each
 * mark until the page stops.
 */
const LETTER = `[${SCRIPTS}\\p{M}]`
const WORD = `[${SCRIPTS}]${LETTER}*(?:[\\u200C\\u200D]+${LETTER}+)*`

/**
 * A sentence stays whole, with its spaces, its numbers and its marks: two
 * parts of it would stand in the wrong order. A quote or an operator ends it.
 */
const BETWEEN = "(?:[.,:;!?]* +(?:(?:\\d+[.,:;!?]*|[–-]) +)*|['’–-])"
const WORDS = `${WORD}(?:${BETWEEN}${WORD})*`
const TEXT = `${WORD}(?:${BETWEEN}(?:${WORD}|\\(${WORDS}\\)))*(?: +\\d+(?![\\w.]))?`

/** A text in a right-to-left script. */
const RIGHT = new RegExp(TEXT, "gu")

/** A bidi control. U+061C is also a character of Arabic. */
const CONTROL = /([\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069])/

/** Most lines have only characters before the Hebrew block. */
const SPECIAL =
  /[\u0590-\u08FF\u200E\u200F\u202A-\u202E\u2066-\u2069\uFB1D-\uFEFC]/

/** A string, which can hold the mark of a comment, or the start of a comment. */
const STRING_OR_COMMENT =
  /(["'`])(?:(?!\1)[^\\]|\\.?)*\1?|(?<!:)\/\/|\/\*|<!--|(?<=^|\s)(?:#|--)(?=\s)|(?<=^\s*)\*(?=\s)/gs

/** The start and the end of the comment of a line, or null. */
function commentOf(text: string): [number, number] | null {
  for (const { 0: mark, 1: quote, index } of text.matchAll(STRING_OR_COMMENT)) {
    if (quote !== undefined) continue
    const close = mark === "<!--" ? "-->" : mark.endsWith("*") ? "*/" : null
    const end = close === null ? -1 : text.indexOf(close, index + mark.length)
    return [index, end === -1 ? text.length : end]
  }
  return null
}

/**
 * A comment is one sentence, also with a quote in it, so it stands alone as a
 * whole and the browser orders its words. In the code round it, each text
 * stands alone.
 */
export function CodeText({ text }: { text: string }): React.ReactNode {
  if (!SPECIAL.test(text)) return text
  const comment = commentOf(text)
  if (comment === null) return <Code text={text} />
  const [start, end] = comment
  return (
    <>
      <Code text={text.slice(0, start)} />
      <bdi dir="ltr">
        <Controls text={text.slice(start, end)} />
      </bdi>
      <Code text={text.slice(end)} />
    </>
  )
}

function Code({ text }: { text: string }) {
  return <Controls text={text} part={alone} />
}

/** A text with a mark for each control, and `part` for what is between them. */
function Controls({
  text,
  part = (between) => between,
}: {
  text: string
  part?: (between: string) => React.ReactNode
}) {
  return text
    .split(CONTROL)
    .map((one, index) => (
      <React.Fragment key={index}>
        {index % 2 === 1 ? <Control text={one} /> : part(one)}
      </React.Fragment>
    ))
}

/** A text of code, with each text in a right-to-left script alone. */
function alone(text: string): React.ReactNode {
  const out: React.ReactNode[] = []
  let end = 0
  for (const { 0: words, index } of text.matchAll(RIGHT)) {
    out.push(text.slice(end, index), <bdi key={index}>{words}</bdi>)
    end = index + words.length
  }
  out.push(text.slice(end))
  return out
}

/**
 * The mark of a control character. The character stays in the page, so a copy
 * of the code is exact, and the mark is no text, so a copy does not hold it.
 */
function Control({ text }: { text: string }) {
  const { name, label, className } = hiddenChip(text.codePointAt(0) ?? 0)
  return (
    <bdi
      data-slot="hidden-char"
      data-name={name}
      role="img"
      aria-label={label}
      className={cn(className, "before:content-[attr(data-name)]")}
    >
      {text}
    </bdi>
  )
}
