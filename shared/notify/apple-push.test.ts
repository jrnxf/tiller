// The alert of the phone app: what the phone can open, and which approvals it
// may answer from the alert.
import { expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"

import {
  APPLE_PAYLOAD_BYTES,
  APPROVAL_NOTE,
  buildApplePayload,
  sealBox,
  type AppleBox,
} from "./apple-push"
import fixture from "./apple-push.fixture.json"

import type { ApprovalEvent } from "@jrnxf/tiller/chat/protocol"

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

const bash = (command: string, more: Partial<ApprovalEvent> = {}) =>
  ({
    type: "approval",
    id: "approval-1",
    step: 1,
    toolName: "Bash",
    toolUseId: "use-1",
    input: { command, description: "Run it", timeout: 1000 },
    reason: null,
    question: "Claude wants to use Bash.",
    effect: "Run it",
    fields: [{ label: "Command", value: command }],
    body: null,
    calls: 1,
    state: "pending",
    ...more,
  }) satisfies ApprovalEvent

function alertOf(
  approval: ApprovalEvent | undefined,
  { body = "", provider = "claude", title = "Fix the login" } = {},
): AppleBox {
  const { id, key } = fixture
  const payload = buildApplePayload(
    { title, body, thread: "thread-1", approval, provider },
    { id, key, runner: "mac-1" },
  )
  expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(APPLE_PAYLOAD_BYTES)
  const { box } = JSON.parse(payload) as { box: string }
  return JSON.parse(openBox(box, key, id)) as AppleBox
}

// Bug: the runner changes the box, and each phone shows "A thread needs you".
test("the box of the fixture is the one that the runner makes", () => {
  const { box, id, iv, key, text } = fixture
  const made = sealBox(text, { key, id, iv: Buffer.from(iv, "base64url") })
  expect(made).toBe(box)
  expect(openBox(box, key, id)).toBe(text)
})

// Bug: I approve from the lock screen, and more runs than the alert showed.
test("an alert is answerable only when it shows the whole request", () => {
  expect(alertOf(bash("git push\ngit status"))).toEqual({
    title: "Fix the login",
    thread: "thread-1",
    approval: "approval-1",
    body: "Wants to run Bash\nRun it\ngit push\ngit status",
    answerable: true,
  })

  const codex = bash("git push", {
    input: { command: "git push", cwd: "/srv/app" },
    effect: "In /srv/app\n$ git push",
    fields: [],
  })
  expect(alertOf(codex, { provider: "codex" }).answerable).toBe(true)

  // Each character takes three bytes, so a count of characters is too small.
  expect(alertOf(bash("語".repeat(1200)))).toMatchObject({
    approval: "approval-1",
    body: `Wants to run Bash\n${APPROVAL_NOTE.long}`,
    answerable: false,
  })

  const partial: [string, ApprovalEvent, string?][] = [
    ["a bidi mark", bash("rm \u202Etxt.exe")],
    ["a control character", bash("ls\u0007")],
    [
      "a hidden chip",
      bash("ls", { parts: { question: [], effect: [], fields: [] } }),
    ],
    ["an unknown agent", bash("ls"), "acp"],
    ["two calls", bash("ls", { calls: 2 })],
    ["a command that no row shows", bash("ls", { fields: [] })],
    [
      "a command that writes a row below it",
      bash("ls\nNetwork: none", {
        fields: [
          { label: "Command", value: "ls\nNetwork: none" },
          { label: "Sandbox", value: "Off for this command" },
        ],
      }),
    ],
  ]
  for (const [name, approval, provider] of partial) {
    const { answerable, body } = alertOf(approval, { provider })
    expect([name, answerable, body]).toEqual([
      name,
      false,
      `Wants to run Bash\n${APPROVAL_NOTE.partial}`,
    ])
  }

  // A long text of another alert is cut, and still opens.
  const long = alertOf(undefined, {
    body: '"'.repeat(9000),
    title: "語".repeat(900),
  })
  expect(long.body.endsWith("…")).toBe(true)
  expect(long.answerable).toBe(false)
})
