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
  withOutbox,
  type Connection,
  type EarlierTurns,
  type OpenCard,
  type Outgoing,
  type ThreadItem as TurnItem,
  type SavedLog,
  type ThreadLog,
  type ThreadRow,
  type ThreadStatus,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { plainTitle, type SessionInfo } from "@jrnxf/tiller/chat/protocol"
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { AppState } from "react-native"

import { useClockValue } from "../home/clock"
import { readsOf } from "../machines/client"
import { draftKey } from "./drafts"
import { outgoing, useOutgoing } from "./send"

import type { OpenMachine } from "../machines/store"

/** The machine takes it now, so it shows at its place in the thread. */
export const isOnItsWay = ({ state }: Outgoing) =>
  state === "sending" || state === "accepted"

type Primed = {
  key: string
  /** Null when it took too long. */
  log: ThreadLog | null
  /** The message that started the thread. */
  message: Outgoing["command"] | null
}

let primed: Primed | null = null
const primedOf = (machine: string, thread: string) =>
  primed?.key === draftKey(machine, thread) ? primed : null

/**
 * What the app has of a thread that it just started. Its screen takes it, so
 * the first frame has the thread, or its message when the log is slow.
 */
export const primedLogs = {
  give(machine: string, thread: string, { log, message }: Omit<Primed, "key">) {
    primed = { key: draftKey(machine, thread), log, message }
  },
  of: (machine: string, thread: string) =>
    primedOf(machine, thread)?.log ?? null,
  /** The message, which stands in for a log that is not here yet. */
  messageOf(machine: string, thread: string) {
    const one = primedOf(machine, thread)
    return one === null || one.log !== null ? null : one.message
  },
  drop(machine: string, thread: string) {
    if (primedOf(machine, thread) !== null) primed = null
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

/** Keeps the log of the open thread on this phone, as the web app does. */
function useKeptThread(
  { saved }: OpenMachine,
  thread: string,
  {
    log,
    connection,
    inStepAt,
    sureAt,
  }: Pick<
    ReturnType<typeof useThreadLog>,
    "log" | "connection" | "inStepAt" | "sureAt"
  >,
) {
  const follow = useRef<ReturnType<typeof saved.follow> | null>(null)
  useEffect(() => {
    const one = saved.follow(thread)
    follow.current = one
    // iOS can end an app in the background with no more word.
    const listener = AppState.addEventListener("change", (state) => {
      if (state !== "active") one.flush()
    })
    return () => {
      listener.remove()
      one.stop()
      follow.current = null
    }
  }, [saved, thread])
  const wasInStepAt = useRef(inStepAt)
  useEffect(() => {
    const one = follow.current
    if (one === null) return
    if (connection === "not_found") {
      void saved.forget(thread)
      return
    }
    if (log.entries.length === 0) return
    one.keep(log, sureAt())
    // The machine can stay away.
    if (wasInStepAt.current === null && inStepAt !== null) one.flush()
    wasInStepAt.current = inStepAt
  }, [saved, thread, log, connection, inStepAt, sureAt])
}

export type ThreadView = {
  connection: Connection
  /** The messages that are not in the log, with what the outbox has. */
  sending: readonly Outgoing[]
  /** When the log was last in step. Null while it is. */
  inStepAt: number | null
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
  children: ReadonlySet<string>,
  saved: SavedLog | null,
  isOff: boolean,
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
  const read = useThreadLog(source, history, primed, saved)
  const { log, connection, earlier, inStepAt } = read
  useKeptThread(machine, id, read)
  const key = draftKey(machine.key, id)
  const sent = useOutgoing(key)
  const { outbox } = machine
  const waiting = useSyncExternalStore(outbox.subscribe, outbox.snapshot)
  const { entries, state: said } = log
  const sending = useMemo(
    () =>
      withOutbox(sent, waiting, {
        thread: id,
        entries,
        state: said,
        away: isOff,
      }),
    [sent, waiting, id, entries, said, isOff],
  )
  // A message of an earlier run, too, stays on the screen between the answer
  // of the machine and the stream.
  useEffect(() => {
    if (sending === sent) return
    outgoing.change(key, (all) =>
      withOutbox(all, outbox.snapshot(), {
        thread: id,
        entries,
        state: said,
        away: isOff,
      }),
    )
  }, [sending, sent, key, outbox, id, entries, said, isOff])
  const placed = useMemo(
    () =>
      sending.filter(
        (one) =>
          one.place !== undefined &&
          isOnItsWay(one) &&
          !outgoingLanded(one, log.entries, log.state),
      ),
    [sending, log.entries, log.state],
  )
  const early = sending.findLast(
    (one) => one.place === "turn" && isOnItsWay(one),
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
  const start = threadStartOf(log.entries)
  // A tail has no start, so the summary says what a branch copied.
  const copied = (summary?.branchOf ?? start?.branchOf)?.copied ?? 0
  const turns = useMemo(
    () => threadTurns({ log: shown, now, placeFolder, copied }, turnsCache),
    [shown, now, placeFolder, copied, turnsCache],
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
    sending,
    inStepAt,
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
    isReady: log.live || log.entries.length > 0 || sending.length > 0,
    now,
  }
}
