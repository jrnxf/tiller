// The turn of a message that the stream has not returned yet (thread screens
// issue 37). The view draws it in its final place from the send, so the
// message does not move, and does not change, when the stream returns it.
// Pure, so `bun test` covers it.
import { composerControls, outgoingLanded, type Outgoing } from "./composer"
import { lineOpenOf } from "./delivery"

import type { SendHow, SessionEvent, SessionInfo } from "../protocol"
import type { ThreadLog } from "./thread-log"
import type { ThreadTurn } from "./thread-turns"

const PREFIX = "early:"

/** True for the id of a turn that the stream has not returned yet. */
export function isEarlyTurn(id: string): boolean {
  return id.startsWith(PREFIX)
}

/**
 * Where a message shows from its send: as the next turn, or in the queue.
 * Undefined when the app cannot tell, or when the hub holds it for a Mac
 * that is away: it then shows as pending over the composer.
 */
export function sendPlace(
  state: SessionInfo | null,
  how: SendHow,
): Outgoing["place"] {
  if (state === null || lineOpenOf(state) === false) return undefined
  const { busy } = composerControls(state)
  if (how === "interrupt") return "turn"
  if (busy) return how === "steer" ? undefined : "queue"
  // A queue with no turn waits (new runs are paused, or its start failed),
  // so the message joins it.
  return state.queued.length > 0 ? "queue" : "turn"
}

function runs(state: SessionInfo): boolean {
  return state.state === "running" || state.state === "waiting"
}

/**
 * The log as the view shows it, with the early message as a turn that runs.
 * The stream can return the message before the state that says it runs, so
 * the state stays `running` until then. `done`: the stream tells it all, and
 * the caller drops the early message.
 */
export function withEarly(
  log: ThreadLog,
  early: Outgoing | null,
): { log: ThreadLog; done: boolean } {
  const { state } = log
  if (early === null || state === null || !log.live) return { log, done: false }
  const { draft, id } = early.command
  const working: SessionInfo = {
    ...state,
    state: "running",
    can: { ...state.can, cancel: true },
  }
  if (outgoingLanded(early, log.entries, state)) {
    const turn = log.entries.findLast(
      ({ event }) =>
        event.type === "user.message" &&
        (event as { draftId?: unknown }).draftId === draft.id,
    )?.turn
    const ended = log.entries.some(
      ({ turn: own, event }) =>
        own === turn &&
        (event.type === "result" || event.type === "run.cancel"),
    )
    // Null or unset: it landed in the queue, or with no draft id.
    if (turn == null || ended || runs(state)) return { log, done: true }
    return { log: { ...log, state: working }, done: false }
  }
  const event = {
    type: "user.message",
    text: draft.text,
    draftId: draft.id,
    ...(draft.attachments === undefined
      ? {}
      : { attachments: draft.attachments }),
    ...(draft.notes === undefined ? {} : { notes: draft.notes }),
    command: id,
  } as SessionEvent
  const entry = {
    seq: (log.entries.at(-1)?.seq ?? 0) + 1,
    // No time: the line says 0s until the runner gives the start, so the
    // clock never goes back.
    at: null,
    turn: `${PREFIX}${draft.id}`,
    event,
  }
  return {
    log: { ...log, state: working, entries: [...log.entries, entry] },
    done: false,
  }
}

/**
 * The key of each turn in a list. A turn keeps the draft id of its message,
 * so the early turn and the turn of the stream are one element. A second
 * turn of the same draft takes its own id.
 */
export function turnKeys(
  turns: readonly Pick<ThreadTurn, "id" | "messages">[],
): string[] {
  const seen = new Set<string>()
  return turns.map((turn) => {
    const draft = turn.messages[0]?.draftId
    const key = draft === undefined || seen.has(draft) ? turn.id : draft
    seen.add(key)
    return key
  })
}
