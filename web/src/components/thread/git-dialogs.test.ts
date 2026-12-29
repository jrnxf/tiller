import { expect, test } from "bun:test"

import { draftState, endAsk, type Ask } from "./git-dialogs"

import type { GitDraft } from "@jrnxf/tiller/chat/protocol"

// The bug: the first draft ask passed its deadline, and the owner pressed
// "Draft again". The fetch of the first ask then failed, and the dialog
// showed "The draft failed" while the second draft came in.
test("a late answer of an earlier ask does not fail the next one", () => {
  const next: Ask = { id: "second", end: "running" }
  const after = endAsk(next, "first", "refused")
  expect(after).toBe(next)
  const ready: GitDraft = {
    kind: "commit",
    command: "second",
    state: "ready",
    subject: "Format the split times",
    body: "",
    paths: ["src/a.ts"],
  }
  expect(draftState(ready, after)).toBe("ready")
})
