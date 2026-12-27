// The jobs of automations in the queue that are not the fire of a due time
// (`syncJob` of ./automations). Each one has a key of its own, so a second
// add moves the job and never makes two, and each one is written in the
// transaction of the row that it belongs to.

import { and, eq, sql } from "drizzle-orm"

import { run, type Orm } from "./pool"
import { automationEvents, automationRuns } from "./schema"

// The same count as a reminder: ten tries cover about 3h35m.
export const AUTOMATION_MAX_ATTEMPTS = 10

/** The task of the queue that takes back a command that waited too long. */
export const AUTOMATION_EXPIRE_TASK = "automation-expire"

/** The task of the queue that tells the owner again of an open ask. */
export const AUTOMATION_ASK_TASK = "automation-ask"

/** The task of the queue that settles the events that wait. */
export const AUTOMATION_EVENTS_TASK = "automation-events"

/** A push lives this long, so an open ask gets the next one after it. */
export const ASK_AGAIN_MS = 24 * 3_600_000

/** The payload of a job of one run: its automation and its row. */
export type RunJob = { id: string; run: string }

/**
 * Adds a job, or moves the one that waits with this key. A job that runs now
 * loses its key and its tries, so the queue does not run it again.
 */
export async function addJob(
  tx: Orm,
  task: string,
  payload: object,
  runAt: Date,
  key: string,
): Promise<void> {
  await run(
    tx.execute(
      sql`SELECT graphile_worker.add_job(
        ${task},
        ${JSON.stringify(payload)}::json,
        run_at := ${runAt.toISOString()}::timestamptz,
        max_attempts := ${AUTOMATION_MAX_ATTEMPTS}::int,
        job_key := ${key}
      )`,
    ),
  )
}

export async function removeJob(tx: Orm, key: string): Promise<void> {
  await run(tx.execute(sql`SELECT graphile_worker.remove_job(${key})`))
}

/** Adds the job that takes back the command of a run at `at`. */
export async function addExpireJobIn(
  tx: Orm,
  { id, run: runId }: RunJob,
  at: Date,
): Promise<void> {
  const key = `automation-expire:${runId}`
  await addJob(tx, AUTOMATION_EXPIRE_TASK, { id, run: runId }, at, key)
}

/**
 * Settles the events of an automation at `at`, or never with null. An
 * automation has one such job at most, so a later call moves it.
 */
export async function syncEventsJobIn(
  tx: Orm,
  id: string,
  at: Date | null,
): Promise<void> {
  const key = `automation-events:${id}`
  if (at === null) await removeJob(tx, key)
  else await addJob(tx, AUTOMATION_EVENTS_TASK, { id }, at, key)
}

/**
 * Settles the events of an automation that wait, if it has some, right after
 * the commit of `tx` (event triggers spec 5.8). The job is in the transaction
 * of what woke it, so a stop of the service loses neither. The caller holds
 * the lock of the automation.
 */
export async function wakeEventsIn(
  tx: Orm,
  id: string,
  now: Date,
): Promise<void> {
  const [waiting] = await run(
    tx
      .select({ key: automationEvents.key })
      .from(automationEvents)
      .where(
        and(
          eq(automationEvents.automationId, id),
          eq(automationEvents.state, "waits"),
        ),
      )
      .limit(1),
  )
  if (waiting !== undefined) await syncEventsJobIn(tx, id, now)
}

const askKey = (runId: string) => `automation-ask:${runId}`

/** Adds the job that tells the owner again, at `at`, that a run waits. */
export async function addAskJobIn(
  tx: Orm,
  { id, run: runId }: RunJob,
  at: Date,
): Promise<void> {
  const payload = { id, run: runId }
  await addJob(tx, AUTOMATION_ASK_TASK, payload, at, askKey(runId))
}

/** Ends that job: the run waits on nobody now. */
export async function endAskJobIn(tx: Orm, runId: string): Promise<void> {
  await removeJob(tx, askKey(runId))
}

/**
 * Makes the ask jobs of an automation agree with its row, after a delete, a
 * restore, or a job that failed on each try. A deleted one sends no more
 * pushes. Else a push that was due before now comes 24h later: a restore has
 * the owner there, and a start of the service sends no burst.
 */
export async function syncAskJobsIn(
  tx: Orm,
  id: string,
  change: { deleted: boolean; now: Date },
): Promise<void> {
  const waiting = await run(
    tx
      .select({ id: automationRuns.id, since: automationRuns.waitsSince })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, id),
          eq(automationRuns.outcome, "waits"),
        ),
      ),
  )
  for (const { id: runId, since } of waiting) {
    if (change.deleted || since === null) {
      await endAskJobIn(tx, runId)
      continue
    }
    const own = since.getTime() + ASK_AGAIN_MS
    const now = change.now.getTime()
    const at = own > now ? own : now + ASK_AGAIN_MS
    await addAskJobIn(tx, { id, run: runId }, new Date(at))
  }
}
