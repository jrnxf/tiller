// Who sent a message of a thread: the owner on the Mac, the owner on another
// device, or a sender that is not the owner.
import { deviceFromSchema, type UserMessageEvent } from "../protocol"

/**
 * Who sent a message that is not the owner's words (spec 5.8): a thread of
 * this runner, the watch of a pull request, an automation, or a sender of a
 * newer runner.
 */
export type NoticeFrom =
  | { kind: "thread"; thread: string }
  | { kind: "watch"; repository: string; number: number }
  | { kind: "automation"; name: string }
  | { kind: "other" }

/** The name of a device that sent a message with no name of its own. */
const NO_NAME = "your phone"

/**
 * The name of the device of the owner that sent a message or a command
 * (`from` of the `device` kind), or null when no device of the owner sent it:
 * the Mac, a thread, the watch or an automation.
 */
export function deviceOf(message: { from?: unknown }): string | null {
  const parsed = deviceFromSchema.safeParse(message.from)
  if (!parsed.success) return null
  const name = parsed.data.name.trim()
  return name === "" ? NO_NAME : name
}

/** "From your phone": the line of a message of another device. */
export function fromLine(device: string): string {
  return `From ${device}`
}

/**
 * Who sent a message, or null for the owner. A message with any other
 * `from` is a notice: a kind that this app does not know never reads as the
 * owner's. A `device` is another device of the owner.
 */
export function noticeFromOf(
  message: Pick<UserMessageEvent, "from">,
): NoticeFrom | null {
  const from = message.from
  if (from === undefined || deviceOf(message) !== null) return null
  if (from.kind === "thread" && "thread" in from) {
    return { kind: "thread", thread: String(from.thread) }
  }
  if (from.kind === "watch" && "number" in from && "repository" in from) {
    return {
      kind: "watch",
      repository: String(from.repository),
      number: Number(from.number),
    }
  }
  if (from.kind === "automation" && "name" in from) {
    // The agent gets the same word for a name that is blank.
    return { kind: "automation", name: String(from.name).trim() || "Untitled" }
  }
  return { kind: "other" }
}
