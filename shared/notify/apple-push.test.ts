import { expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"

import { type AppleBox, threadAlert } from "./alert-text"
import { APPLE_PAYLOAD_BYTES, buildApplePayload, sealBox } from "./apple-push"
import fixture from "./apple-push.fixture.json"

import type { ApprovalEvent, QuestionEvent } from "@jrnxf/tiller/chat/protocol"

function openBox(box: string, key: string, id: string): string {
  const bytes = Buffer.from(box, "base64url")
  const opener = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64url"),
    bytes.subarray(0, 12),
  )
  opener.setAAD(Buffer.from(id))
  opener.setAuthTag(bytes.subarray(-16))
  return (
    opener.update(bytes.subarray(12, -16), undefined, "utf8") +
    opener.final("utf8")
  )
}

const bash = (command: string): ApprovalEvent => ({
  type: "approval",
  id: "approval-1",
  step: 1,
  toolName: "Bash",
  toolUseId: "use-1",
  input: { command },
  reason: null,
  question: "Claude wants to use Bash.",
  effect: "",
  fields: [{ label: "Command", value: command }],
  body: null,
  calls: 1,
  state: "pending",
})

const ask = (question: string, labels: string[]) => ({
  question,
  header: "Land",
  multiSelect: false,
  options: labels.map((label) => ({ label, description: "" })),
})

const questions = (...asked: QuestionEvent["questions"]): QuestionEvent => ({
  type: "question",
  id: "question-1",
  step: 1,
  toolUseId: "use-1",
  questions: asked,
  state: "pending",
})

const thread = {
  id: "7d1f0a52-6f4f-4a55-8f0e-5d5c1b9f2a10",
  provider: "claude",
  state: "waiting",
  place: { repository: "example/games" },
} as const

const alertOf = (card: ApprovalEvent | QuestionEvent, title = "Push `it`") =>
  threadAlert({ key: "k", title, body: "", card }, thread, "Mac")

// Bug: the runner changes the box, and each phone shows "A thread needs you".
test("the box of the fixture is the one that the runner makes", () => {
  const { box, id, iv, key, text } = fixture
  const alert = threadAlert(
    {
      key: "k",
      title: "Push the scores page",
      body: "",
      card: bash("echo “café” && git push origin feat/scores"),
    },
    thread,
    "Mac",
  )
  expect(JSON.parse(text)).toEqual(alert)
  const made = sealBox(text, { key, id, iv: Buffer.from(iv, "base64url") })
  expect(made).toBe(box)
  expect(openBox(box, key, id)).toBe(text)
})

// Bug: two machines ask at the same time, and the alert does not say which one
// asks, or what.
test("an alert says what waits, where, and the words of the card", () => {
  const words = ({ body, subtitle, title }: AppleBox) => [title, subtitle, body]
  expect(words(alertOf(bash("git push")))).toEqual([
    "Push it",
    "Approval · games on Mac",
    "git push",
  ])
  const land = ask("How should\nI \u202Eland it?", ["Now", "Tonight", "Never"])
  expect(words(alertOf(questions(land)))).toEqual([
    "Push it",
    "Question · games on Mac",
    "How should I land it? Now, Tonight or Never",
  ])
  expect(alertOf(questions(land, ask("Who?", [])))).toMatchObject({
    body: "How should I land it?\n2 questions",
    answerable: false,
  })
  const failed = threadAlert(
    { key: "k", title: "Push it", body: "Failed" },
    { ...thread, state: "failed", place: {} },
    "Mac",
  )
  expect(failed).toMatchObject({ kind: "failed", subtitle: "Failed · Mac" })
})

// Bug: Apple refuses a payload over 4 KB, so a long text gives no alert.
test("an alert of any length is one that Apple takes", () => {
  const { id, key } = fixture
  const sent = (alert: AppleBox): AppleBox => {
    const payload = buildApplePayload(alert, { id, key, runner: "mac-1" })
    expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(APPLE_PAYLOAD_BYTES)
    const { box } = JSON.parse(payload) as { box: string }
    return JSON.parse(openBox(box, key, id)) as AppleBox
  }
  // Each character takes four bytes, so a count of characters is too small.
  const title = "𠮷".repeat(900)
  const long = sent(alertOf(questions(ask('"'.repeat(9000), [])), title))
  expect(long.body.endsWith("…")).toBe(true)
  const command = "𠮷".repeat(140)
  expect(sent(alertOf(bash(command), title))).toMatchObject({
    body: command,
    answerable: true,
  })
})
