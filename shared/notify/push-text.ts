import { wantsLine } from "@jrnxf/tiller/chat/protocol"

/** The texts of a push (spec 5.11). The payload is a contract. */
export const PUSH_TEXT = {
  approval: "Wants approval",
  question: "Asks a question",
  failed: "Failed",
  done: "Done",
  refused: "Your message was refused",
  cut: "The runner restarted while this turn waited for you.",
} as const

// The shape of a tool name that may show on the lock screen: Bash, pr.open,
// mcp__pr__merge. An ACP runner can name a tool by its title, as in
// "curl -H 'Authorization: Bearer ...'", and older runners stay out there.
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/

/**
 * The line under the title of an approval: the tool name only, or a fixed
 * text when the name has another shape.
 */
export function approvalText(toolName: unknown): string {
  return typeof toolName === "string" && TOOL_NAME.test(toolName)
    ? wantsLine(toolName)
    : PUSH_TEXT.approval
}
