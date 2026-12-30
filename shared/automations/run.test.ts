import { TITLE_MAX, titleLength } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { runTitle } from "./run"

import type { AutomationRecord } from "./record"

// Bug: an automation with a long name gave its threads a title that Rename
// refuses, so Rename opened on "too long".
test("a long automation name makes a title that Rename refuses", () => {
  const trigger = { kind: "event" } as AutomationRecord["trigger"]
  const day = new Date("2030-12-26T09:00:00Z")
  const title = runTitle({ name: "🚀".repeat(TITLE_MAX), trigger }, day)
  expect(titleLength(title)).toBe(TITLE_MAX)
  // The day tells two runs of one automation apart, so it stays.
  expect(title).toEndWith("🚀…, Dec 26")
})
