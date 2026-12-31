// The text of a line of code. The browser orders a line with right-to-left
// text by its own rules: the marks between two such words turn round with
// them, so `"a" // b` reads as `b // "a"`. Each text in a right-to-left script
// stands alone here, so the code keeps its order. A bidi control character
// shows nothing and turns the text after it round, so it shows as a chip.
import * as React from "react"

import { hiddenChip } from "@/components/shown-text"
import { cn } from "@/lib/utils"

/**
 * A character of a right-to-left script, with the marks that such scripts
 * share. U+061C is a control of Arabic. A joiner between two letters shows
 * nothing, and Persian has it in the middle of a word.
 */
const RIGHT = `(?!\\u061C)[${["Hebrew", "Arabic", "Syriac", "Thaana", "Nko"]
  .map((script) => `\\p{scx=${script}}`)
  .join("")}]`
const WORD = `${RIGHT}(?:[\\u200C\\u200D]*(?:${RIGHT}|\\p{M}))*`

/**
 * A sentence stays whole, with its spaces, its numbers and its marks: two
 * parts of it would stand in the wrong order. A quote or an operator ends it.
 */
const BETWEEN = "(?:[.,:;!?]* +(?:(?:\\d+[.,:;!?]*|[–-]) +)*|['’–-])"
const WORDS = `${WORD}(?:${BETWEEN}${WORD})*`
const TEXT = `${WORD}(?:${BETWEEN}(?:${WORD}|\\(${WORDS}\\)))*(?: +\\d+(?![\\w.]))?`

/** A bidi control, or a text in a right-to-left script. */
const PARTS = new RegExp(
  `([\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069])|(${TEXT})`,
  "gu",
)

/** Most lines have only characters before the Hebrew block. */
const SPECIAL =
  /[\u0590-\u08FF\u200E\u200F\u202A-\u202E\u2066-\u2069\uFB1D-\uFEFC]/

export function CodeText({ text }: { text: string }): React.ReactNode {
  if (!SPECIAL.test(text)) return text
  const out: React.ReactNode[] = []
  let end = 0
  for (const part of text.matchAll(PARTS)) {
    const [whole, control] = part
    out.push(text.slice(end, part.index))
    end = part.index + whole.length
    out.push(
      control === undefined ? (
        <bdi key={part.index}>{whole}</bdi>
      ) : (
        <Control key={part.index} text={control} />
      ),
    )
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
