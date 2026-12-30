import { TERMINAL_INPUT_MAX } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import {
  followTerminal,
  inputPieces,
  terminalRetryMs,
  type Unreachable,
} from "@/lib/terminal"

// The bug: a paste over the input limit of the runner is refused with 413
// and is lost, or an emoji at the cut reaches the shell as two broken halves.
test("a large paste goes in pieces the runner takes, with each emoji whole", () => {
  const paste = `${"a".repeat(TERMINAL_INPUT_MAX - 1)}😀${"b".repeat(10)}`
  const pieces = inputPieces(paste)
  expect(pieces.join("")).toBe(paste)
  for (const piece of pieces) {
    expect(piece.length).toBeLessThanOrEqual(TERMINAL_INPUT_MAX)
    // No half of a surrogate pair at either end of a piece.
    expect(piece).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
  }
})

// The bug: while the runner is gone, the terminal retries each 1s with no
// end, so each open drawer sends a request each second.
test("the terminal retries a gone runner each 1s with no end", () => {
  const caps = [1000, 2000, 4000, 5000, 5000, 5000]
  for (const [attempt, cap] of caps.entries()) {
    expect(terminalRetryMs(attempt, 0)).toBe(cap)
    expect(terminalRetryMs(attempt, 0.999)).toBeGreaterThanOrEqual(cap * 0.8)
    expect(terminalRetryMs(attempt, 0.999)).toBeLessThan(cap)
  }
})

// The bug: the runner ends a read when the reader falls 1 MiB behind (a
// `cat` of a large file), and the drawer said that the runner was not
// reachable, although it was.
test("a read that ends after its output reads again with no line, and a failed read shows it", async () => {
  const stop = new AbortController()
  const reads: string[] = []
  const lines: (Unreachable | null)[] = []
  const plan = ["ends", "ends", "fails", "stays"]
  await followTerminal({
    signal: stop.signal,
    async *read() {
      const step = plan[reads.length] ?? "stays"
      reads.push(step)
      if (step === "fails") throw new Error("503")
      yield { type: "output", data: "$ " }
      if (step === "stays") stop.abort()
    },
    onOutput: () => undefined,
    onExit: () => undefined,
    onGone: () => undefined,
    onReach: (line) => {
      lines.push(line)
      line?.tryNow()
    },
  })
  expect(reads).toEqual(plan)
  expect(lines.map((line) => line !== null)).toEqual([true, false])
})
