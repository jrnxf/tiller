import { expect, test } from "bun:test"

import { fromSdkName } from "./tool-names"

// Bug: a call of a tool shows under the name of another tool, or a name that
// is no tool name breaks the reader of a thread.
test("a tool name reads back as another name", () => {
  expect(fromSdkName("mcp__github__read_file")).toBe("github.read_file")
  for (const name of [
    "Bash",
    "mcp__github",
    "mcp__a__b__c",
    "mcp__Git__read",
  ]) {
    expect(() => fromSdkName(name)).toThrow("is not an SDK name")
  }
})
