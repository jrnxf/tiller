import { expect, test } from "bun:test"

import { wantsLine } from "./ask-words"

// Bug: a card and its push named the tool in code: "Wants to run
// request_permissions" and "Wants to run mcp__mail__send".
test.each([
  ["request_permissions", "Wants more permissions"],
  ["mcp__mail__send", "Wants to use send (mail)"],
  ["mcp__mail__send__all", "Wants to use send__all (mail)"],
  ["pr.open", "Wants to run pr.open"],
])("the card of %s names its tool in code", (toolName, line) => {
  expect(wantsLine(toolName)).toBe(line)
})
