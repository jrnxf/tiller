import { expect, test } from "bun:test"

import { plainText, unfinishedAt } from "./terminal-text"

// Bug: a run of 128,000 carriage returns with a character after it stopped the
// runner, and the page, for more than 5 seconds.
test("a long run of carriage returns takes no time", () => {
  const start = performance.now()
  expect(plainText(`old${"\r".repeat(1_000_000)}new\r\r\nnext`)).toBe(
    "new\nnext",
  )
  expect(performance.now() - start).toBeLessThan(1000)
})

// Bug: a title that a command never ends hid each line after it, in the live
// output, in the final output and in the copied text.
test("a terminal title with no end hides no line after it", () => {
  expect(plainText("\u001b]0;building\none\r\ntwo\u001b]0;done\u0007\n")).toBe(
    "\none\ntwo\n",
  )
  const raw = "one\u001b]0;building\ntwo"
  expect(unfinishedAt(raw)).toBe(raw.length)
})
