// The state of one open thread: its log, its turns and its words. It follows
// the thread view of the web app (web/src/components/thread/thread-view.tsx).
import {
  createThreadItemsCache,
  createThreadTurnsCache,
  limitChangesOf,
  openCardOf,
  outgoingLanded,
  threadItems,
  threadStartOf,
  threadStatus,
  threadTitle,
  threadTurns,
  turnKeys,
  useThreadLog,
  withEarly,
  withEarlySteers,
  type Connection,
  type EarlierTurns,
  type OpenCard,
  type Outgoing,
  type ThreadItem as TurnItem,
  type ThreadLog,
  type ThreadRow,
  type ThreadStatus,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { plainTitle, type SessionInfo } from "@jrnxf/tiller/chat/protocol"
import { useEffect, useMemo, useState } from "react"

import { useClockValue } from "../home/clock"
import { readsOf } from "../machines/client"
import { draftKey } from "./drafts"

import type { OpenMachine } from "../machines/store"

let primedLog: { key: string; log: ThreadLog } | null = null

/**
 * The log of a thread that the app just started. Its screen takes it, so the
 * first frame has the thread.
 */
export const primedLogs = {
  give(machine: string, thread: string, log: ThreadLog) {
    primedLog = { key: draftKey(machine, thread), log }
  },
  of: (machine: string, thread: string) =>
    primedLog?.key === draftKey(machine, thread) ? primedLog.log : null,
  drop(machine: string, thread: string) {
    if (primedLog?.key === draftKey(machine, thread)) primedLog = null
  },
}

/** The clock of the runner, each second while a turn runs. */
function useRunnerNow(
  working: boolean,
  offsetMs: number,
  changes: readonly number[],
): number {
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (!working) return
    const step = () => setTick(Date.now())
    step()
    const timer = setInterval(step, 1000)
    return () => clearInterval(timer)
  }, [working])
  // The time of each change, on the clock of the phone.
  const wakes = useMemo(
    () => changes.map((at) => at - offsetMs).toSorted((a, b) => a - b),
    [changes, offsetMs],
  )
  const passed = useClockValue((now) => wakes.filter((at) => at <= now).length)
  const next = wakes[passed]
  // A tick that is ahead of the clock does not pass a change alone.
  const held = next === undefined ? tick : Math.min(tick, next - 1)
  return Math.max(held, wakes[passed - 1] ?? -Infinity) + offsetMs
}

export type ThreadView = {
  connection: Connection
  earlier: EarlierTurns | null
  /** Each item with a key that stays when the stream returns a message. */
  items: readonly { key: string; item: TurnItem }[]
  log: ThreadLog
  turns: readonly ThreadTurn[]
  /** The log with the messages on their way in it. */
  state: SessionInfo | null
  status: ThreadStatus
  card: OpenCard | null
  title: string
  provider: string | null
  /** True once there is something to draw. */
  isReady: boolean
  now: number
}

export function useThreadView(
  machine: OpenMachine,
  id: string,
  summary: ThreadRow | null,
  sending: readonly Outgoing[],
  children: ReadonlySet<string>,
): ThreadView {
  const [{ source, history }] = useState(() => {
    const reads = readsOf(machine)
    return {
      source: reads.thread(id),
      history: (before: string, signal: AbortSignal, turns?: number) =>
        reads.history(id, before, signal, turns),
    }
  })
  const [primed] = useState(() => primedLogs.of(machine.key, id))
  useEffect(() => primedLogs.drop(machine.key, id), [machine.key, id])
  const { log, connection, earlier, inStepAt } = useThreadLog(
    source,
    history,
    primed,
  )
  const placed = useMemo(
    () =>
      sending.filter(
        (one) =>
          one.place !== undefined &&
          one.state !== "refused" &&
          !outgoingLanded(one, log.entries, log.state),
      ),
    [sending, log.entries, log.state],
  )
  const early = sending.findLast(
    (one) => one.place === "turn" && one.state !== "refused",
  )
  const shown = useMemo(() => {
    const view = withEarly(log, early ?? null)
    return withEarlySteers(
      view.log,
      placed.filter((one) => one.place === "steer"),
    )
  }, [log, early, placed])
  const { state } = shown
  const isWorking = state?.state === "running" || state?.state === "waiting"
  const changes = useMemo(() => limitChangesOf(log.entries), [log.entries])
  const clock = useRunnerNow(isWorking, log.clockOffsetMs, changes)
  // With no connection the clock of a turn stops: no one knows if it runs.
  const now = log.live || inStepAt === null ? clock : Math.min(clock, inStepAt)
  const placeFolder = summary?.place.folder ?? null
  const [turnsCache] = useState(createThreadTurnsCache)
  const turns = useMemo(
    () => threadTurns({ log: shown, now, placeFolder }, turnsCache),
    [shown, now, placeFolder, turnsCache],
  )
  const [itemsCache] = useState(createThreadItemsCache)
  const items = useMemo(() => {
    const keys = turnKeys(turns)
    const keyOf = new Map(turns.map((turn, index) => [turn.id, keys[index]]))
    return threadItems(turns, children, itemsCache).map((item) => ({
      key: keyOf.get(item.turn.id) ?? item.id,
      item,
    }))
  }, [turns, children, itemsCache])
  const start = threadStartOf(log.entries)
  const isTail = start === null && log.before !== null
  const title = isTail
    ? (plainTitle(summary?.title) ??
      threadTitle(log.entries.filter((e) => e.event.type !== "user.message")) ??
      "Thread")
    : (threadTitle(log.entries, summary ?? undefined) ??
      plainTitle(summary?.title) ??
      (log.live ? "New thread" : ""))
  return {
    connection,
    earlier,
    items,
    log,
    turns,
    state,
    status: threadStatus(shown, turns),
    card: useMemo(() => openCardOf(log.entries), [log.entries]),
    title,
    provider: start?.provider ?? summary?.provider ?? null,
    // The first message of a new thread shows before its log is here.
    isReady: log.live || log.entries.length > 0 || early !== undefined,
    now,
  }
}
