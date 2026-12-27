// The queries of the fire task and of the run history (automations spec 5.3
// and 5.11). Each one works in the transaction of the fire, which holds the
// lock of the automation row, so the claim of a due time, the next job and
// the command of the run are written together or not at all.

import { gitHubEventsWords, type Refusal } from "@jrnxf/tiller/chat/protocol"
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm"
import { randomUUID } from "node:crypto"

import {
  readRunEventsIn,
  setEventsRunIn,
  type TakenEvent,
} from "./automation-events"
import {
  addJob,
  removeJob,
  syncAskJobsIn,
  syncEventsJobIn,
} from "./automation-jobs"
import {
  AUTOMATION_TASK,
  syncJob,
  toRecord,
  type AutomationRecord,
  type AutomationWriteOptions,
} from "./automations"
import { moveMailboxIn } from "./mailbox"
import { run, type Db, type Orm } from "./pool"
import {
  automationRuns,
  automations,
  hubRunners,
  mailboxCommands,
} from "./schema"
import { inTransaction, ormOf } from "./transaction"

/** Why a due time started no run. The words of each one are in the UI. */
export type AutomationPassReason =
  /** Skipped: the last run of this automation still works. */
  | "still_working"
  /** Skipped: the last run waits on an approval or an answer. */
  | "waits_on_you"
  /** Skipped: a "Run now" while a command waits for the runner already. */
  | "waits_for_runner"
  /** Skipped: the runs of the day reached the limit. */
  | "daily_cap"
  /** Skipped: the owner paused or changed it while the events waited. */
  | "changed"
  /**
   * Missed: the runner was offline. Events that waited too long for a run
   * are missed with the reason of that run.
   */
  | "runner_away"
  /** Missed: the service did not run, or its fire failed on each try. */
  | "hub_away"

/** Who started a run: the trigger, or the owner with "Run now". */
export type AutomationRunBy = "trigger" | "owner"

export type AutomationRunRow = typeof automationRuns.$inferSelect

type Outcome = "ran" | "quiet" | "failed" | "skipped" | "missed" | "waits"

/** The payload of the job of a "Run now". */
export type RunNowJob = {
  id: string
  by: "owner"
  /** The id of the row in the history. */
  run: string
  /** When the owner asked, in ms. */
  at: number
}

const DETAIL_MAX = 200

/**
 * A text of an agent as a text column gives it back: the column refuses
 * U+0000, and changes half of an emoji.
 */
export function columnText(text: string): string {
  return text.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "\uFFFD")
}

/** The one line of the history. The cut is by code point. */
export function detailOf(text: string | undefined): string | null {
  const line = columnText(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  return line ? Array.from(line).slice(0, DETAIL_MAX).join("") : null
}

/** The end of a row: its last due time. */
const lastDue = sql`coalesce(${automationRuns.dueTo}, ${automationRuns.dueAt})`

const runNowKey = (runId: string) => `automation-now:${runId}`

/**
 * Starts "Run now" of an automation, also of a paused or an ended one: a job
 * of the fire task that is due at once. The fire makes the same checks as a
 * due time, and it leaves the schedule alone. Returns the automation, or
 * null for an unknown id.
 */
export async function runAutomationNow(
  db: Db,
  id: string,
  options: Pick<AutomationWriteOptions, "now" | "reach"> = {},
): Promise<AutomationRecord | null> {
  const { now = new Date(), reach } = options
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const automation = await lockAutomationIn(tx, id)
    if (automation === null || automation.deletedAt !== null) return null
    reach?.(automation)
    const runId = randomUUID()
    const job: RunNowJob = { id, by: "owner", run: runId, at: now.getTime() }
    await addJob(tx, AUTOMATION_TASK, job, now, runNowKey(runId))
    return automation
  })
}

/**
 * Ends the job of a "Run now" in the transaction of its fire. The queue then
 * never runs it again, also when the service stops before the job ends.
 */
export async function endRunNowJobIn(tx: Orm, runId: string): Promise<void> {
  await removeJob(tx, runNowKey(runId))
}

/** An automation, a deleted one too, locked until the transaction ends. */
export async function lockAutomationIn(
  tx: Orm,
  id: string,
): Promise<AutomationRecord | null> {
  const [row] = await run(
    tx.select().from(automations).where(eq(automations.id, id)).for("update"),
  )
  return row ? toRecord(row) : null
}

/**
 * Arms the next due time of an active automation with its job. With none, a
 * "once" automation has fired, and it ends.
 */
export async function armNextIn(
  tx: Orm,
  id: string,
  nextAt: Date | null,
): Promise<void> {
  await run(
    tx
      .update(automations)
      .set({ nextAt, state: nextAt === null ? "ended" : "active" })
      .where(eq(automations.id, id)),
  )
  await syncJob(tx, { id, nextAt })
}

export async function readRunIn(
  tx: Orm,
  id: string,
): Promise<AutomationRunRow | null> {
  const [row] = await run(
    tx.select().from(automationRuns).where(eq(automationRuns.id, id)),
  )
  return row ?? null
}

/** The run of an automation that has no end yet, or null. */
export async function readOpenRunIn(
  tx: Orm,
  automationId: string,
): Promise<AutomationRunRow | null> {
  const [row] = await run(
    tx
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automationId),
          or(
            isNull(automationRuns.outcome),
            eq(automationRuns.outcome, "waits"),
          ),
        ),
      )
      .orderBy(desc(automationRuns.dueAt))
      .limit(1),
  )
  return row ?? null
}

/** The command of a run in the mailbox. */
export type HeldRunCommand = {
  runner: string
  refusal: Refusal | null
  /** The hub sent it at least once, also when it waits again since. */
  sent: boolean
}

/**
 * The command of a run in the mailbox, read in the transaction of the fire,
 * with the refusal when it has one. Null when the mailbox does not hold it.
 */
export async function readCommandIn(
  tx: Orm,
  command: string,
): Promise<HeldRunCommand | null> {
  const [row] = await run(
    tx
      .select({
        runner: mailboxCommands.runnerId,
        state: mailboxCommands.state,
        reason: mailboxCommands.reason,
        sentAt: mailboxCommands.sentAt,
      })
      .from(mailboxCommands)
      .where(eq(mailboxCommands.id, command)),
  )
  if (row === undefined) return null
  const refusal = row.state === "refused" ? (row.reason as Refusal) : null
  return { runner: row.runner, refusal, sent: row.sentAt !== null }
}

/**
 * Makes a job for each active automation that has none that can run: the
 * last try of its fire failed with the database away, or the service stopped
 * during it. Without this, such an automation never fires again.
 */
export async function repairAutomationJobs(db: Db): Promise<void> {
  const dead = await run(
    db.orm
      .select({ id: automations.id })
      .from(automations)
      .where(
        and(
          isNotNull(automations.nextAt),
          sql`NOT EXISTS (
            SELECT 1 FROM graphile_worker.jobs AS job
            WHERE job.key = 'automation:' || ${automations.id}
              AND job.attempts < job.max_attempts
          )`,
        ),
      ),
  )
  for (const { id } of dead) {
    await inTransaction(db, async (client) => {
      const tx = ormOf(client)
      const automation = await lockAutomationIn(tx, id)
      if (automation !== null) await syncJob(tx, automation)
    })
  }
  // The same for the next push of an open ask.
  const silent = await run(
    db.orm
      .select({ id: automations.id })
      .from(automations)
      .where(
        and(
          isNull(automations.deletedAt),
          sql`EXISTS (
            SELECT 1 FROM ${automationRuns} AS waiting
            WHERE waiting.automation_id = ${automations.id}
              AND waiting.outcome = 'waits'
              AND NOT EXISTS (
                SELECT 1 FROM graphile_worker.jobs AS job
                WHERE job.key = 'automation-ask:' || waiting.id
                  AND job.attempts < job.max_attempts
              )
          )`,
        ),
      ),
  )
  for (const { id } of silent) {
    await inTransaction(db, async (client) => {
      const tx = ormOf(client)
      const automation = await lockAutomationIn(tx, id)
      const deleted = automation === null || automation.deletedAt !== null
      await syncAskJobsIn(tx, id, { deleted, now: new Date() })
    })
  }
  await repairEventJobs(db)
}

/** Makes a job for each automation whose events wait with none that can run. */
async function repairEventJobs(db: Db): Promise<void> {
  const stuck = await run(
    db.orm
      .select({ id: automations.id })
      .from(automations)
      .where(
        and(
          isNull(automations.deletedAt),
          sql`EXISTS (
            SELECT 1 FROM automation_events AS waiting
            WHERE waiting.automation_id = ${automations.id}
              AND waiting.state = 'waits'
          )`,
          sql`NOT EXISTS (
            SELECT 1 FROM graphile_worker.jobs AS job
            WHERE job.key = 'automation-events:' || ${automations.id}
              AND job.attempts < job.max_attempts
          )`,
        ),
      ),
  )
  for (const { id } of stuck) {
    await inTransaction(db, async (client) => {
      const tx = ormOf(client)
      await lockAutomationIn(tx, id)
      await syncEventsJobIn(tx, id, new Date())
    })
  }
}

/** The due times after `since` of the runs that count for the daily cap. */
export async function readRunTimesIn(
  tx: Orm,
  automationId: string,
  since: Date,
): Promise<Date[]> {
  const rows = await run(
    tx
      .select({ dueAt: automationRuns.dueAt })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automationId),
          gt(automationRuns.dueAt, since),
          isNotNull(automationRuns.command),
          // A run that failed before it started used nothing.
          or(
            isNull(automationRuns.outcome),
            ne(automationRuns.outcome, "failed"),
            isNotNull(automationRuns.startedAt),
          ),
        ),
      ),
  )
  return rows.map((row) => row.dueAt)
}

/** What the hub knows of a runner. */
export type RunnerFacts = {
  name: string
  /** When the hub last heard it. */
  heardAt: Date
  /** When its last line opened. */
  openedAt: Date | null
  /** What it knows. */
  features: string[]
}

export async function readRunnerIn(
  tx: Orm,
  id: string,
): Promise<RunnerFacts | null> {
  const [row] = await run(
    tx
      .select({
        name: hubRunners.name,
        heardAt: hubRunners.heardAt,
        openedAt: hubRunners.openedAt,
        features: hubRunners.features,
      })
      .from(hubRunners)
      .where(eq(hubRunners.id, id)),
  )
  return row ?? null
}

/**
 * Claims a due time with the row of its run. False when a row holds the due
 * time already: it fired before.
 */
export async function claimRunIn(
  tx: Orm,
  claim: {
    id: string
    automationId: string
    by: AutomationRunBy
    dueAt: Date
    slotKey: string | null
    /** Only for a run of events. */
    events?: number
    eventWords?: string | null
    catchUp?: boolean
  },
): Promise<boolean> {
  const rows = await run(
    tx
      .insert(automationRuns)
      .values(claim)
      .onConflictDoNothing()
      .returning({ id: automationRuns.id }),
  )
  return rows.length > 0
}

/** Stores the command and the thread that a run was sent with. */
export async function setRunCommandIn(
  tx: Orm,
  id: string,
  sent: { command: string; thread: string },
): Promise<void> {
  await run(
    tx.update(automationRuns).set(sent).where(eq(automationRuns.id, id)),
  )
}

const openRun = and(
  isNull(automationRuns.endedAt),
  or(isNull(automationRuns.outcome), eq(automationRuns.outcome, "waits")),
)

/** The runs that have a command and no end, of one thread or of them all. */
export async function readOpenRuns(
  db: Pick<Db, "orm">,
  thread?: string,
): Promise<AutomationRunRow[]> {
  return run(
    db.orm
      .select()
      .from(automationRuns)
      .where(
        and(
          thread === undefined
            ? isNotNull(automationRuns.thread)
            : eq(automationRuns.thread, thread),
          openRun,
        ),
      ),
  )
}

/** Sets when a run started, and how late. A null takes the start back. */
export async function startRunIn(
  tx: Orm,
  id: string,
  startedAt: Date | null,
  lateMs: number | null,
): Promise<void> {
  await run(
    tx
      .update(automationRuns)
      .set({ startedAt, lateMs })
      .where(eq(automationRuns.id, id)),
  )
}

/** The ask that a run waits on: when it came, and its words. */
export type RunAsk = { since: Date; words: string }

/**
 * Sets a run to wait on the owner, or back to work with null. `waitedMs` is
 * the time of its waits that are over.
 */
export async function setRunAskIn(
  tx: Orm,
  id: string,
  ask: RunAsk | null,
  waitedMs: number | null,
): Promise<void> {
  await run(
    tx
      .update(automationRuns)
      .set({
        outcome: ask === null ? null : ("waits" satisfies Outcome),
        detail: detailOf(ask?.words),
        waitsSince: ask?.since ?? null,
        waitedMs,
      })
      .where(eq(automationRuns.id, id)),
  )
}

/** How a run ended. `waitedMs` is the time that it waited on the owner. */
export type RunEnd = {
  /** The cause of a failure, or null for a run that did its work. */
  failed: string | null
  /** It had nothing to report (automations spec 5.7). */
  quiet?: boolean
  /** The start of its answer or its error, or why it was quiet. */
  detail: string | undefined
  waitedMs: number | null
}

/** Ends a run with the end of its turn. */
export async function endRunIn(
  tx: Orm,
  id: string,
  end: RunEnd,
  at: Date,
): Promise<void> {
  const outcome: Outcome =
    end.failed !== null ? "failed" : end.quiet === true ? "quiet" : "ran"
  await run(
    tx
      .update(automationRuns)
      .set({
        outcome,
        reason: end.failed,
        detail: detailOf(end.detail),
        waitsSince: null,
        waitedMs: end.waitedMs,
        endedAt: at,
      })
      .where(eq(automationRuns.id, id)),
  )
}

const UNARCHIVE_NAMESPACE = "c4cf2ab6-04b6-4a83-9d6e-5f0d6d1f8c1e"

/**
 * The id of the command that takes the archive mark off the thread of a run.
 * It comes from the id of the run, which is the id of its message, so a take
 * back finds both.
 */
export function unarchiveIdOf(runId: string): string {
  return Bun.randomUUIDv5(runId, UNARCHIVE_NAMESPACE)
}

/** Takes the commands of a run out of the mailbox, also refused ones. */
export async function removeCommandsIn(
  tx: Orm,
  runId: string,
): Promise<boolean> {
  let removed = false
  for (const command of [runId, unarchiveIdOf(runId)]) {
    // One that is sent or gone stays as it is.
    const moved = await moveMailboxIn(tx, { type: "take_back", command })
    if (moved.kind === "moved" && moved.changes.length > 0) removed = true
  }
  return removed
}

/** Ends a run as failed, with a code and a sentence. */
export async function failRunIn(
  tx: Orm,
  id: string,
  failure: Refusal,
  at: Date,
  waitedMs: number | null = null,
): Promise<void> {
  const end = { failed: failure.code, detail: failure.message, waitedMs }
  await endRunIn(tx, id, end, at)
}

/** Ends the row of a reminder: it was sent at `at`. */
export async function endReminderIn(
  tx: Orm,
  id: string,
  at: Date,
  lateMs: number | null,
): Promise<void> {
  await run(
    tx
      .update(automationRuns)
      .set({
        outcome: "ran" satisfies Outcome,
        startedAt: at,
        endedAt: at,
        lateMs,
      })
      .where(eq(automationRuns.id, id)),
  )
}

/** Due times that started no run, for one reason. */
export type Passed = {
  automationId: string
  by: AutomationRunBy
  outcome: "skipped" | "missed"
  reason: AutomationPassReason
  /** The key of the first due time. Null for a "Run now". */
  slotKey: string | null
  from: Date
  to: Date
  count: number
  detail?: string
}

/** `events`: the row counts events, not due times. */
function shares(
  row: AutomationRunRow,
  passed: Pick<Passed, "by" | "outcome" | "reason">,
  events = false,
): boolean {
  return (
    row.by === passed.by &&
    row.outcome === passed.outcome &&
    row.reason === passed.reason &&
    (row.events !== null) === events
  )
}

/** The events of a row in words, as its column holds them. */
export function eventWordsOf(events: readonly TakenEvent[]): string | null {
  return detailOf(gitHubEventsWords(events.map(({ event }) => event)))
}

/**
 * Adds events that started no run, as one row with the time of the first and
 * the last one. They join the row beside them that has the same outcome and
 * reason. Gives the time of the last event of that row before they joined, or
 * null for a new row.
 */
export async function addPassedEventsIn(
  tx: Orm,
  passed: Pick<Passed, "automationId" | "outcome" | "reason" | "detail">,
  events: readonly TakenEvent[],
): Promise<Date | null> {
  const [first] = events
  const last = events.at(-1)
  if (first === undefined || last === undefined) return null
  const { automationId, outcome, reason, detail } = passed
  const by: AutomationRunBy = "trigger"
  const beside = await readBesideIn(tx, { automationId, dueAt: last.at })
  const joined = beside.find((row) =>
    shares(row, { by, outcome, reason }, true),
  )
  const to = { run: joined?.id ?? randomUUID(), state: outcome }
  if (joined === undefined) {
    await run(
      tx.insert(automationRuns).values({
        id: to.run,
        automationId,
        by,
        slotKey: first.key,
        dueAt: first.at,
        dueTo: events.length > 1 ? last.at : null,
        count: events.length,
        outcome,
        reason,
        detail: detailOf(detail),
        events: events.length,
        eventWords: eventWordsOf(events),
      }),
    )
  }
  await setEventsRunIn(tx, automationId, events, to)
  if (joined === undefined) return null
  await countEventsIn(tx, joined, detail)
  return joined.dueTo ?? joined.dueAt
}

/** Counts the events of a row again after more of them joined it. */
async function countEventsIn(
  tx: Orm,
  row: AutomationRunRow,
  detail: string | undefined,
): Promise<void> {
  const events = await readRunEventsIn(tx, row.id)
  const first = events[0]?.at ?? row.dueAt
  const last = events.at(-1)?.at ?? row.dueAt
  await run(
    tx
      .update(automationRuns)
      .set({
        dueAt: first,
        dueTo: events.length > 1 ? last : null,
        count: events.length,
        detail: detailOf(detail),
        events: events.length,
        eventWords: eventWordsOf(events),
      })
      .where(eq(automationRuns.id, row.id)),
  )
}

/**
 * Adds due times that started no run. They join the newest row when that one
 * has the same outcome and reason (spec 5.11). `waiting` is a run whose
 * command waits for the runner: it is no break between two missed rows.
 */
export async function addPassedIn(
  tx: Orm,
  passed: Passed,
  waiting?: string,
): Promise<void> {
  const { automationId, by, outcome, reason, slotKey, from, to, count } = passed
  const [newest] = await run(
    tx
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automationId),
          waiting === undefined ? undefined : ne(automationRuns.id, waiting),
        ),
      )
      .orderBy(desc(lastDue))
      .limit(1),
  )
  if (newest !== undefined && shares(newest, passed)) {
    // A row holds the key of its first due time only, so the unique key does
    // not guard the later ones.
    if ((newest.dueTo ?? newest.dueAt) >= to) return
    await run(
      tx
        .update(automationRuns)
        .set({ dueTo: to, count: newest.count + count })
        .where(eq(automationRuns.id, newest.id)),
    )
    return
  }
  await run(
    tx
      .insert(automationRuns)
      .values({
        automationId,
        by,
        slotKey,
        dueAt: from,
        dueTo: count > 1 ? to : null,
        count,
        outcome,
        reason,
        detail: detailOf(passed.detail),
      })
      .onConflictDoNothing(),
  )
}

/**
 * Takes back the command of a run that waits for its runner, and makes the
 * run a missed due time, or missed events. It joins the missed row beside it.
 * False when the hub has sent the command, so it cannot come back.
 */
export async function takeBackRunIn(
  tx: Orm,
  row: AutomationRunRow,
  detail: string,
): Promise<boolean> {
  if (row.command === null) return false
  const move = await moveMailboxIn(tx, {
    type: "take_back",
    command: row.command,
  })
  if (move.kind === "refused") return false
  await removeCommandsIn(tx, row.id)
  if (row.events !== null) {
    const events = await readRunEventsIn(tx, row.id)
    await run(tx.delete(automationRuns).where(eq(automationRuns.id, row.id)))
    await addPassedEventsIn(
      tx,
      {
        automationId: row.automationId,
        outcome: "missed",
        reason: "runner_away",
        detail,
      },
      events,
    )
    return true
  }
  const missed: Passed = {
    automationId: row.automationId,
    by: row.by as AutomationRunBy,
    outcome: "missed",
    reason: "runner_away",
    slotKey: row.slotKey,
    from: row.dueAt,
    to: row.dueAt,
    count: 1,
  }
  const beside = await readBesideIn(tx, row)
  const joined = beside.find((other) => shares(other, missed))
  if (joined === undefined) {
    await run(
      tx
        .update(automationRuns)
        .set({
          outcome: missed.outcome,
          reason: missed.reason,
          detail: detailOf(detail),
          command: null,
          thread: null,
        })
        .where(eq(automationRuns.id, row.id)),
    )
    return true
  }
  // The row goes first: the joined row can take its slot key.
  await run(tx.delete(automationRuns).where(eq(automationRuns.id, row.id)))
  const first = row.dueAt < joined.dueAt ? row : joined
  const end = joined.dueTo ?? joined.dueAt
  await run(
    tx
      .update(automationRuns)
      .set({
        slotKey: first.slotKey,
        dueAt: first.dueAt,
        dueTo: end > row.dueAt ? end : row.dueAt,
        count: joined.count + 1,
        detail: detailOf(detail),
      })
      .where(eq(automationRuns.id, joined.id)),
  )
  return true
}

/** The rows just before and just after a row or a time, by due time. */
async function readBesideIn(
  tx: Orm,
  row: { automationId: string; dueAt: Date; id?: string },
): Promise<AutomationRunRow[]> {
  const side = (before: boolean) =>
    run(
      tx
        .select()
        .from(automationRuns)
        .where(
          and(
            eq(automationRuns.automationId, row.automationId),
            row.id === undefined ? undefined : ne(automationRuns.id, row.id),
            before
              ? lte(automationRuns.dueAt, row.dueAt)
              : gt(automationRuns.dueAt, row.dueAt),
          ),
        )
        .orderBy(before ? desc(automationRuns.dueAt) : automationRuns.dueAt)
        .limit(1),
    )
  return [...(await side(true)), ...(await side(false))]
}
