import { expect, test } from "bun:test"

import { fromSdkName, toSdkName } from "./tool-names"

// Bug: a call of a tool shows under the name of another tool, or a name that
// is no tool name breaks the reader of a thread.
test("a tool name reads back as another name", () => {
  expect(toSdkName("github.read_file")).toBe("mcp__github__read_file")
  expect(fromSdkName("mcp__github__read_file")).toBe("github.read_file")
  for (const name of [
    "Bash",
    "mcp__github",
    "mcp__a__b__c",
    "mcp__Git__read",
  ]) {
    expect(() => fromSdkName(name)).toThrow("is not an SDK name")
  }
  for (const name of [
    "read",
    "a.b.c",
    "git__hub.read",
    `a.${"b".repeat(60)}`,
  ]) {
    expect(() => toSdkName(name)).toThrow("Invalid tool name")
  }
})
