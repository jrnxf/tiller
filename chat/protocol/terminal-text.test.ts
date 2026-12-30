import { expect, test } from "bun:test"

import { plainText } from "./terminal-text"

// Bug: a run of 128,000 carriage returns with a character after it stopped the
// runner, and the page, for more than 5 seconds.
test("a long run of carriage returns takes no time", () => {
  const start = performance.now()
  expect(plainText(`old${"\r".repeat(1_000_000)}new\r\r\nnext`)).toBe(
    "new\nnext",
  )
  expect(performance.now() - start).toBeLessThan(1000)
})
