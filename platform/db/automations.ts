// The queries of automations (automations spec 5.1 and 5.3). An active
// automation has one job in the queue, for its next due time. One with an
// event trigger has no due time, so it has no job. Each write
// that changes the trigger or the state writes the row and its job in one
// transaction, so the two agree after any crash.

import { AUTOMATION_RESTORE_MS } from "@jrnxf/tiller/chat/protocol"
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm"

import {
  AutomationError,
  checkRunRule,
  defaultLimits,
  dueAfter,
  type AutomationLimits,
} from "../automations/limits"
import { nextDueTimes } from "../automations/trigger"
import {
  AUTOMATION_MAX_ATTEMPTS,
  syncAskJobsIn,
  wakeEventsIn,
} from "./automation-jobs"
import { run, type Db, type Orm } from "./pool"
import { automations } from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type {
  AutomationMaker,
  AutomationResult,
  AutomationTrigger,
  EventTrigger,
  ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

/** The task of the queue that fires an automation. */
export const AUTOMATION_TASK = "automation"

/** The job key of the queue job of an automation. */
export function automationJobKey(id: string): string {
  return `automation:${id}`
}

export type AutomationKind = "reminder" | "run"
export type AutomationState = "active" | "paused" | "ended"

export type AutomationRecord = {
  id: string
  kind: AutomationKind
  name: string
  prompt: string
  trigger: AutomationTrigger
  state: AutomationState
  /**
   * The next due time. Null while paused, ended or deleted, and always null
   * for an event trigger.
   */
  nextAt: Date | null
  runner: string | null
  place: ThreadPlace | null
  result: AutomationResult | null
  thread: string | null
  provider: string | null
  model: string | null
  effort: string | null
  permissionMode: string | null
  quiet: boolean | null
  dailyCap: number | null
  note: string | null
  noteAt: Date | null
  madeBy: AutomationMaker
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  /** The last resume or change of the trigger. No older event starts it. */
  eventsSince: Date | null
}

type NewReminder = {
  kind: "reminder"
  /** The runner that reads GitHub for an event trigger with no line. */
  runner?: string
  /** The thread that gets the line, with its runner. Null: a push only. */
  line: { thread: string; runner: string } | null
}

type NewRun = {
  kind: "run"
  runner: string
  place: ThreadPlace | null
  /** `fresh_session` by default. */
  result?: AutomationResult
  /** The thread to continue. With none, the first run makes it. */
  thread?: string
  provider: string
  model: string
  effort?: string
  permissionMode: string
  /** True by default. */
  quiet?: boolean
  /** The limit of the owner by default. */
  dailyCap?: number
}

export type NewAutomation = {
  name: string
  prompt: string
  trigger: AutomationTrigger
  madeBy: AutomationMaker
} & (NewReminder | NewRun)

/** The fields that a change can set. An absent field stays. */
export type AutomationChange = Partial<
  Pick<
    AutomationRecord,
    | "name"
    | "prompt"
    | "trigger"
    | "runner"
    | "place"
    | "result"
    | "thread"
    | "provider"
    | "model"
    | "effort"
    | "permissionMode"
    | "quiet"
    | "dailyCap"
  >
>

export type AutomationWriteOptions = {
  /** The time of the write. A test sets it. */
  now?: Date
  /** The limits of the owner. */
  limits?: AutomationLimits
  /**
   * Refuses the caller with a throw. It gets the locked row, before any rule
   * reads it, so no other refusal tells about the row. A make has no row.
   */
  reach?: (before: AutomationRecord) => void
  /** Refuses the row as the write leaves it, with a throw. */
  check?: (after: AutomationRecord) => void
}

/** Stores the thread that the first run of an automation makes. */
export async function setAutomationThreadIn(
  tx: Orm,
  id: string,
  thread: string,
): Promise<void> {
  await run(
    tx.update(automations).set({ thread }).where(eq(automations.id, id)),
  )
}

type Row = typeof automations.$inferSelect
type Fields = Partial<typeof automations.$inferInsert>

// The CHECKs of the table hold each text to its type.
export function toRecord(row: Row): AutomationRecord {
  // Only the write of a note reads the time of the last clear.
  const { noteClearedAt: _, ...fields } = row
  return {
    ...fields,
    kind: row.kind as AutomationKind,
    trigger: row.trigger as AutomationTrigger,
    state: row.state as AutomationState,
    place: row.place as ThreadPlace | null,
    result: row.result as AutomationResult | null,
    madeBy: row.madeBy as AutomationMaker,
  }
}

/**
 * Makes the job agree with `next_at` of the row. The `replace` mode of the
 * job key moves a job that waits. A job that runs now loses its key and its
 * tries, so the queue does not run it again.
 */
export async function syncJob(
  tx: Orm,
  row: Pick<Row, "id" | "nextAt">,
): Promise<void> {
  const key = automationJobKey(row.id)
  await run(
    tx.execute(
      row.nextAt === null
        ? sql`SELECT graphile_worker.remove_job(${key})`
        : sql`SELECT graphile_worker.add_job(
            ${AUTOMATION_TASK},
            json_build_object('id', ${row.id}::text),
            run_at := ${row.nextAt.toISOString()}::timestamptz,
            max_attempts := ${AUTOMATION_MAX_ATTEMPTS}::int,
            job_key := ${key},
            job_key_mode := 'replace'
          )`,
    ),
  )
}

function checkDailyCap(dailyCap: number, limits: AutomationLimits): void {
  if (dailyCap > limits.runsPerDay) {
    throw new AutomationError(
      "daily_cap",
      `${dailyCap} runs a day is over your limit of ${limits.runsPerDay} runs a day for each automation.`,
    )
  }
}

/**
 * Refuses one more active automation over the limit. Two writes at one time
 * must not both pass, so they run one after the other from here to the end
 * of the transaction.
 */
async function checkActiveCount(
  tx: Orm,
  limits: AutomationLimits,
): Promise<void> {
  await run(
    tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('automations:active'))`,
    ),
  )
  const [row] = await run(
    tx
      .select({ active: count() })
      .from(automations)
      .where(
        and(
          eq(automations.kind, "run"),
          eq(automations.state, "active"),
          isNull(automations.deletedAt),
        ),
      ),
  )
  const active = row?.active ?? 0
  if (active >= limits.active) {
    throw new AutomationError(
      "too_many_active",
      `You have ${active} active automations. Your limit is ${limits.active}. Pause or delete one first.`,
    )
  }
}

// The unique index keeps one automation of a kind and a name for a thread.
async function refuseTwin<T>(write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch (error) {
    const { code, constraint } = (error ?? {}) as {
      code?: string
      constraint?: string
    }
    if (code === "23505" && constraint === "automations_name_of_thread") {
      throw new AutomationError(
        "name_taken",
        "This thread made another one with the same name. Change that one, or choose another name.",
      )
    }
    throw error
  }
}

/**
 * Stores an automation and its job. Throws AutomationError when the rules
 * refuse it.
 */
export async function makeAutomation(
  db: Db,
  input: NewAutomation,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord> {
  const { now = new Date(), limits = defaultLimits } = options
  const { name, prompt, trigger, madeBy } = input
  const nextAt = dueAfter(trigger, now)
  let fields: Fields
  if (input.kind === "reminder") {
    fields = {
      runner: input.line?.runner ?? input.runner,
      thread: input.line?.thread,
    }
  } else {
    checkRunRule(trigger, limits, now)
    const dailyCap = input.dailyCap ?? limits.runsPerDay
    checkDailyCap(dailyCap, limits)
    fields = {
      runner: input.runner,
      place: input.place,
      result: input.result ?? "fresh_session",
      thread: input.thread,
      provider: input.provider,
      model: input.model,
      effort: input.effort,
      permissionMode: input.permissionMode,
      quiet: input.quiet ?? true,
      dailyCap,
    }
  }
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    if (input.kind === "run") await checkActiveCount(tx, limits)
    const [row] = await refuseTwin(
      run(
        tx
          .insert(automations)
          .values({
            ...fields,
            kind: input.kind,
            name,
            prompt,
            trigger,
            madeBy,
            nextAt,
            createdAt: now,
            updatedAt: now,
          })
          .returning(),
      ),
    )
    if (!row) throw new Error("The insert of an automation returned no row.")
    await syncJob(tx, row)
    return toRecord(row)
  })
}

/**
 * Locks the row of an automation, asks `fieldsOf` what to write, and makes
 * the job agree. `fieldsOf` gives null to write nothing. Returns null for an
 * unknown id. A deleted row counts as unknown, except for a restore.
 */
async function write(
  db: Db,
  id: string,
  { now, reach, check }: AutomationWriteOptions & { now: Date },
  fieldsOf: (row: Row, tx: Orm) => Fields | null | Promise<Fields | null>,
  found = isNull(automations.deletedAt),
): Promise<AutomationRecord | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [row] = await run(
      tx
        .select()
        .from(automations)
        .where(and(eq(automations.id, id), found))
        .for("update"),
    )
    if (!row) return null
    reach?.(toRecord(row))
    const fields = await fieldsOf(row, tx)
    // As the update does, it takes an undefined field for an absent one.
    const set = Object.entries(fields ?? {}).filter(([, v]) => v !== undefined)
    check?.(toRecord({ ...row, ...Object.fromEntries(set) }))
    if (fields === null) return toRecord(row)
    const [written] = await refuseTwin(
      run(
        tx
          .update(automations)
          .set({ ...fields, updatedAt: now })
          .where(eq(automations.id, id))
          .returning(),
      ),
    )
    if (!written) throw new Error("The update of an automation lost its row.")
    // A change of the name or of the prompt leaves the job alone: its time
    // can be now, and the fire that holds it goes on.
    if (fields.nextAt !== undefined) await syncJob(tx, written)
    // A pause ends the wait of its events, and a restore goes on with it.
    await wakeEventsIn(tx, id, now)
    return toRecord(written)
  })
}

/**
 * Changes fields of an automation. A new trigger moves its job, and starts
 * an ended one again. A paused one stays paused. Null for an unknown id.
 */
export async function changeAutomation(
  db: Db,
  id: string,
  change: AutomationChange,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord | null> {
  const { now = new Date(), limits = defaultLimits } = options
  return write(db, id, { ...options, now }, async (row, tx) => {
    // A form sends each field, also the ones that stay. A cap from before a
    // lower limit, or a "once" time that has passed, must not refuse a new
    // name.
    const { dailyCap, trigger } = change
    if (typeof dailyCap === "number" && dailyCap !== row.dailyCap) {
      checkDailyCap(dailyCap, limits)
    }
    if (trigger === undefined || Bun.deepEquals(trigger, row.trigger)) {
      return change
    }
    const nextAt = dueAfter(trigger, now)
    if (row.kind === "run") checkRunRule(trigger, limits, now)
    if (row.state === "paused") return { ...change, eventsSince: now }
    if (row.kind === "run" && row.state === "ended") {
      await checkActiveCount(tx, limits)
    }
    return { ...change, state: "active", nextAt, eventsSince: now }
  })
}

function refuseEnded(row: Row): void {
  if (row.state === "ended") {
    throw new AutomationError(
      "ended",
      "This automation fired and has no more times. Choose a new time.",
    )
  }
}

/** Pauses an automation and removes its job. Null for an unknown id. */
export async function pauseAutomation(
  db: Db,
  id: string,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord | null> {
  const { now = new Date() } = options
  return write(db, id, { ...options, now }, (row) => {
    refuseEnded(row)
    return row.state === "paused" ? null : { state: "paused", nextAt: null }
  })
}

/**
 * Starts a paused automation again, at its next due time after now. The due
 * times of the pause are gone. Null for an unknown id.
 */
export async function resumeAutomation(
  db: Db,
  id: string,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord | null> {
  const { now = new Date(), limits = defaultLimits } = options
  return write(db, id, { ...options, now }, async (row, tx) => {
    refuseEnded(row)
    if (row.state === "active") return null
    const nextAt = dueAfter(row.trigger as AutomationTrigger, now)
    if (row.kind === "run") await checkActiveCount(tx, limits)
    return { state: "active", nextAt, eventsSince: now }
  })
}

/**
 * Deletes an automation and removes its jobs. The row stays 30 days, with
 * its state, for a restore. Null for an unknown id.
 */
export async function deleteAutomation(
  db: Db,
  id: string,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord | null> {
  const { now = new Date() } = options
  return write(db, id, { ...options, now }, async (_, tx) => {
    await syncAskJobsIn(tx, id, { deleted: true, now })
    return { deletedAt: now, nextAt: null }
  })
}

/** Not deleted, or deleted so late that a restore can take it back. */
const restorable = (now: Date) =>
  or(
    isNull(automations.deletedAt),
    gte(automations.deletedAt, new Date(now.getTime() - AUTOMATION_RESTORE_MS)),
  )

/**
 * Takes back a delete of the last 30 days, with the state of before. A
 * "once" automation whose time passed in between comes back paused: it did
 * not fire, and it has no time to fire at. Null for an unknown id.
 */
export async function restoreAutomation(
  db: Db,
  id: string,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord | null> {
  const { now = new Date(), limits = defaultLimits } = options
  return write(
    db,
    id,
    { ...options, now },
    async (row, tx) => {
      if (row.deletedAt === null) return null
      await syncAskJobsIn(tx, id, { deleted: false, now })
      if (row.state !== "active") return { deletedAt: null }
      const trigger = row.trigger as AutomationTrigger
      const [due] = nextDueTimes(trigger, now, 1)
      const passed = trigger.kind === "time" && due === undefined
      if (passed) return { deletedAt: null, state: "paused" }
      if (row.kind === "run") await checkActiveCount(tx, limits)
      return { deletedAt: null, nextAt: due ? new Date(due.at) : null }
    },
    restorable(now),
  )
}

/**
 * Clears the note that a run wrote for the next one. The time of the clear
 * stays, also with no note: a Mac that was away can still hold an older one
 * (`setAutomationNoteIn`). Null for an unknown id.
 */
export async function clearAutomationNote(
  db: Db,
  id: string,
  options: AutomationWriteOptions = {},
): Promise<AutomationRecord | null> {
  const { now = new Date() } = options
  return write(db, id, { ...options, now }, () => ({
    note: null,
    noteAt: null,
    noteClearedAt: now,
  }))
}

/**
 * Stores the note of a run that ends, in the transaction that ends the run.
 * A note from before the last clear of the owner stays away. It is no change
 * of the owner, so `updated_at` stays.
 */
export async function setAutomationNoteIn(
  tx: Orm,
  id: string,
  { text, at }: { text: string; at: Date },
): Promise<void> {
  await run(
    tx
      .update(automations)
      .set({ note: text, noteAt: at })
      .where(
        and(
          eq(automations.id, id),
          or(
            isNull(automations.noteClearedAt),
            lt(automations.noteClearedAt, at),
          ),
        ),
      ),
  )
}

/** An automation, or null for an unknown id. A deleted one counts as unknown. */
export async function getAutomation(
  db: Db,
  id: string,
  options: {
    /** Also one that a restore can take back now. */
    deleted?: boolean
    now?: Date
  } = {},
): Promise<AutomationRecord | null> {
  const { deleted = false, now = new Date() } = options
  const [row] = await run(
    db.orm
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.id, id),
          deleted ? restorable(now) : isNull(automations.deletedAt),
        ),
      ),
  )
  return row ? toRecord(row) : null
}

/** The automation that a new one of this thread would be a twin of, or null. */
export async function findTwin(
  db: Db,
  {
    thread,
    kind,
    name,
  }: { thread: string; kind: AutomationKind; name: string },
): Promise<AutomationRecord | null> {
  const [row] = await run(
    db.orm
      .select()
      .from(automations)
      .where(
        and(
          eq(sql`${automations.madeBy}->>'thread'`, thread),
          eq(automations.kind, kind),
          eq(automations.name, name),
          isNull(automations.deletedAt),
        ),
      ),
  )
  return row ? toRecord(row) : null
}

/**
 * Each automation that is not deleted: the next one to fire first, then the
 * ones with no next time, newest first.
 */
export async function listAutomations(db: Db): Promise<AutomationRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(automations)
      .where(isNull(automations.deletedAt))
      .orderBy(
        asc(automations.nextAt),
        desc(automations.createdAt),
        automations.id,
      ),
  )
  return rows.map(toRecord)
}

/** The event triggers of the active automations, by their runner. */
export async function readEventTriggers(
  db: Db,
): Promise<Map<string, EventTrigger[]>> {
  const rows = await run(
    db.orm
      .select({ runner: automations.runner, trigger: automations.trigger })
      .from(automations)
      .where(
        and(
          eq(automations.state, "active"),
          isNull(automations.deletedAt),
          isNotNull(automations.runner),
          eq(sql`${automations.trigger}->>'kind'`, "event"),
        ),
      ),
  )
  const triggers = new Map<string, EventTrigger[]>()
  for (const { runner, trigger } of rows) {
    if (runner === null) continue
    const held = triggers.get(runner) ?? []
    triggers.set(runner, [...held, trigger as EventTrigger])
  }
  return triggers
}
