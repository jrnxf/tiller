import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { CodeText } from "./code-text"

// The bug: an agent writes an Arabic line with vowel marks and an open "(",
// and the review of the owner stops for more than a minute.
test("a line with many vowel marks and an open bracket does not stop the page", () => {
  const word = "\u0628\u064E\u0651".repeat(40)
  const line = `${word} (${word}`
  const shown = renderToStaticMarkup(<CodeText text={line} />)
  // Bun gives up after some seconds and finds no word. A browser goes on.
  expect(shown).toBe(`<bdi>${word}</bdi> (<bdi>${word}</bdi>`)
})
