// The run tracker (automations spec 5.4 and 5.11). The hub copies the thread
// of each run, so the service reads there what a run did: when it started,
// what it asks the owner, how its turn ended, and which note it left for the
// next run (spec 5.8). No frame of the line tells it.
//
// After each write of the copy or of the mailbox, the bus names the thread.
// One check of a thread runs at a time, as in the push of runner threads
// (platform/notify/thread-push.ts). The fire of an automation makes the same
// check of its open run first, and a start of the service checks every open
// run. So a write that the tracker missed never leaves a run open for good.

import {
  AUTOMATION_NOTE_MAX_BYTES,
  type AutomationNoteEvent,
  EMPTY_QUIET_FOLD,
  type Entry,
  foldQuiet,
  foldTurn,
  quietReason,
  type Refusal,
  RESUMED_SUBTYPE,
  type ResultEvent,
  type ThreadState,
  type ThreadSummary,
  type TurnEndFacts,
  turnEndFacts,
} from "@jrnxf/tiller/chat/protocol"

import {
  addAskJobIn,
  addExpireJobIn,
  ASK_AGAIN_MS,
  endAskJobIn,
  wakeEventsIn,
} from "../db/automation-jobs"
import {
  columnText,
  detailOf,
  endRunIn,
  failRunIn,
  lockAutomationIn,
  readCommandIn,
  readOpenRuns,
  readRunIn,
  readRunnerIn,
  removeCommandsIn,
  setRunAskIn,
  startRunIn,
  type AutomationRunRow,
  type HeldRunCommand,
  type RunEnd,
} from "../db/automation-runs"
import { setAutomationNoteIn } from "../db/automations"
import {
  readCommandMessage,
  readCopyRow,
  readResumedTurn,
  readTurnFacts,
  type CopyListRow,
} from "../db/copy-reads"
import { inTransaction, ormOf } from "../db/transaction"
import { asksOf, waitedUntil, type OpenAsk, type RunAsks } from "./asks"
import { publishAutomationChange } from "./changes"
import { REFUSED_AT_SEND } from "./send-check"

import type { Db, Orm } from "../db/pool"
import type { CopyBus } from "../hub/bus"

/** A start later than this after its due time has a late mark. */
export const LATE_AFTER_MS = 60_000

/** A run whose thread never comes to the hub ends this long after its due time. */
const NEVER_STARTED_MS = 12 * 3_600_000

// The entries of a turn come right after its receipt, or after the line opens
// again. A runner that sent its whole log, and that the hub still hears this
// long after both, has no message for the run.
const MESSAGE_WAIT_MS = 60_000

// How long a stop waits for the checks that run.
const STOP_WAIT_MS = 1_000

const FAILURE = {
  neverStarted: {
    code: "never_started",
    message: "The command left the hub, and the run did not start.",
  },
  runnerRemoved: {
    code: "runner_removed",
    message: "You removed the Mac before the run ended.",
  },
  threadGone: {
    code: "thread_gone",
    message: "The thread was deleted before the run ended.",
  },
} satisfies Record<string, Refusal>

export type Tracked = {
  /**
   * - held: the command waits for its runner, or for the receipt of it.
   * - works: the runner has it, or can have it.
   * - waits: its turn asks the owner, and nobody answered.
   * - ended: the run has an end.
   */
  state: "held" | "works" | "waits" | "ended"
  /** What the run asks. Only in the state `waits`. */
  ask?: OpenAsk
  /** The row of the run changed. */
  changed: boolean
  /** A refused command left the mailbox, so its thread has news. */
  removed: boolean
}

/**
 * Brings one run up to date with its command and the copy of its thread. The
 * caller holds the lock of the automation, and read `row` under it.
 */
export async function trackRunIn(
  tx: Orm,
  row: AutomationRunRow,
  now: Date,
): Promise<Tracked> {
  const still = (state: Tracked["state"]): Tracked => ({
    state,
    changed: false,
    removed: false,
  })
  if (row.outcome !== null && row.outcome !== "waits") return still("ended")
  const { id, command, thread } = row
  // A command and its thread come together, and a reminder has neither.
  if (command === null || thread === null) return still("works")

  // What the run asked the owner, once its turn is known.
  let asks: RunAsks = { open: null, waitedMs: null }
  let note: RunNote | null = null
  let removed = false
  const ended = async (): Promise<Tracked> => {
    // Only here: a run ends once, and before its automation starts the next
    // one. So a second copy of its entries stores nothing, and the note of an
    // older run never goes over a newer one.
    if (note !== null) await setAutomationNoteIn(tx, row.automationId, note)
    if (row.outcome === "waits") await endAskJobIn(tx, id)
    // The runner can refuse the unarchive and take the message.
    if (await removeCommandsIn(tx, id)) removed = true
    // The events that came during the run get the next one.
    await wakeEventsIn(tx, row.automationId, now)
    return { state: "ended", changed: true, removed }
  }
  // An open ask waited until `at`.
  const fail = async (failure: Refusal, at = now): Promise<Tracked> => {
    await failRunIn(tx, id, failure, now, waitedUntil(asks, at))
    return ended()
  }

  const held = await readCommandIn(tx, command)
  const message = await readCommandMessage(tx, thread, command)
  if (held !== null && message === null) {
    if (held.refusal === null) return still("held")
    if (await canHaveTaken(tx, row, held, now)) {
      // Nothing wakes the tracker when the runner does not have it.
      const at = new Date(now.getTime() + 2 * MESSAGE_WAIT_MS)
      await addExpireJobIn(tx, { id: row.automationId, run: id }, at)
      return still("works")
    }
    return fail(held.refusal)
  }
  if (held !== null && held.refusal !== null) {
    // The runner took it before the hub refused to send it again.
    removed = await removeCommandsIn(tx, id)
  }

  let { startedAt } = row
  if (startedAt === null) {
    // The time of the message is on the clock of the Mac.
    const at = Math.max(message?.at ?? now.getTime(), row.dueAt.getTime())
    startedAt = new Date(Math.min(at, now.getTime()))
    const late = startedAt.getTime() - row.dueAt.getTime()
    await startRunIn(tx, id, startedAt, late > LATE_AFTER_MS ? late : null)
  }
  let changed = row.startedAt === null

  const copy = await readCopyRow({ orm: tx }, thread)
  const goneAt = copy?.copy.goneAt ?? null
  if (message !== null) {
    const turns = await readTurns(tx, thread, message.turn)
    asks = asksOf(turns.entries)
    note = noteOf(turns.entries, row.automationId, now)
    if (turns.end !== null) {
      // The runner closes each ask before it ends the turn.
      const { waitedMs } = asks
      await endRunIn(tx, id, { ...turns.end, waitedMs }, now)
      return ended()
    }
    if (goneAt !== null) return fail(FAILURE.threadGone, goneAt)
  } else {
    if (goneAt !== null) return fail(FAILURE.threadGone)
    const never =
      copy === null
        ? now.getTime() - row.dueAt.getTime() >= NEVER_STARTED_MS
        : sendsNoMessage(copy, command, startedAt)
    if (never) {
      // Such as a message that the owner took out of the queue of the
      // thread. It used nothing, so it has no start.
      await startRunIn(tx, id, null, null)
      return fail(FAILURE.neverStarted)
    }
  }
  if (copy?.removed === true) return fail(FAILURE.runnerRemoved)
  const ask = openAskOf(row, asks, copy)
  if (await setAsk(tx, row, ask, asks.waitedMs)) changed = true
  return ask === null
    ? { state: "works", changed, removed }
    : { state: "waits", ask, changed, removed }
}

/**
 * True while the runner can have a command that the hub refused to send
 * again: the hub sent it once, and the line closed before the receipt. The
 * log of the runner tells, soon after the next line opens. Without this, the
 * history says that the run did not start, and a second one can start beside
 * it.
 */
async function canHaveTaken(
  tx: Orm,
  { command, thread, dueAt }: AutomationRunRow,
  { runner, refusal, sent }: HeldRunCommand,
  now: Date,
): Promise<boolean> {
  if (command === null || thread === null) return false
  if (!sent || refusal?.code !== REFUSED_AT_SEND) return false
  const host = await readRunnerIn(tx, runner)
  if (host === null) return false
  const row = await readCopyRow({ orm: tx }, thread)
  if (row !== null) {
    if (row.removed === true || row.copy.goneAt !== null) return false
    // It has it: the message waits in the queue of the thread.
    if (isQueued(row, command)) return true
    if (sendsNoMessage(row, command, dueAt)) return false
  } else {
    // The first frames of a line name each thread of the runner, so a thread
    // that it has gets its copy before the hub hears a later frame.
    const opened = host.openedAt?.getTime() ?? 0
    if (host.heardAt.getTime() - opened >= MESSAGE_WAIT_MS) return false
  }
  // The runner went away before it told.
  const since = Math.max(dueAt.getTime(), host.openedAt?.getTime() ?? 0)
  return now.getTime() - since < NEVER_STARTED_MS
}

/**
 * The ask that the run waits on. While the copy lacks entries, the answer to
 * a new ask can be one of them, so only the ask that the row has already
 * counts.
 */
function openAskOf(
  row: AutomationRunRow,
  { open }: RunAsks,
  copy: CopyListRow | null,
): OpenAsk | null {
  if (open === null || copy === null) return null
  const known = row.waitsSince?.getTime() === open.since.getTime()
  const { seq } = copy.copy.summary as ThreadSummary
  return known || copy.copy.seq >= seq ? open : null
}

/**
 * Writes what the run waits on, with the job that tells the owner again. The
 * push of the thread is the first one, so this one goes 24h after the ask.
 * False when the row has it already. Two asks can come in one millisecond, so
 * the words count too.
 */
async function setAsk(
  tx: Orm,
  { id, automationId, outcome, waitsSince, detail }: AutomationRunRow,
  ask: OpenAsk | null,
  waitedMs: number | null,
): Promise<boolean> {
  if (ask === null) {
    if (outcome === null) return false
    await setRunAskIn(tx, id, null, waitedMs)
    await endAskJobIn(tx, id)
    return true
  }
  const same = waitsSince?.getTime() === ask.since.getTime()
  if (same && detail === detailOf(ask.words)) return false
  await setRunAskIn(tx, id, ask, waitedMs)
  const at = new Date(ask.since.getTime() + ASK_AGAIN_MS)
  await addAskJobIn(tx, { id: automationId, run: id }, at)
  return true
}

/** The message of the command waits in the queue of its thread. */
function isQueued({ copy }: CopyListRow, command: string): boolean {
  const state = copy.state as Partial<ThreadState> | null
  return state?.queued?.some((one) => one.id === command) === true
}

/** The runner took the command, and its whole log holds no message of it. */
function sendsNoMessage(
  row: CopyListRow,
  command: string,
  startedAt: Date,
): boolean {
  const { copy, heardAt, openedAt } = row
  if (isQueued(row, command)) return false
  if (copy.seq < (copy.summary as ThreadSummary).seq) return false
  const since = Math.max(startedAt.getTime(), openedAt?.getTime() ?? 0)
  return (heardAt?.getTime() ?? 0) - since >= MESSAGE_WAIT_MS
}

type RunNote = { text: string; at: Date }

/**
 * The last note that a run left, or null. A run that failed keeps its note
 * too: the note says how far the work came.
 */
function noteOf(
  entries: readonly Entry[],
  automation: string,
  now: Date,
): RunNote | null {
  const last = entries.findLast(
    ({ event }) =>
      event.type === "automation.note" &&
      (event as AutomationNoteEvent).automation === automation,
  )
  if (last === undefined) return null
  // The text column refuses U+0000, and a throw here would keep the run open
  // for ever.
  const text = columnText(String((last.event as AutomationNoteEvent).text))
  // The tool of the runner refuses both. A cut note would read as a whole one.
  if (text.trim() === "") return null
  if (Buffer.byteLength(text) > AUTOMATION_NOTE_MAX_BYTES) return null
  // The clock of the Mac can be ahead. The start of the run is no lower limit:
  // a Mac that was away tells of it late, and a note from before a clear of
  // the owner would then count as a new one.
  return { text, at: new Date(Math.min(last.at, now.getTime())) }
}

type TurnEnd = Pick<RunEnd, "failed" | "detail" | "quiet">

/**
 * The entries of the turns of a run, from its first one, and how its work
 * ended. The end is null while the work goes on.
 */
async function readTurns(
  tx: Orm,
  thread: string,
  first: string,
): Promise<{ entries: Entry[]; end: TurnEnd | null }> {
  const all: Entry[] = []
  let turn = first
  for (;;) {
    const entries = await readTurnFacts(tx, thread, turn)
    all.push(...entries)
    const facts = turnEndFacts(foldTurn(entries.map(({ event }) => event)))
    const last = entries.findLast(({ event }) => event.type === "result")
    if (facts === null || last === undefined || facts.status === "deferred") {
      return { entries: all, end: null }
    }
    const result = last.event as ResultEvent
    if (facts.subtype === RESUMED_SUBTYPE) {
      const next = await readResumedTurn(tx, thread, last.seq)
      if (next === null) return { entries: all, end: null }
      turn = next
      continue
    }
    const reason = quietReason(all.reduce(foldQuiet, EMPTY_QUIET_FOLD))
    const end: TurnEnd =
      reason === null
        ? endOf(facts, result)
        : { failed: null, quiet: true, detail: reason }
    return { entries: all, end }
  }
}

function endOf(facts: TurnEndFacts, result: ResultEvent): TurnEnd {
  if (facts.status === "success") {
    return { failed: null, detail: result.text ?? undefined }
  }
  // The owner ended the run, so it did not fail.
  if (facts.cancelled || facts.subtype === "runner_restart_cancel") {
    return { failed: null, detail: "You stopped the run." }
  }
  // Unlike the label of a thread (`turnFailed`), a run that a limit or a
  // restart cut has failed: nothing starts it again. So has one that ends
  // in an error after a deny: the agent goes on after a deny, so the error
  // can be of any later work.
  return {
    failed: facts.limited ? "rate_limited" : facts.subtype,
    detail: result.errors[0] ?? result.text ?? undefined,
  }
}

export type RunTracker = {
  /** Stops the listener, and waits a short time for the checks that run. */
  stop(): Promise<void>
}

/** Follows the open runs on the writes of the copy and of the mailbox. */
export function startRunTracker(options: {
  db: Db
  bus: Pick<CopyBus, "onWrite" | "publish">
  log: (message: string) => void
  /** The clock. A test sets it. */
  now?: () => Date
}): RunTracker {
  const { db, bus, log } = options
  const now = options.now ?? (() => new Date())
  // Each thread with a check that runs, and whether a write came since.
  const running = new Map<string, { again: boolean }>()
  const checks = new Set<Promise<void>>()
  let stopped = false

  async function check(thread: string): Promise<void> {
    for (const open of await readOpenRuns(db, thread)) {
      const tracked = await inTransaction(db, async (client) => {
        const tx = ormOf(client)
        // The order of a fire: the automation first, then its commands.
        await lockAutomationIn(tx, open.automationId)
        const row = await readRunIn(tx, open.id)
        return row === null ? null : trackRunIn(tx, row, now())
      })
      if (tracked?.changed) publishAutomationChange()
      if (tracked?.removed) bus.publish(thread)
    }
  }

  async function loop(thread: string, state: { again: boolean }) {
    try {
      do {
        state.again = false
        await check(thread).catch((error: unknown) => {
          log(`run tracker: a check failed: ${String(error)}`)
        })
      } while (state.again && !stopped)
    } finally {
      running.delete(thread)
    }
  }

  function wake(thread: string): void {
    if (stopped) return
    const state = running.get(thread)
    if (state !== undefined) {
      state.again = true
      return
    }
    const fresh = { again: false }
    running.set(thread, fresh)
    track(loop(thread, fresh))
  }

  function track(work: Promise<void>): void {
    checks.add(work)
    void work.finally(() => checks.delete(work))
  }

  const offWrite = bus.onWrite(wake)
  // What came while the service was off, or while it stopped.
  track(
    readOpenRuns(db)
      .then((open) => {
        for (const { thread } of open) if (thread !== null) wake(thread)
      })
      .catch((error: unknown) => {
        log(`run tracker: the first read failed: ${String(error)}`)
      }),
  )

  return {
    async stop() {
      stopped = true
      offWrite()
      let wait: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(checks),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, STOP_WAIT_MS)
        }),
      ])
      clearTimeout(wait)
    },
  }
}
