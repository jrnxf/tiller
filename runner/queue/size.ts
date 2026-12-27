// The size of the queue of a thread (thread protocol issue 19). The state of
// a thread carries the whole queue, and the runner sends that state to the
// hub in one frame with each change. The hub closes the line on a frame over
// 4 MB, for every thread of the runner, and the next line sends the same
// state again.
import { cut } from "../thread/slash-commands"

import type { QueuedDraft, ThreadState } from "@jrnxf/tiller/chat/protocol"

/**
 * The most bytes of the messages that wait in one thread, as JSON in UTF-8.
 * It is half of the frame, so the lists and the changes of the state have
 * the other half. The sums are in the issue file.
 */
export const QUEUE_MAX_BYTES = 2 * 1024 * 1024

/**
 * The most bytes of a state that goes to the hub: the largest message of the
 * line (`LINE_MAX_PAYLOAD_BYTES` of `platform/hub/line.ts`), less room for
 * the other fields of the frame.
 */
export const HUB_STATE_MAX_BYTES = 4 * 1024 * 1024 - 16 * 1024

/** The start of a message that `fitState` keeps, in code points. */
const PREVIEW_CHARS = 200

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}

/** Whether the messages fit the cap of one queue. */
export function queueFits(queued: readonly QueuedDraft[]): boolean {
  return bytesOf(queued) <= QUEUE_MAX_BYTES
}

/** A waiting message with only the start of its text. */
function preview(queued: QueuedDraft): QueuedDraft {
  const { notes: _notes, attachments: _attachments, ...rest } = queued
  return {
    ...rest,
    text: `${cut(queued.text, PREVIEW_CHARS)}\n[… the runner holds the whole message …]`,
  }
}

/**
 * The state as the hub gets it, and its JSON. A runner from before the cap
 * can hold a queue that is over it, and the state is then too large for the
 * line. The hub gets each message of that queue, but only the start of the
 * last ones. The queue of the runner does not change: each message starts
 * whole. A row never goes, because the hub reads a missing row as a message
 * that left the queue.
 */
export function fitState(
  state: ThreadState,
  max = HUB_STATE_MAX_BYTES,
): { state: ThreadState; json: string } {
  const json = JSON.stringify(state)
  // The line reads the state of each thread again and again, so a small one
  // costs no count: a UTF-16 unit is at most 3 bytes of UTF-8.
  if (json.length * 3 <= max) return { state, json }
  let bytes = Buffer.byteLength(json)
  if (bytes <= max) return { state, json }
  const queued = [...state.queued]
  for (let at = queued.length - 1; at >= 0 && bytes > max; at--) {
    const whole = queued[at]
    if (whole === undefined) continue
    const short = preview(whole)
    const saved = bytesOf(whole) - bytesOf(short)
    if (saved <= 0) continue
    queued[at] = short
    bytes -= saved
  }
  const fitted = { ...state, queued }
  return { state: fitted, json: JSON.stringify(fitted) }
}
