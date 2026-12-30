import { expect, test } from "bun:test"

import { CHOICE_LABEL_MAX, cleanChoices } from "./choices"

import type { DriverChoice } from "../queue/types"

// Bug: a cut through a surrogate pair gives a broken label, two rows with one
// value show one model twice, and a row that is not a string throws later.
// The ACP driver test covers the row, value and byte caps.
test("the cleaner cuts by code points, keeps a value once and drops bad rows", () => {
  // Each emoji is two UTF-16 units and one code point.
  const emoji = "\u{1F600}".repeat(CHOICE_LABEL_MAX + 1)
  const list = [
    { value: "emoji", label: emoji },
    { value: "emoji", label: "The same value again" },
    { value: 7, label: "A number value" },
    { value: "no-label", label: null },
    { value: "plain", label: "Plain" },
  ] as unknown as DriverChoice[]

  expect(cleanChoices(list, { agent: "test", list: "model" })).toEqual([
    { value: "emoji", label: "\u{1F600}".repeat(CHOICE_LABEL_MAX) },
    { value: "plain", label: "Plain" },
  ])
})

// Bug: an ACP agent writes the line of its own mode. A direction override
// turns the words of the menu around, and a line break or a blank line gives
// the row a gap.
test("the line of a mode is plain text in one line, or no line", () => {
  const line = (value: unknown) =>
    cleanChoices([{ value: "m", label: "M", line: value } as DriverChoice], {
      agent: "test",
      list: "mode",
    })[0]?.line

  expect(line(" Asks‮ first,\n\tthen runs\u0007 it ")).toBe(
    "Asks first, then runs it",
  )
  expect(line("x".repeat(5_000_000))).toBe("x".repeat(200))
  for (const none of [undefined, null, 7, "", " \n‮​‍ "]) {
    expect(line(none)).toBeUndefined()
  }
})
