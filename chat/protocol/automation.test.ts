import { expect, test } from "bun:test"

import { cronProblem, isTimeZone } from "./automation"

// Bug: a rule that the slot engine cannot read saves, and it never fires.
test("a cron rule with four fields, or a time zone that does not exist, saves", () => {
  expect(cronProblem("0 9 * *")).toContain("5 fields")
  expect(cronProblem("0 9 * * 1-5")).toBeNull()
  expect(isTimeZone("Europe/Nowhere")).toBe(false)
  expect(isTimeZone("Europe/Lisbon")).toBe(true)
})
