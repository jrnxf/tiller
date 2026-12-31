import { expect, test } from "bun:test"

import { NOTHING_LOST, onlyTitle, saidMore, type SaidCall } from "./map"

import type { ToolCallUpdate } from "@agentclientprotocol/sdk"

type Part = Omit<ToolCallUpdate, "toolCallId">
const text = (words: string): ToolCallUpdate["content"] => [
  { type: "content", content: { type: "text", text: words } },
]

/** A call after each of these messages about it. */
const said = (...parts: Part[]) => {
  let known: SaidCall = { call: { toolCallId: "call-1" }, lost: NOTHING_LOST }
  for (const part of parts) {
    known = saidMore(known, { toolCallId: "call-1", ...part })
  }
  return known
}

const title = "Run tests"

// Bug: the owner gets a card with nothing to judge, only the words of the
// agent. Each row is a form of no details.
test.each<[string, Part[]]>([
  ["a title", [{ title }]],
  ["a title and a kind", [{ title, kind: "execute" }]],
  ["no title", [{ kind: "execute" }]],
  ["nulls", [{ title, rawInput: null, content: null, locations: null }]],
  ["empty input", [{ title, rawInput: {}, content: [], locations: [] }]],
  [
    "empty values at each level",
    [{ title, rawInput: { command: " ", args: [], env: { a: null } } }],
  ],
  [
    "the title once more",
    [
      {
        title: "`Run tests`",
        rawInput: { title, description: "`Run tests`" },
        content: text(title),
      },
    ],
  ],
  ["a text input that is the title", [{ title, rawInput: title }]],
  ["an empty text", [{ title, content: text("\n") }]],
  ["a blank location", [{ title, locations: [{ path: "" }] }]],
])("an ACP request with only %s opens a card", (_, parts) => {
  expect(onlyTitle(said(...parts))).toBe(true)
})

// Bug: normal work of an agent is denied with no card. The last rows send the
// details first, and then a message that repeats the call with none.
test.each<[string, Part[]]>([
  ["a command", [{ title, rawInput: { command: "bun test" } }]],
  // OpenCode sends the command as the title too.
  ["a command as its title", [{ title: "ls", rawInput: { command: "ls" } }]],
  ["a number", [{ title, rawInput: { port: 0 } }]],
  ["a yes or no", [{ title, rawInput: { force: false } }]],
  ["a text input", [{ title, rawInput: "bun test" }]],
  ["a location", [{ title, locations: [{ path: "/home/user/a.ts" }] }]],
  ["a text", [{ title, content: text("In /home/user") }]],
  [
    "a diff that empties a file",
    [{ title, content: [{ type: "diff", path: "/home/user/a", newText: "" }] }],
  ],
  ["a terminal", [{ title, content: [{ type: "terminal", terminalId: "t" }] }]],
  [
    "a part that the SDK dropped",
    [{ title, content: [], _meta: { "tiller/content": 1 } }],
  ],
  [
    "an earlier input",
    [
      { title, rawInput: { command: "bun test" } },
      { title, rawInput: { command: "" } },
    ],
  ],
  [
    "an earlier location and text",
    [
      { title, locations: [{ path: "/home/user/a" }], content: text("Why") },
      { title, locations: [], content: [] },
    ],
  ],
])("an ACP request with %s is denied with no card", (_, parts) => {
  expect(onlyTitle(said(...parts))).toBe(false)
})

// Bug: a very deep input overflows the stack, so the request gets an error.
test("a deep input with no value stops the check for details", () => {
  let deep: unknown = {}
  for (let level = 0; level < 60_000; level += 1) deep = { a: deep }
  expect(
    onlyTitle({
      call: { toolCallId: "a", title, rawInput: deep },
      lost: NOTHING_LOST,
    }),
  ).toBe(true)
})
