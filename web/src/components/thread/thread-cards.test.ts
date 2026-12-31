import { expect, test } from "bun:test"

import { subjectOf } from "./thread-cards"

import type { OpenApprovalCard } from "@jrnxf/tiller/chat/client"

const card = (fields: OpenApprovalCard["fields"]): OpenApprovalCard => ({
  kind: "approval",
  id: "approval-1",
  seq: 1,
  turn: "turn-1",
  toolName: "Edit",
  question: "Update the page",
  effect: "",
  fields,
})

// Bug: ⌘↵ approves while the file of the change is off the screen, because a
// long answer or title of the agent stands before it and is in view.
test("⌘↵ needs only a row about the ask in view, not what the call does", () => {
  const asides = ["Cut", "Option 2", "Tool", "Not shown", "Title"].map(
    (label) => ({ label, value: "x" }),
  )
  const file = { label: "File", value: "/home/user/deploy.ts" }
  expect(subjectOf(card([...asides, file]))).toBe(asides.length)
  // A key of the call can have the same name, and it says what the call does.
  const key = { label: "Title", value: "x", raw: true }
  expect(subjectOf(card([...asides, key, file]))).toBe(asides.length)
  expect(subjectOf(card(asides))).toBe("question")
})
