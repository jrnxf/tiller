// The log of one protocol thread in the browser: its entries in seq order,
// and a run view for each turn. The runner tags each entry of a turn with
// the id of the turn (`turnId` on the wire), and the entries of two turns
// can interleave: a stopped turn writes its `result` after the
// `user.message` of the next turn. So the log keeps one run view per turn,
// and routes each delta to the turn of its step. The steps of a thread
// never repeat a number (the driver saves `nextStep`), so a step names one
// turn. The reducer is pure (no React, no DOM), so `bun test` covers it.
// `useThreadLog` at the end is the React hook that feeds it from a source.
import * as React from "react"

import {
  entryFrame,
  frameBytes,
  type ApiCommandDelta,
  type ApiRunDelta,
  type ApiToolOutput,
  type Cursor,
  type Entry,
  type HistoryPage,
  PAGE_TURNS_MAX,
  type SessionEvent,
  type SessionFrame,
  type SessionInfo,
  type SessionSource,
} from "../protocol"
import { seqOf, turnOf } from "./entry-frame"
import {
  initialRunView,
  isRunEvent,
  reduceRunView,
  type Connection,
  type RunStreamFrame,
  type RunView,
  type StoredFrame,
} from "./run-stream"
import { follow } from "./session-stream"

/** One stored entry of the log of a thread. */
export type ThreadEntry = {
  seq: number
  /** When the log took it, on the clock of the runner. */
  at: number | null
  /** The turn of the entry. Null for an entry between two turns. */
  turn: string | null
  event: SessionEvent
}

export type ThreadLog = {
  /** The cursor of the last entry. A new subscription starts from it. */
  cursor: Cursor | null
  /** The entries, in seq order, each once. */
  entries: readonly ThreadEntry[]
  /** The run events of each turn, with their deltas, by turn id. */
  turns: ReadonlyMap<string, RunView>
  /** The turn of each step, from its `step.start`. */
  stepTurn: ReadonlyMap<number, string>
  /**
   * The live frames of the steps with no `step.start` yet, in order. A live
   * frame goes out at once, and an entry only after the store holds it, so the
   * first words of a step can come before its start.
   */
  early: readonly EarlyFrame[]
  /**
   * The state of the thread from its last `session` frame. Null until the first
   * one.
   */
  state: SessionInfo | null
  /** True once the replay is complete. */
  live: boolean
  /** The clock of the runner less the clock of the browser. */
  clockOffsetMs: number
  /**
   * The cursor of the page before the first entry (thread protocol 5.13 and
   * 5.14): from the `gap` of a tail stream, then from each page. Null when
   * the log holds its entries from `seq` 1.
   */
  before: Cursor | null
  /** The count of turns before the first entry, from the gap or a page. */
  earlier: number
  /**
   * The log started from the saved copy of the device (`savedLog`). The view
   * then draws its turns before the stream is live. A reset ends it.
   */
  copied: boolean
}

/** A live frame of a step whose `step.start` has not come. */
type EarlyFrame = { step: number; frame: RunStreamFrame }

/**
 * The most frames that wait for the start of their step. The start comes
 * within a round trip of the line of the runner, so only a step whose start
 * is before the tail of the log fills this. The oldest frame goes first.
 */
const EARLY_FRAMES = 1000

export function initialThreadLog(): ThreadLog {
  return {
    cursor: null,
    entries: [],
    turns: new Map(),
    stepTurn: new Map(),
    early: [],
    state: null,
    live: false,
    clockOffsetMs: 0,
    before: null,
    earlier: 0,
    copied: false,
  }
}

/** A log of the saved copy: what a page needs to draw it and to go on. */
export type SavedLog = {
  /** The log as the page held it. It is not live. */
  log: ThreadLog
  /** When the copy was last in step with its source, in ms of this device. */
  inStepAt: number
}

/**
 * The log of a page from entries that the device kept: a tail after the
 * entry `before`, or the whole log with `before` null.
 */
export function savedLog(kept: {
  cursor: Cursor
  before: Cursor | null
  earlier: number
  entries: readonly Entry[]
  state: SessionInfo | null
}): ThreadLog {
  const page = { entries: [...kept.entries], before: kept.before }
  const log = onPage({ ...initialThreadLog(), copied: true }, null, {
    ...page,
    turns: kept.earlier,
  })
  return { ...log, cursor: kept.cursor, state: kept.state }
}

/** The entry of the log of the runner that an entry frame came from. */
export function entryOf(entry: ThreadEntry): Entry {
  const {
    seq: _seq,
    loggedAt: _at,
    turnId: _turn,
    ...event
  } = entry.event as SessionEvent & Record<string, unknown>
  return {
    seq: entry.seq,
    at: entry.at ?? 0,
    ...(entry.turn === null ? {} : { turn: entry.turn }),
    event: event as Entry["event"],
  }
}

export type ThreadLogAction =
  | {
      type: "frame"
      frame: SessionFrame
      /** The browser clock when the frame came. */
      at?: number
    }
  | {
      /**
       * Frames that came one after the other, in order. The reducer gives
       * the same log as one `frame` action for each, but copies the entries
       * once for the batch, not once for each frame.
       */
      type: "frames"
      frames: readonly { frame: SessionFrame; at?: number }[]
    }
  | {
      /**
       * A history page (thread protocol 5.14), asked with the cursor `from`.
       * A page of a cursor that the log no longer holds as `before` (a
       * reset came, or the page came twice) changes nothing.
       */
      type: "page"
      from: Cursor
      page: HistoryPage
    }

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function onTurn(
  log: ThreadLog,
  turn: string,
  frame: RunStreamFrame,
): ThreadLog {
  const current = log.turns.get(turn) ?? {
    ...initialRunView(),
    clockOffsetMs: log.clockOffsetMs,
  }
  const view = reduceRunView(current, frame)
  if (view === current && log.turns.has(turn)) return log
  const turns = new Map(log.turns)
  turns.set(turn, view)
  return { ...log, turns }
}

function onStep(
  log: ThreadLog,
  step: number,
  frame: RunStreamFrame,
): ThreadLog {
  const turn = log.stepTurn.get(step)
  if (turn !== undefined) return onTurn(log, turn, frame)
  const early = [...log.early, { step, frame }].slice(-EARLY_FRAMES)
  return { ...log, early }
}

/**
 * A log that a run of entries changes in place. It copies the entries, the
 * step turns and the run views at their first change, and `endFold` gives
 * the new log. So a replay of n entries copies each part once per batch,
 * not once per entry: a copy per entry made a long replay quadratic.
 */
type Fold = {
  readonly base: ThreadLog
  cursor: Cursor | null
  entries: ThreadEntry[] | null
  stepTurn: Map<number, string> | null
  early: readonly EarlyFrame[]
  turns: Map<string, RunView> | null
}

function foldOf(log: ThreadLog): Fold {
  return {
    base: log,
    cursor: log.cursor,
    entries: null,
    stepTurn: null,
    early: log.early,
    turns: null,
  }
}

function endFold(fold: Fold): ThreadLog {
  const { base } = fold
  return {
    ...base,
    cursor: fold.cursor,
    entries: fold.entries ?? base.entries,
    stepTurn: fold.stepTurn ?? base.stepTurn,
    early: fold.early,
    turns: fold.turns ?? base.turns,
  }
}

/** Adds the entry of an event frame. A repeat only moves the cursor. */
function addEvent(
  fold: Fold,
  frame: Extract<SessionFrame, { type: "event" }>,
): void {
  fold.cursor = frame.cursor
  const raw = frame.event as SessionEvent & Record<string, unknown>
  const seq = seqOf(raw, frame.cursor)
  const last = (fold.entries ?? fold.base.entries).at(-1)
  // A replay from a cursor gives each entry once. A repeat changes nothing.
  if (seq === null || (last !== undefined && seq <= last.seq)) return
  const turn = turnOf(raw)
  const at = num(raw.loggedAt) ?? num(raw.at)
  const entry: ThreadEntry = { seq, at, turn, event: raw }
  fold.entries ??= fold.base.entries.slice()
  fold.entries.push(entry)
  addRun(fold, entry)
}

function onEvent(
  log: ThreadLog,
  frame: Extract<SessionFrame, { type: "event" }>,
): ThreadLog {
  const fold = foldOf(log)
  addEvent(fold, frame)
  return endFold(fold)
}

/** Gives a run event of an entry to the run view of its turn. */
function addRun(fold: Fold, entry: ThreadEntry): void {
  const { seq, at, turn, event } = entry
  if (turn === null || !isRunEvent(event)) return
  let early: readonly EarlyFrame[] = []
  if (event.type === "step.start") {
    const step = num((event as Record<string, unknown>).step)
    if (step !== null) {
      fold.stepTurn ??= new Map(fold.base.stepTurn)
      fold.stepTurn.set(step, turn)
      early = fold.early.filter((one) => one.step === step)
      if (early.length > 0) {
        fold.early = fold.early.filter((one) => one.step !== step)
      }
    }
  }
  const turns = fold.turns ?? fold.base.turns
  const current = turns.get(turn) ?? {
    ...initialRunView(),
    clockOffsetMs: fold.base.clockOffsetMs,
  }
  const data = { ...event, seq, loggedAt: at ?? undefined } as StoredFrame
  let view = reduceRunView(current, { event: event.type, id: seq, data })
  for (const { frame } of early) view = reduceRunView(view, frame)
  if (view === current && turns.has(turn)) return
  fold.turns ??= new Map(fold.base.turns)
  fold.turns.set(turn, view)
}

/**
 * Folds frames in order. A run of event frames shares one fold, and each
 * other frame takes the reducer of one frame.
 */
function onFrames(
  log: ThreadLog,
  frames: readonly { frame: SessionFrame; at?: number }[],
): ThreadLog {
  let next = log
  let fold: Fold | null = null
  for (const { frame, at } of frames) {
    if (frame.type === "event") {
      fold ??= foldOf(next)
      addEvent(fold, frame)
      continue
    }
    if (fold !== null) {
      next = endFold(fold)
      fold = null
    }
    next = reduceThreadLog(next, { type: "frame", frame, at })
  }
  return fold === null ? next : endFold(fold)
}

function deltaFrame(
  frame: Extract<SessionFrame, { type: "delta" }>,
  at: number | undefined,
): RunStreamFrame {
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
  return { event: data.type, data, at }
}

/**
 * Puts a history page before the entries. Each entry gets the shape of an
 * entry frame, so a page and the stream give the same entry. A turn that
 * the page touches gets its run view again from all its entries in `seq`
 * order: a stopped turn can write its `result` after the start of the next
 * turn, so the stream can hold the end of a turn whose start the page holds.
 */
function onPage(
  log: ThreadLog,
  from: Cursor | null,
  page: HistoryPage,
): ThreadLog {
  if (log.before !== from) return log
  const first = log.entries[0]?.seq ?? Number.POSITIVE_INFINITY
  const added: ThreadEntry[] = page.entries
    .filter((entry) => entry.seq < first)
    .map((entry) => ({
      seq: entry.seq,
      at: entry.at,
      turn: entry.turn ?? null,
      event: entryFrame(entry) as SessionEvent,
    }))
  const touched = new Set(
    added.flatMap((entry) => (entry.turn === null ? [] : [entry.turn])),
  )
  const entries = [...added, ...log.entries]
  const fold = foldOf({
    ...log,
    entries,
    turns: new Map([...log.turns].filter(([turn]) => !touched.has(turn))),
    before: page.before,
    earlier: page.turns,
  })
  for (const entry of entries) {
    if (entry.turn !== null && touched.has(entry.turn)) addRun(fold, entry)
  }
  return endFold(fold)
}

export function reduceThreadLog(
  log: ThreadLog,
  action: ThreadLogAction,
): ThreadLog {
  if (action.type === "page") return onPage(log, action.from, action.page)
  if (action.type === "frames") return onFrames(log, action.frames)
  const { frame, at } = action
  switch (frame.type) {
    case "event":
      return onEvent(log, frame)
    case "delta":
      return onStep(log, frame.step, deltaFrame(frame, at))
    case "snapshot": {
      let next = log
      const { block, toolOutputs } = frame.open
      if (block !== null) {
        const data: ApiRunDelta = {
          type: block.kind === "text" ? "text.delta" : "thinking.delta",
          step: block.step,
          text: block.text,
          snapshot: true,
        }
        next = onStep(next, block.step, { event: data.type, data })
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
        next = onStep(next, output.step, { event: data.type, data })
      }
      return next
    }
    case "session": {
      const { type: _, commandsKept, ...state } = frame
      // A runner that sends the slash command list only when it changes
      // marks a frame with no list, which keeps the last one.
      const commands =
        state.commands ?? (commandsKept ? log.state?.commands : undefined)
      return {
        ...log,
        state: commands === undefined ? state : { ...state, commands },
      }
    }
    case "live":
      return log.live ? log : { ...log, live: true }
    case "clock": {
      if (at === undefined) return log
      const clockOffsetMs = frame.now - at
      const clock: RunStreamFrame = {
        event: "clock",
        data: { type: "clock", now: frame.now },
        at,
      }
      const turns = new Map(
        [...log.turns].map(([id, view]) => [id, reduceRunView(view, clock)]),
      )
      // The clock is the first frame of each stream. The stream before it
      // lost what came between the two, and the snapshot of this one holds
      // the whole text, so the frames that wait go.
      return { ...log, clockOffsetMs, turns, early: [] }
    }
    case "reset":
      return initialThreadLog()
    // The first frame of a tail stream: the log holds the tail, and a page
    // of history gives the turns before it (thread protocol 5.13).
    case "gap":
      return log.entries.length > 0
        ? log
        : { ...log, before: frame.before, earlier: frame.turns }
    // The runner writes no end frame: a thread takes new turns for its
    // whole life.
    case "end":
      return log
  }
}

/**
 * The time that the frames of a replay gather before one dispatch. A long
 * thread replays in about a second, so the view draws a few times while it
 * loads and not once for each network read.
 */
const replayBatchMs = 100

/**
 * Reads the stream of a thread until it is live, and gives its log, or null
 * when it is not live within `timeoutMs`. The new thread page waits for it
 * before it opens the thread, so the view has the thread in its first frame
 * and draws no skeleton, no empty composer and no "Reconnecting".
 */
export async function primeThreadLog(
  source: SessionSource,
  timeoutMs: number,
  /** The log that the device holds: the read goes on from its cursor. */
  from: ThreadLog = initialThreadLog(),
): Promise<ThreadLog | null> {
  const controller = new AbortController()
  let log = from
  const live = new Promise<void>((resolve) => {
    void follow(
      source,
      controller.signal,
      {
        frame: (frame) => {
          log = reduceThreadLog(log, { type: "frame", frame, at: Date.now() })
          if (log.live) resolve()
        },
        connection: () => {},
      },
      undefined,
      from.cursor,
    ).finally(resolve)
    setTimeout(resolve, timeoutMs)
  })
  await live
  controller.abort()
  return log.live ? log : null
}

/**
 * Loads a history page of the thread (thread protocol 5.14). With no `turns`,
 * the source gives a page of its own size.
 */
export type LoadHistory = (
  before: Cursor,
  signal: AbortSignal,
  turns?: number,
) => Promise<HistoryPage>

/** True for the page that holds the place that a view opens at. */
export type HoldsPlace = (page: HistoryPage) => boolean

/**
 * The bytes that a long load gathers before the view draws them. One draw of
 * 300 turns of 30 KB froze the window for 14s, and draws of this size freeze
 * it for 1s each. A log of 300 small turns takes about 5 draws.
 */
const DRAW_BYTES = 300_000

/** The turns before the first entry of a tail, and their load. */
export type EarlierTurns = {
  /** The count of turns before the first entry, from the gap or a page. */
  count: number
  /** True while a page loads. */
  loading: boolean
  /** True when the last load failed. A new `load` tries again. */
  failed: boolean
  /**
   * Loads the next page, once: a second call while it loads does nothing.
   * With `holds`, it loads more pages at a time: back to the one that holds
   * the place, or up to `DRAW_BYTES`. The caller asks again for the rest. A
   * call with no `holds` takes the place of such a long load.
   */
  load(holds?: HoldsPlace): void
  /** Ends a load with `holds`. The pages that came go into the log. */
  stop(): void
}

/**
 * The log of one thread, followed from its source: it subscribes, and
 * subscribes again from its last cursor when the frames end. The caller
 * keys the component by the thread, and passes one source per thread.
 * With `history`, `earlier` loads the turns before a tail, one page at a
 * time. It is null when the log holds its entries from `seq` 1.
 */
export function useThreadLog(
  source: SessionSource,
  history?: LoadHistory,
  /**
   * A log that `primeThreadLog` read up to `live`, so the view draws the
   * whole thread in its first frame. The stream then replays from the
   * start, and the reducer drops each entry that the log holds.
   */
  primed: ThreadLog | null = null,
  /**
   * The copy of the thread on this device. The view draws it in its first
   * frame, and the stream goes on from its cursor.
   */
  saved: SavedLog | null = null,
): {
  log: ThreadLog
  connection: Connection
  earlier: EarlierTurns | null
  /**
   * When the log was last in step with its source, in ms of this device.
   * Null while it is in step, and before it ever was.
   */
  inStepAt: number | null
  /** The same time, also while the log is in step: the last sign of it. */
  sureAt: () => number | null
} {
  const [log, dispatch] = React.useReducer(
    reduceThreadLog,
    primed ?? saved?.log ?? null,
    (first) => first ?? initialThreadLog(),
  )
  // A log that the view can draw says "Reconnecting" only after a try that
  // failed.
  const [connection, setConnection] = React.useState<Connection>(
    primed === null && saved === null ? "connecting" : "open",
  )
  // The stream reached `live` and did not end since. `log.live` stays true
  // while a new stream still catches up.
  const [inStep, setInStep] = React.useState(false)
  const [lastInStep, setLastInStep] = React.useState(() =>
    primed === null ? (saved?.inStepAt ?? null) : Date.now(),
  )
  const sure = React.useRef(lastInStep)
  const sureAt = React.useCallback(() => sure.current, [])
  // The cursor of the copy, for the first try of each stream.
  const [start] = React.useState(() =>
    primed === null ? (saved?.log.cursor ?? null) : null,
  )
  React.useEffect(() => {
    const controller = new AbortController()
    // A replay sends thousands of frames in a burst, and each dispatch
    // folds and draws the view. So frames go in batches: one dispatch for
    // the frames of one task once the stream is live, and one for each
    // `replayBatchMs` while it replays. A message port, as the scheduler of
    // React uses: a timer waits up to 1s in a hidden tab.
    let pending: { frame: SessionFrame; at: number }[] = []
    let live = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let posted = false
    const flush = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      posted = false
      const frames = pending
      pending = []
      if (frames.length > 0 && !controller.signal.aborted) {
        dispatch({ type: "frames", frames })
      }
    }
    const channel = new MessageChannel()
    channel.port1.addEventListener("message", flush)
    channel.port1.start()
    // This stream reached `live`.
    let current = false
    // The source tells of each part of its stream. The page can see the end
    // of a stream long after the machine went away (a phone that slept, a
    // machine with no power), so only the last part gives a sure time.
    let hears = false
    const heard = () => {
      hears = true
      if (current) sure.current = Date.now()
    }
    const behind = () => {
      if (!current) return
      current = false
      if (!hears) sure.current = Date.now()
      setLastInStep(sure.current)
      setInStep(false)
    }
    const onFrame = (frame: SessionFrame) => {
      pending.push({ frame, at: Date.now() })
      if (frame.type === "live") {
        live = true
        current = true
        sure.current = Date.now()
        setInStep(true)
      } else if (frame.type === "reset") {
        live = false
        behind()
      }
      if (live) {
        if (!posted) channel.port2.postMessage(null)
        posted = true
      } else {
        timer ??= setTimeout(flush, replayBatchMs)
      }
    }
    const onConnection = (next: Connection) => {
      if (next !== "open") behind()
      setConnection(next)
    }
    void follow(
      source,
      controller.signal,
      { frame: onFrame, connection: onConnection, start: behind, heard },
      undefined,
      start,
    )
    return () => {
      controller.abort()
      behind()
      if (timer !== null) clearTimeout(timer)
      channel.port1.close()
    }
  }, [source, start])
  // The cursor of the page that loads, and of the page whose load failed.
  // A page that lands moves `before`, so the load of that cursor ends.
  const [asked, setAsked] = React.useState<{
    from: Cursor
    holds: HoldsPlace | undefined
  } | null>(null)
  const [failed, setFailed] = React.useState<Cursor | null>(null)
  React.useEffect(() => {
    if (asked === null || history === undefined) return
    const { from, holds } = asked
    const controller = new AbortController()
    const { signal } = controller
    // The pages that came and are not in the log yet, as one page. The view
    // then draws a few times. A view that drew after each page of 5 turns took
    // 9s to a hit 300 turns back.
    let read: HistoryPage | null = null
    let bytes = 0
    const land = () => {
      if (read !== null) dispatch({ type: "page", from, page: read })
      read = null
    }
    const readBack = async () => {
      const turns = holds === undefined ? undefined : PAGE_TURNS_MAX
      let next: Cursor | null = from
      while (next !== null) {
        const page: HistoryPage = await history(next, signal, turns)
        if (signal.aborted) return
        const later: readonly Entry[] = read?.entries ?? []
        read = { ...page, entries: [...page.entries, ...later] }
        bytes += frameBytes(page.entries)
        next =
          holds === undefined || holds(page) || bytes >= DRAW_BYTES
            ? null
            : page.before
      }
      land()
    }
    readBack().catch(() => {
      if (signal.aborted) return
      // The pages before the failure stay, so the retry goes on after them.
      setFailed(read?.before ?? from)
      setAsked(null)
      land()
    })
    return () => {
      controller.abort()
      // A long load that stops part-way keeps what came.
      land()
    }
  }, [asked, history])
  const { before } = log
  const load = React.useCallback(
    (holds?: HoldsPlace) => {
      if (before === null) return
      setFailed(null)
      setAsked((now) =>
        now?.from === before && (now.holds === undefined || holds !== undefined)
          ? now
          : { from: before, holds },
      )
    },
    [before],
  )
  const stop = React.useCallback(
    () => setAsked((now) => (now?.holds === undefined ? now : null)),
    [],
  )
  const earlier = React.useMemo(
    () =>
      history === undefined || before === null
        ? null
        : {
            count: log.earlier,
            loading: asked?.from === before,
            failed: failed === before,
            load,
            stop,
          },
    [history, before, log.earlier, asked, failed, load, stop],
  )
  const inStepAt = log.live && inStep ? null : lastInStep
  return { log, connection, earlier, inStepAt, sureAt }
}
