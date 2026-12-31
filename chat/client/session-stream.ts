// The browser side of the session seam (chat/protocol/session.ts).
//
// The host gives a `SessionSource`. The hook subscribes from its last cursor,
// and subscribes again from there when the frames end. The reducer is pure:
// frames in, state out. Each segment of the session is a run view, built by
// the run reducer.
import * as React from "react"

import {
  SessionGoneError,
  type ApiCommandDelta,
  type ApiRunDelta,
  type ApiToolOutput,
  type Cursor,
  type Draft,
  type SessionEvent,
  type SessionFrame,
  type SessionInfo,
  type SessionSource,
  type UserMessageEvent,
} from "../protocol"
import {
  initialRunView,
  isRunEvent,
  reduceRunView,
  type Connection,
  type RunStreamFrame,
  type RunView,
  type StoredFrame,
} from "./run-stream"
import { sleep } from "./sleep"

export { isGoneStatus } from "./status"

/* ------------------------------------------------------------------
   The session view
------------------------------------------------------------------ */

/**
 * An event that the run reducer does not know: a user message or a host
 * event kind. `afterStep` is the newest step of the main loop when it came,
 * so the page can place it.
 */
export type SessionItem = { event: SessionEvent; afterStep: number | null }

/** One segment of the session. A host with one log has one, with id "". */
export type SessionSegment = {
  id: string
  view: RunView
  /** The events that the run reducer does not know, in order. */
  items: SessionItem[]
  /**
   * True once the replay of the segment is complete: its end came, or the
   * live mark named it. A page shows the segment from then, so the history
   * does not play as live text.
   */
  replayed: boolean
}

export type SessionView = {
  /** The cursor of the last event. A new subscription starts from it. */
  cursor: Cursor | null
  /** The segments in the order that their first frame came. */
  segments: SessionSegment[]
  /** Null until the first `session` frame. */
  session: SessionInfo | null
  /** True once the replay is complete. */
  live: boolean
  /** The clock of the host less the clock of the browser. */
  clockOffsetMs: number
  /**
   * The drafts that the page shows as on their way, in order: each draft
   * that the page sent and that the stream did not give back yet, and each
   * queued draft that left the queue for a turn and is not a message yet.
   * A draft in the queue is not here: the queue of the `session` frame
   * shows it.
   */
  sending: Draft[]
  /**
   * The ids of the queued drafts of the last `session` frame. A reset keeps
   * them, so a queued draft takes a sent draft only once.
   */
  queuedIds: string[]
  /**
   * The queued drafts that took a sent draft, until they come back as a
   * message. When one comes back, it takes no second sent draft.
   */
  queuedSent: QueuedSent[]
  /**
   * True from a reset to the next live mark. The messages then can be
   * history that the page saw before, so they end no wait of a drained
   * draft.
   */
  replaying: boolean
}

/**
 * A queued draft that took a sent draft. `draft` is that sent draft.
 *
 * `status`:
 * - queued: the draft is in the queue.
 * - removing: the page asked the host to remove it. When it leaves the
 *   queue, it is gone.
 * - drained: it left the queue with no message yet, so a turn can have
 *   taken it. The draft is in `sending` again until its message comes: the
 *   message that names it by `queuedId`. A message that names no queued
 *   draft, or a later `session` frame in which no turn runs, ends the wait.
 *   The stream cannot tell a drain from a removal on another device, so a
 *   removed draft also waits until then.
 *
 * `sendingThen`: for a drained draft, the ids of the drafts that were
 * sending when it left. A message with no ids that has its text is the
 * drained draft, unless the message is a draft sent after it left.
 */
export type QueuedSent = {
  queued: { id: string; text: string; draftId?: string }
  draft: Draft
  status: "queued" | "removing" | "drained"
  sendingThen: string[]
}

export function initialSessionView(): SessionView {
  return {
    cursor: null,
    segments: [],
    session: null,
    live: false,
    clockOffsetMs: 0,
    sending: [],
    queuedIds: [],
    queuedSent: [],
    replaying: false,
  }
}

/** The segment with this id, or undefined. */
export function segmentOf(
  view: SessionView,
  id: string,
): SessionSegment | undefined {
  return view.segments.find((segment) => segment.id === id)
}

export type SessionAction =
  | { type: "frame"; frame: SessionFrame; at?: number }
  | { type: "sent"; draft: Draft }
  | { type: "send failed"; id: string }
  /** The page asks the host to remove this queued draft, by its queue id. */
  | { type: "removed"; id: string }
  /** The host did not remove this queued draft. */
  | { type: "remove failed"; id: string }

/**
 * True when a message of the stream is this sent draft: by its id, or by its
 * text when the host cannot give the id back.
 */
export function isSentDraft(
  draft: Draft,
  message: { text: string; draftId?: string },
): boolean {
  return message.draftId === undefined
    ? message.text === draft.text
    : message.draftId === draft.id
}

/** True when this draft left the queue and waits for its message. */
function isDrained(queuedSent: readonly QueuedSent[], draft: Draft): boolean {
  return queuedSent.some(
    (entry) => entry.status === "drained" && entry.draft === draft,
  )
}

/** True when two messages of the stream are the same message. */
function isSameMessage(
  a: { text: string; draftId?: string },
  b: { text: string; draftId?: string },
): boolean {
  return a.draftId !== undefined && b.draftId !== undefined
    ? a.draftId === b.draftId
    : a.text === b.text
}

/** The view less these entries, and less the drafts of those that drained. */
function withoutEntries(
  view: SessionView,
  gone: readonly QueuedSent[],
): SessionView {
  if (gone.length === 0) return view
  const drafts = new Set(
    gone
      .filter((entry) => entry.status === "drained")
      .map((entry) => entry.draft.id),
  )
  return {
    ...view,
    sending: view.sending.filter((draft) => !drafts.has(draft.id)),
    queuedSent: view.queuedSent.filter((entry) => !gone.includes(entry)),
  }
}

/** The view less the drained drafts: no message comes for them. */
function withoutDrained(view: SessionView): SessionView {
  return withoutEntries(
    view,
    view.queuedSent.filter((entry) => entry.status === "drained"),
  )
}

/**
 * A user message of the stream. A message that names its queued draft by
 * `queuedId` takes that entry. A message with no `queuedId` takes a queued
 * draft that it is by its draft id or its text, or else the first sent
 * draft that it is. A drained draft is not a sent draft here: it is a
 * message only through its entry.
 *
 * With no `queuedId`, the page cannot know if a drained draft is still on
 * its way. So a live message of that kind ends the wait of each drained
 * draft: the host wrote them as this message, or under a text of its own,
 * or they will not come.
 */
function onUserMessage(
  view: SessionView,
  message: UserMessageEvent,
): SessionView {
  const free = view.sending.filter(
    (draft) => !isDrained(view.queuedSent, draft),
  )
  const sent = free.find((draft) => isSentDraft(draft, message))
  const entry =
    message.queuedId === undefined
      ? view.queuedSent.find((entry) =>
          entry.status === "drained"
            ? isSentDraft(entry.draft, message) &&
              (sent === undefined || entry.sendingThen.includes(sent.id))
            : isSameMessage(entry.queued, message),
        )
      : view.queuedSent.find((entry) => entry.queued.id === message.queuedId)
  const next =
    entry !== undefined
      ? withoutEntries(view, [entry])
      : sent !== undefined
        ? { ...view, sending: view.sending.filter((draft) => draft !== sent) }
        : view
  return message.queuedId === undefined && !view.replaying
    ? withoutDrained(next)
    : next
}

function lastMainStep(view: RunView): number | null {
  return view.steps.findLast((s) => s.parentToolUseId === null)?.step ?? null
}

function isUserMessage(event: SessionEvent): event is UserMessageEvent {
  return event.type === "user.message"
}

// Applies one run frame to a segment. A new segment starts with the clock
// offset of the session.
function onSegment(
  view: SessionView,
  id: string,
  apply: (segment: SessionSegment) => SessionSegment,
): SessionView {
  const index = view.segments.findIndex((segment) => segment.id === id)
  const current = view.segments[index] ?? {
    id,
    view: { ...initialRunView(), clockOffsetMs: view.clockOffsetMs },
    items: [],
    replayed: false,
  }
  const next = apply(current)
  if (next === current && index !== -1) return view
  const segments =
    index === -1 ? [...view.segments, next] : view.segments.with(index, next)
  return { ...view, segments }
}

/**
 * The view at the end of a replay. A replay that ends after the last
 * answer of a wait, with no `run.start` after it, shows a resume that the
 * runner did not start: it waits in the queue, or a hold keeps it. The run
 * still waits, as its row says, so the page shows that until the resume
 * starts. A live answer keeps its `running`, so the page changes once.
 */
function settled(view: RunView): RunView {
  return view.resumeAsked && view.state === "running"
    ? { ...view, state: "waiting", resumeAsked: false }
    : view
}

function runFrame(segment: SessionSegment, frame: RunStreamFrame) {
  const view = reduceRunView(segment.view, frame)
  return view === segment.view ? segment : { ...segment, view }
}

function reduceFrame(
  view: SessionView,
  frame: SessionFrame,
  at: number | undefined,
): SessionView {
  switch (frame.type) {
    case "reset":
      // The history changed: the page starts again from nothing. The drafts
      // that wait, and what the page knows of the queue, stay.
      return {
        ...initialSessionView(),
        sending: view.sending,
        queuedIds: view.queuedIds,
        queuedSent: view.queuedSent,
        replaying: true,
      }
    // A tail stream (thread protocol 5.13): the session view shows what the
    // stream sends, and loads no earlier page.
    case "gap":
      return view
    case "live": {
      const next =
        view.live && !view.replaying
          ? view
          : { ...view, live: true, replaying: false }
      // A host with one log marks its one segment.
      // A reconnect replays from its cursor and ends with a live frame too.
      return onSegment(next, frame.segment ?? "", (segment) => {
        const view = settled(segment.view)
        return segment.replayed && view === segment.view
          ? segment
          : { ...segment, replayed: true, view }
      })
    }
    case "session": {
      const { type: _, commandsKept, ...frameSession } = frame
      // A runner that sends the slash command list only when it changes
      // marks a frame with no list, which keeps the last one.
      const commands =
        frameSession.commands ??
        (commandsKept ? view.session?.commands : undefined)
      const session =
        commands === undefined ? frameSession : { ...frameSession, commands }
      // Each frame gives the whole queue. Only a queued draft that is new
      // since the last frame takes a sent draft away, so two sent drafts of
      // the same text do not both go for one queued draft, also across a
      // reset. A drained draft that comes back to the queue is in the queue
      // again. Any other draft that left the queue is not remembered, so a
      // host that gives a new draft the id of an old one still takes its
      // sent draft.
      const before = new Set(view.queuedIds)
      let { sending, queuedSent } = view
      for (const queued of session.queued) {
        if (before.has(queued.id)) continue
        const back = queuedSent.find(
          (entry) =>
            entry.status === "drained" &&
            entry.queued.id === queued.id &&
            isSameMessage(entry.queued, queued),
        )
        if (back !== undefined) {
          sending = sending.filter((draft) => draft !== back.draft)
          queuedSent = queuedSent.map((entry) =>
            entry === back
              ? { ...entry, status: "queued", sendingThen: [] }
              : entry,
          )
          continue
        }
        // A drained draft waits for its own message.
        const draft = sending.find(
          (draft) =>
            !isDrained(queuedSent, draft) && isSentDraft(draft, queued),
        )
        if (draft === undefined) continue
        sending = sending.filter((sent) => sent !== draft)
        queuedSent = [
          ...queuedSent,
          { queued, draft, status: "queued", sendingThen: [] },
        ]
      }
      // A draft that leaves the queue can have gone to a turn: it shows as
      // sending again, before the drafts sent after it, until its message
      // comes. A draft that the page removed is gone.
      const queuedIds = session.queued.map((queued) => queued.id)
      const inQueue = new Set(queuedIds)
      const leaving = queuedSent.filter(
        (entry) => entry.status !== "drained" && !inQueue.has(entry.queued.id),
      )
      const drained = leaving.filter((entry) => entry.status === "queued")
      const sendingThen = sending
        .filter((draft) => !isDrained(queuedSent, draft))
        .map((draft) => draft.id)
      queuedSent = queuedSent.flatMap((entry) => {
        if (!leaving.includes(entry)) return [entry]
        if (entry.status === "removing") return []
        return [{ ...entry, status: "drained" as const, sendingThen }]
      })
      sending = [...drained.map((entry) => entry.draft), ...sending]
      const next = { ...view, session, sending, queuedIds, queuedSent }
      // A turn writes the message of a drained draft. A host drops a draft
      // that a turn takes in a frame with that turn's state, so a draft that
      // leaves the queue while no turn runs was removed. An idle, failed or
      // ended session writes no message for any drained draft.
      switch (session.state) {
        case "running":
        case "waiting":
          return next
        case "idle":
        case "failed":
        case "ended":
          return withoutDrained(next)
      }
    }
    case "clock": {
      if (at === undefined) return view
      const clockOffsetMs = frame.now - at
      const clock: RunStreamFrame = {
        event: "clock",
        data: { type: "clock", now: frame.now },
        at,
      }
      return {
        ...view,
        clockOffsetMs,
        segments: view.segments.map((segment) => runFrame(segment, clock)),
      }
    }
    case "event": {
      const { event } = frame
      const id = frame.segment ?? ""
      const moved = { ...view, cursor: frame.cursor }
      if (isRunEvent(event)) {
        // A host with no seq: the events of a segment count from 1. A replay
        // of a cursor gives each event once, so the count needs no repeat
        // check.
        return onSegment(moved, id, (segment) => {
          const seq = event.seq ?? segment.view.lastSeq + 1
          const data = { ...event, seq } as StoredFrame
          return runFrame(segment, { event: event.type, id: seq, data })
        })
      }
      const next = onSegment(moved, id, (segment) => ({
        ...segment,
        items: [
          ...segment.items,
          { event, afterStep: lastMainStep(segment.view) },
        ],
      }))
      return isUserMessage(event) ? onUserMessage(next, event) : next
    }
    case "delta": {
      const data: ApiRunDelta | ApiToolOutput | ApiCommandDelta =
        frame.kind === "tool"
          ? {
              type: "tool.output",
              step: frame.step,
              toolUseId: frame.toolUseId,
              text: frame.text,
              ...(frame.cut ? { cut: true as const } : {}),
              ...(frame.replace ? { replace: true as const } : {}),
              ...(frame.last ? { last: true as const } : {}),
            }
          : frame.kind === "command"
            ? {
                type: "command.delta",
                step: frame.step,
                toolUseId: frame.toolUseId,
                at: frame.at,
                text: frame.text,
              }
            : {
                type: frame.kind === "text" ? "text.delta" : "thinking.delta",
                step: frame.step,
                text: frame.text,
              }
      return onSegment(view, frame.segment ?? "", (segment) =>
        runFrame(segment, { event: data.type, data, at }),
      )
    }
    case "snapshot": {
      // The snapshot replaces the partial text and output: the page cannot
      // know which deltas it has.
      const { block, toolOutputs } = frame.open
      return onSegment(view, frame.segment ?? "", (segment) => {
        let next = segment
        if (block !== null) {
          const data: ApiRunDelta = {
            type: block.kind === "text" ? "text.delta" : "thinking.delta",
            step: block.step,
            text: block.text,
            snapshot: true,
          }
          next = runFrame(next, { event: data.type, data })
        }
        for (const output of toolOutputs) {
          const data: ApiToolOutput = {
            type: "tool.output",
            step: output.step,
            toolUseId: output.toolUseId,
            text: output.text,
            snapshot: true,
            ...(output.cut ? { cut: true as const } : {}),
            ...(output.last ? { last: true as const } : {}),
          }
          next = runFrame(next, { event: data.type, data })
        }
        return next
      })
    }
    case "end":
      return onSegment(view, frame.segment ?? "", (segment) => ({
        ...runFrame(segment, {
          event: "end",
          data: { type: "end", state: frame.state },
        }),
        replayed: true,
      }))
  }
}

export function reduceSessionView(
  view: SessionView,
  action: SessionAction,
): SessionView {
  switch (action.type) {
    case "frame":
      return reduceFrame(view, action.frame, action.at)
    case "sent":
      return { ...view, sending: [...view.sending, action.draft] }
    case "send failed":
      return withoutEntries(
        {
          ...view,
          sending: view.sending.filter((draft) => draft.id !== action.id),
        },
        view.queuedSent.filter((entry) => entry.draft.id === action.id),
      )
    case "removed":
    case "remove failed": {
      const [from, to] =
        action.type === "removed"
          ? (["queued", "removing"] as const)
          : (["removing", "queued"] as const)
      return {
        ...view,
        queuedSent: view.queuedSent.map((entry) =>
          entry.queued.id === action.id && entry.status === from
            ? { ...entry, status: to }
            : entry,
        ),
      }
    }
  }
}

/* ------------------------------------------------------------------
   Frames over server-sent events
------------------------------------------------------------------ */

/**
 * Reads one SSE body into frames. Each frame of the session stream
 * (chat/server/stream.ts) is one SSE message: a stored event has an `id:`
 * line, its cursor. A delta of text, thinking or tool output becomes a delta
 * frame. The other frames go as they are.
 */
export function parseSseFrame(
  name: string,
  id: string | null,
  raw: string,
): SessionFrame | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null
  }
  const record = data as Record<string, unknown>
  if (typeof record.type !== "string" || record.type !== name) return null
  // The runner wrote each frame. Only its type is checked here.
  if (id !== null) {
    return { type: "event", cursor: id, event: data as SessionEvent }
  }
  switch (name) {
    case "text.delta":
    case "thinking.delta": {
      const delta = data as ApiRunDelta
      return {
        type: "delta",
        kind: name === "text.delta" ? "text" : "thinking",
        step: delta.step,
        text: delta.text,
      }
    }
    case "tool.output": {
      const output = data as ApiToolOutput
      return {
        type: "delta",
        kind: "tool",
        step: output.step,
        toolUseId: output.toolUseId,
        text: output.text,
        ...(output.cut ? { cut: true as const } : {}),
        ...(output.replace ? { replace: true as const } : {}),
        ...(output.last ? { last: true as const } : {}),
      }
    }
    case "command.delta": {
      const delta = data as ApiCommandDelta
      return {
        type: "delta",
        kind: "command",
        step: delta.step,
        toolUseId: delta.toolUseId,
        at: delta.at,
        text: delta.text,
      }
    }
    case "snapshot":
    case "live":
    case "session":
    case "end":
    case "clock":
    case "reset":
    case "gap":
      return data as SessionFrame
    default:
      return null
  }
}

/* ------------------------------------------------------------------
   The hook
------------------------------------------------------------------ */

const firstRetryMs = 1_000
// A thread of the runner must come back within seconds of a restart of the
// runner (desktop shell spec 5.5), so the tries stay close.
const maxRetryMs = 5_000
// A stream that ends with no error this long after `live` is a rotation. It
// is one keepalive gap of the runner (15s), so a runner that closes each stream at
// once after `live` still shows "Reconnecting" and backs off.
const rotationMinMs = 15_000

/**
 * The time source of `follow`. Tests pass their own. `now` must not jump
 * when the system clock changes, as it times how long a stream lasted.
 */
export type FollowClock = {
  now: () => number
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
}

const realClock: FollowClock = { now: () => performance.now(), sleep }

/**
 * Follows a session until `signal` aborts: it subscribes, and subscribes
 * again from the last cursor when the frames end. It stops after a
 * `SessionGoneError`, or when the frames end after a complete replay with
 * the state `ended`. After a `reset` of a cursor, it subscribes again at
 * once, but only when the try before it waited or this stream stayed live
 * for 15s. So a host that resets each short stream still gets a wait before
 * every second try, and at most one skip happens for each 15s of live
 * stream. A body that ends with no error at least 15s after `live` is a
 * rotation: a source may end a quiet stream at its age (thread protocol 5.4). The
 * next try waits the first delay, but the connection stays `open`, so the
 * page shows no "Reconnecting" for it. A try that then fails shows it. A
 * shorter clean end shows it and backs off.
 */
export async function follow<E extends { type: string }>(
  source: SessionSource<E>,
  signal: AbortSignal,
  on: {
    frame: (frame: SessionFrame) => void
    connection: (connection: Connection) => void
    /** A new try starts: what the page holds can be behind until `live`. */
    start?: () => void
    /** A part of the stream came (`SessionSource.subscribe`). */
    heard?: () => void
  },
  clock: FollowClock = realClock,
  /** The cursor of the first try: the end of the log that the page holds. */
  start: Cursor | null = null,
): Promise<void> {
  let cursor: Cursor | null = start
  let delay = firstRetryMs
  // The try before this one skipped its wait after a reset.
  let skipped = false
  while (!signal.aborted) {
    // The state and the live mark of this subscription. A reset starts both
    // again, as the history after it is new.
    let state: SessionInfo["state"] | null = null
    let live = false
    let liveAt = 0
    let reset = false
    // The body ended with no error after `live`.
    let clean = false
    const from: Cursor | null = cursor
    try {
      let first = true
      on.start?.()
      for await (const frame of source.subscribe(from, signal, on.heard)) {
        if (signal.aborted) return
        if (first) {
          first = false
          on.connection("open")
        }
        // A host can send the clock and the state before a read that fails,
        // so only an event shows at once that the stream works. The live
        // mark shows it only when the stream then lasts (below).
        if (frame.type === "event") {
          delay = firstRetryMs
          cursor = frame.cursor
        } else if (frame.type === "session") state = frame.state
        else if (frame.type === "live") {
          live = true
          liveAt = clock.now()
        } else if (frame.type === "reset") {
          cursor = null
          state = null
          live = false
          reset = true
        }
        // A host event kind is the host's own: the reducer keeps each event
        // that it does not know as an item.
        on.frame(frame as SessionFrame)
      }
      // A close in the middle of the replay is not the end, even when the
      // session has ended: the page does not have the whole history yet.
      if (state === "ended" && live) {
        on.connection("closed")
        return
      }
      clean = true
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof SessionGoneError) {
        on.connection("not_found")
        return
      }
    }
    if (signal.aborted) return
    // A stream that lasted a keepalive gap after `live` worked, so the next
    // try waits the first delay.
    const lasted = live && clock.now() - liveAt >= rotationMinMs
    if (lasted) delay = firstRetryMs
    if (!(clean && lasted)) on.connection("connecting")
    // A reset of a cursor subscribes again at once, with no wait. A
    // reset from the start itself waits, and so does a reset right after a
    // skipped wait, so a host that resets each time does not get a tight
    // loop. A stream that lasted clears that mark, so a long stream that
    // starts with a reset does not make the next one wait.
    if (lasted) skipped = false
    if (reset && from !== null && !skipped) {
      skipped = true
      continue
    }
    skipped = false
    await clock.sleep(delay, signal)
    delay = Math.min(delay * 2, maxRetryMs)
  }
}

/**
 * The state of one session, built from its source. The subscription starts
 * again when `source` changes, but the state does not reset, so the caller
 * passes a key of the session to the component that uses it, and one source
 * object per session.
 */
export function useSession<E extends { type: string }>(
  source: SessionSource<E>,
): {
  view: SessionView
  connection: Connection
  /** Sends a draft through the source. Null when the host has no send. */
  send:
    | ((draft: Draft, how: "auto" | "steer" | "interrupt") => Promise<void>)
    | null
  /**
   * Removes a queued draft through the source, by its id in the queue. Null
   * when the host has no remove. A removed draft does not show as sending
   * when it leaves the queue.
   */
  removeQueued: ((id: string) => Promise<void>) | null
} {
  const [view, dispatch] = React.useReducer(
    reduceSessionView,
    undefined,
    initialSessionView,
  )
  const [connection, setConnection] = React.useState<Connection>("connecting")

  React.useEffect(() => {
    const controller = new AbortController()
    void follow(source, controller.signal, {
      frame: (frame) => dispatch({ type: "frame", frame, at: Date.now() }),
      connection: setConnection,
    })
    return () => controller.abort()
  }, [source])

  const send = React.useMemo(() => {
    const sendTo = source.send?.bind(source)
    if (sendTo === undefined) return null
    return async (draft: Draft, how: "auto" | "steer" | "interrupt") => {
      dispatch({ type: "sent", draft })
      try {
        await sendTo(draft, how)
      } catch (error) {
        dispatch({ type: "send failed", id: draft.id })
        throw error
      }
    }
  }, [source])

  const removeQueued = React.useMemo(() => {
    const removeFrom = source.removeQueued?.bind(source)
    if (removeFrom === undefined) return null
    return async (id: string) => {
      // Before the call: the frame that drops the draft can come first.
      dispatch({ type: "removed", id })
      try {
        await removeFrom(id)
      } catch (error) {
        dispatch({ type: "remove failed", id })
        throw error
      }
    }
  }, [source])

  return { view, connection, send, removeQueued }
}
