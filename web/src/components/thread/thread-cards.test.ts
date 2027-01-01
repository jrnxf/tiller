import { approvalButtons } from "@shared/thread/approval-view"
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

// Bug: a click on "Always allow" of a card that just came gives a lasting
// grant that the owner did not read, or a deny waits while the call is wrong.
test("each answer that allows waits for the delay, and a deny does not", () => {
  const kinds = [
    "allow_once",
    "allow_always",
    "reject_once",
    "reject_always",
  ] as const
  const options = kinds.map((kind) => ({ id: kind, label: kind, kind }))
  const waits = (ask: OpenApprovalCard) =>
    approvalButtons(ask).map((button) => button.allows)
  expect(waits({ ...card([]), options })).toEqual([true, true, false, false])
  expect(waits(card([]))).toEqual([true, false])
})
