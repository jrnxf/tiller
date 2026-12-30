// The size of the queue of a thread (thread protocol issue 19). The state of
// a thread carries the whole queue, and the runner sends that state to each
// view with each change, also to a phone on a slow network.
import type { QueuedDraft } from "@jrnxf/tiller/chat/protocol"

/** The most bytes of the messages that wait in one thread, as JSON in UTF-8. */
export const QUEUE_MAX_BYTES = 2 * 1024 * 1024

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}

/** Whether the messages fit the cap of one queue. */
export function queueFits(queued: readonly QueuedDraft[]): boolean {
  return bytesOf(queued) <= QUEUE_MAX_BYTES
}
