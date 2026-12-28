// The delivery line of a message that waits on this device for its machine
// (thread screens spec 5.10). `./saved/outbox-view.ts` gives it.
import type { Command } from "../protocol"
import type { Outgoing } from "./composer"

/**
 * The line under the message.
 * - waiting: on this device, since `since` (ms). "Take back" gives the text
 *   back to the composer.
 * - sent: it left, and no answer came yet, so no one can take it back.
 */
export type Delivery =
  | { kind: "waiting"; text: string; since: number }
  | { kind: "sent"; text: string }

/**
 * The message that a command carries, or null. The first message of a thread
 * waits in its `thread.create`, and shows as any other.
 */
export function heldMessageOf(command: Command): Outgoing["command"] | null {
  if (command.type === "message.send") return command
  if (command.type !== "thread.create") return null
  const { id, thread, message, from } = command
  return {
    type: "message.send",
    id,
    thread,
    draft: message,
    how: "auto",
    ...(from === undefined ? {} : { from }),
  }
}
