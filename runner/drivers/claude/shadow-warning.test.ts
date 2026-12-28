import { describe, expect, test } from "bun:test"

import { isExpectedShadow } from "./shadow-warning"

const CODE = "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED"
// Written out, not taken from the code: a fifth name in the code must make
// this test fail, not widen what the filter drops.
const THREAD_TOOL_RULES = [
  "mcp__thread__*",
  "mcp__pr__*",
  "mcp__chat__*",
  "mcp__automations__*",
]

// The text of the warning in the SDK 0.3.332 (sdk.mjs), with the names.
function warning(names: readonly string[]): string {
  return `canUseTool will not be invoked for: ${names.join(", ")}. Bare allowedTools entries auto-approve the whole tool before the callback is consulted. To gate every tool call, use a PreToolUse hook; or remove the bare names from allowedTools so they fall through to canUseTool. Allow rules from settings files can also shadow the callback but are not visible here.`
}

// The filter drops a warning that the SDK gives at each turn. If it drops
// too much, a later bare name that skips the owner's approval goes unseen.
describe("the shadowed-tool warning", () => {
  test("drops only the warning for exactly the pre-approved tool servers", () => {
    expect(isExpectedShadow(warning(THREAD_TOOL_RULES), CODE)).toBe(true)
    expect(
      isExpectedShadow(warning(THREAD_TOOL_RULES.toReversed()), CODE),
    ).toBe(true)

    expect(
      isExpectedShadow(warning([...THREAD_TOOL_RULES, "Bash"]), CODE),
    ).toBe(false)
    expect(isExpectedShadow(warning(THREAD_TOOL_RULES.slice(1)), CODE)).toBe(
      false,
    )
    expect(
      isExpectedShadow(warning([...THREAD_TOOL_RULES.slice(1), "Bash"]), CODE),
    ).toBe(false)
    expect(isExpectedShadow(warning(THREAD_TOOL_RULES), "OTHER_CODE")).toBe(
      false,
    )
    expect(
      isExpectedShadow(
        "canUseTool will not be invoked: permissionMode 'bypassPermissions' auto-approves every tool call (except explicit deny rules) before the callback is consulted. To gate every tool call, use a PreToolUse hook instead.",
        CODE,
      ),
    ).toBe(false)
    expect(isExpectedShadow(new Error(warning(THREAD_TOOL_RULES)), CODE)).toBe(
      false,
    )
  })
})
