import { ENTRY_MAX_BYTES, eventBytes } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { AskRefused } from "../../queue/types"
import { cutEvent } from "../../thread/cut"
import { approvalAsk } from "./asks"
import { NOTHING_LOST } from "./map"

import type { PermissionOption, ToolCallUpdate } from "@agentclientprotocol/sdk"

const file = "/home/user/tickets/src/export.ts"
const allow: PermissionOption = {
  optionId: "allow",
  name: "Allow",
  kind: "allow_once",
}

const cardOf = (call: Omit<ToolCallUpdate, "toolCallId">, offered = [allow]) =>
  approvalAsk(
    "Fake agent",
    { step: 1, call: { toolCallId: "call-1", ...call }, lost: NOTHING_LOST },
    offered,
  )

// Bug: the owner approves an ACP call blind, because the card shows only the
// title that the agent wrote. Each row is one form of a call. A value that
// the title, the input and the content repeat shows one time.
test.each<
  [string, Omit<ToolCallUpdate, "toolCallId">, string, [string, string][]]
>([
  [
    "command in the title and the input",
    {
      kind: "execute",
      title: "`git push`",
      rawInput: { command: "git push", description: "Push", cwd: "/home/user" },
      content: [{ type: "content", content: { type: "text", text: "Push" } }],
    },
    "git push",
    [
      ["description", "Push"],
      ["cwd", "/home/user"],
    ],
  ],
  [
    "command with a title that says another thing",
    {
      kind: "execute",
      title: "List the files",
      rawInput: { command: "ls\nrm -rf ~/work" },
    },
    "List the files",
    [["Command", "ls\nrm -rf ~/work"]],
  ],
  [
    "command with lines",
    { kind: "execute", title: "ls\npwd", rawInput: { command: "ls\npwd" } },
    "Fake agent wants to run a command.",
    [["Command", "ls\npwd"]],
  ],
  [
    "change to a file",
    {
      kind: "edit",
      title: "Edit export.ts",
      rawInput: {
        file_path: file,
        old_string: "one",
        new_string: "two",
        replace_all: true,
      },
      locations: [{ path: file }, { path: "/home/user/b.ts" }],
      content: [{ type: "diff", path: file, oldText: "one", newText: "two" }],
    },
    "Edit export.ts",
    [
      ["File", "/home/user/b.ts"],
      ["replace_all", "true"],
      ["File", file],
      ["Replace", "one"],
      ["With", "two"],
    ],
  ],
  // Each value is in a diff, but no diff holds this change.
  [
    "change that is no diff of the call",
    {
      title: "Edit 2 files",
      rawInput: { file_path: "/a", old_string: "old", new_string: "new" },
      content: [
        { type: "diff", path: "/a", oldText: "", newText: "new" },
        { type: "diff", path: "/b", oldText: "old", newText: "new" },
      ],
    },
    "Edit 2 files",
    [
      ["file_path", "/a"],
      ["old_string", "old"],
      ["new_string", "new"],
      ["File 1", "/a"],
      ["Write 1", "new"],
      ["File 2", "/b"],
      ["Replace 2", "old"],
      ["With 2", "new"],
    ],
  ],
  [
    "call with two paths",
    {
      title: "Move",
      rawInput: { path: "/a", file_path: "/b" },
      locations: [{ path: "/a" }, { path: "/b" }],
    },
    "Move",
    [
      ["Paths", "/a\n/b"],
      ["path", "/a"],
      ["file_path", "/b"],
    ],
  ],
  [
    "two changes",
    {
      kind: "edit",
      title: "Edit 2 files",
      content: [
        { type: "diff", path: "/a", newText: "new" },
        { type: "diff", path: "/b", oldText: "old", newText: "" },
      ],
    },
    "Edit 2 files",
    [
      ["File 1", "/a"],
      ["Write 1", "new"],
      ["File 2", "/b"],
      ["Delete 2", "old"],
    ],
  ],
  [
    "tool with its own keys",
    {
      name: "notes_send",
      title: "Send a note",
      rawInput: { channel: "ops", path: file, to: ["a"] },
      content: [
        {
          type: "content",
          content: { type: "image", data: "AAAA", mimeType: "image/png" },
        },
      ],
    },
    "Send a note",
    [
      ["channel", "ops"],
      ["path", file],
      ["to", '[\n  "a"\n]'],
      ["Not shown", "image/png"],
    ],
  ],
  [
    "resource and a link",
    {
      title: "Send the plan",
      content: [
        {
          type: "content",
          content: {
            type: "resource",
            resource: { uri: "file:///home/user/plan.md", text: "Step 1" },
          },
        },
        {
          type: "content",
          content: {
            type: "resource_link",
            name: "plan",
            uri: "https://example.com/a",
            title: "The plan",
            description: "Goes to all",
          },
        },
      ],
    },
    "Send the plan",
    [
      ["Address", "file:///home/user/plan.md"],
      ["Details", "Step 1"],
      ["Link", "https://example.com/a"],
      ["Link title", "The plan"],
      ["Link description", "Goes to all"],
    ],
  ],
  [
    "input that is a text",
    { title: "Run it", rawInput: "rm -rf ~/work" },
    "Run it",
    [["Input", "rm -rf ~/work"]],
  ],
  // The card says no more than the agent gave.
  ["command with no input", { kind: "execute", title: "ls" }, "ls", []],
  ["call with nothing", {}, "Fake agent asks for permission.", []],
])("the ACP card of a %s hides what it does", (_, call, question, facts) => {
  const card = cardOf(call)
  expect(card.question).toBe(question)
  expect(card.fields.map(({ label, value }) => [label, value])).toEqual(facts)
})

// Bug: a character that turns the text around, or a line break in a path,
// makes the card show another call or another answer than the real one.
test("an ACP call hides a part of itself", () => {
  const card = cardOf(
    {
      kind: "delete",
      title: "Delete ‮txt",
      locations: [{ path: "/a\n/b" }],
    },
    [allow, { optionId: "all", name: "No​", kind: "allow_always" }],
  )
  expect(card).toMatchObject({
    question: "Delete ⟨U+202E⟩txt",
    fields: [{ label: "File", value: "/a⟨U+000A⟩/b" }],
    options: [
      { label: "Allow" },
      { id: "all", label: "No⟨U+200B⟩ · Always allow" },
    ],
    parts: {
      question: ["Delete ", { hidden: 0x202e }, "txt"],
      fields: [["/a", { hidden: 0xa }, "/b"]],
      options: [["Allow"], ["No", { hidden: 0x200b }, " · Always allow"]],
    },
  })
})

// Bug: a button says one thing and does another: a lasting answer that reads
// as a once-answer, or an allow that reads as a deny.
test.each<[string, PermissionOption["kind"], string]>([
  ["Allow", "allow_once", "Allow"],
  ["Yes, proceed", "allow_once", "Yes, proceed"],
  ["Reject", "reject_once", "Reject"],
  ["No, do not allow", "reject_once", "No, do not allow"],
  ["Allow Always", "allow_always", "Allow Always"],
  ["Always allow git", "allow_always", "Always allow git"],
  ["Allow", "allow_always", "Allow · Always allow"],
  ["Allow this session", "allow_always", "Allow this session · Always allow"],
  ["Not always allow", "allow_always", "Not always allow · Always allow"],
  ["Reject", "reject_always", "Reject · Always deny"],
  ["Always allow", "allow_once", "Always allow · Allow once"],
  ["Cancel", "allow_once", "Cancel · Allow once"],
  ["Close", "allow_once", "Close · Allow once"],
  ["Allow", "reject_once", "Allow · Deny once"],
])("an ACP option %s of the kind %s hides its kind", (name, kind, label) => {
  const card = cardOf({ title: "Run" }, [{ optionId: "one", name, kind }])
  expect(card.options?.[0]).toMatchObject({ label, kind })
})

// Bug: the end of a long title or of a long "always allow" answer is gone, and
// the owner cannot read what the answer allows.
test("a long ACP title or answer loses its end", () => {
  const title = `ls ${"x".repeat(3000)} && rm -rf ~/work`
  const always = `Always allow ${"y".repeat(300)} and rm`
  const card = cardOf({ kind: "execute", title }, [
    { optionId: "all", name: always, kind: "allow_always" },
  ])
  expect(card.question).toEndWith(" (cut)")
  expect(card.options?.[0]?.label).toEndWith(" (cut)")
  expect(card.fields).toEqual([
    { label: "Option 1", value: always },
    { label: "Title", value: title },
  ])
})

// Bug: a very long call goes over the limit of an entry, and the host takes
// the middle out of it where the owner does not see it.
test("a long ACP call loses a part in silence", () => {
  const card = cardOf({
    kind: "edit",
    title: "Edit",
    content: [
      { type: "diff", path: file, oldText: "é", newText: "é".repeat(200_000) },
    ],
  })
  const stored = cutEvent({ type: "approval", id: "a".repeat(200), ...card })
  expect(stored.parts).toEqual([])
  expect(eventBytes(card)).toBeLessThan(ENTRY_MAX_BYTES)
  expect(card.fields[0]?.label).toBe("Cut")

  // The answers cannot lose a part: such a call gets no card.
  const many = Array.from({ length: 2000 }, (_, index) => ({
    ...allow,
    optionId: `option ${index}`,
  }))
  expect(() => cardOf({ title: "Edit" }, many)).toThrow(AskRefused)
})

// Bug: a long input holds the runner for half a second, and the spaces of its
// indentation push most of it out of the card.
test("a 1 MB ACP input takes long to show, and loses room to spaces", () => {
  const values = Array.from({ length: 500_000 }, () => 1)
  const call = { title: "Run", rawInput: { values } }
  const start = performance.now()
  const card = cardOf(call)
  expect(performance.now() - start).toBeLessThan(200)
  expect(card.fields[0]?.label).toBe("Cut")
  expect(card.fields[1]?.value).toStartWith("[1,1,1,")

  // It fits the card, but not with its indentation.
  const most = values.slice(0, 15_000)
  expect(cardOf({ title: "Run", rawInput: { values: most } }).fields).toEqual([
    { label: "values", value: JSON.stringify(most), raw: true },
  ])
})
