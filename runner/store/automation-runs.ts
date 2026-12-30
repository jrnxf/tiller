// The history of the automations (automations spec 5.11). A row is one run,
// or the due times or the events that started none for one reason.
//
// The row of a run holds the command that starts it (`sends`) until the core
// of the runner took it. So a crash between the row and the start leaves the
// command here, and the next start sends the same one again: its id is the id
// of the run, and the core does a command once.
//
// The row of a reminder has its end from the start. It holds the line of the
// thread in `sends`, and the push in `tells`, each until someone took it.
import { gitHubEventsWords } from "@jrnxf/tiller/chat/protocol"
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm"

import { isSamePass } from "../../shared/automations/run"
import { detailOf } from "../../shared/automations/text"
import { run } from "./run"
import { automationRuns } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

import type {
  AutomationPassReason,
  AutomationRunBy,
} from "../../shared/automations/run"
import type { AutomationEventRows, TakenEvent } from "./automation-events"

export type AutomationRunRow = typeof automationRuns.$inferSelect

/** A due time with its key. The key is null for a "Run now". */
export type DueSlot = { at: Date; key: string | null }

/** Why due times or events started no run. */
export type Passed = {
  automationId: string
  outcome: "skipped" | "missed"
  reason: AutomationPassReason
}

export type AutomationRunRows = {
  get(id: string): AutomationRunRow | null
  /** Adds the row of a run. It throws when a row holds its due time. */
  add(
    row: Pick<AutomationRunRow, "id" | "automationId" | "by" | "dueAt"> &
      Partial<AutomationRunRow>,
  ): void
  set(id: string, fields: Partial<AutomationRunRow>): void
  /** The run of an automation that has no end yet, or null. */
  open(automation: string): AutomationRunRow | null
  /** Each run with no end. */
  allOpen(): AutomationRunRow[]
  /** Each row whose command the core did not take yet. */
  unsent(): AutomationRunRow[]
  /** Each reminder whose push nobody took yet, of one automation or of all. */
  untold(automation?: string): AutomationRunRow[]
  /**
   * Whether the automation of a run started another one after it. A run of an
   * event has none: each event has its own words.
   */
  hasNewer(
    run: Pick<AutomationRunRow, "id" | "automationId" | "events">,
  ): boolean
  /** The due times of `slots` that no row holds. */
  unfired(automation: string, slots: readonly DueSlot[]): DueSlot[]
  /**
   * The rows of due times that started no run and that go past `now`: a clock
   * that was ahead wrote them.
   */
  passedAfter(now: Date): AutomationRunRow[]
  remove(id: string): void
  /**
   * The due times of the runs that count for the day, after `since` and not
   * after `until`.
   */
  times(automation: string, since: Date, until: Date): Date[]
  /**
   * Adds due times that started no run, the oldest first. They join the
   * newest row when that one says the same of them.
   */
  pass(
    passed: Passed & { by: AutomationRunBy },
    slots: readonly DueSlot[],
  ): void
  /**
   * Adds events that started no run, the oldest first, as one row. They join
   * the row beside them that says the same. Gives the time of the last event
   * of that row before they joined, or null for a new row.
   */
  passEvents(
    passed: Passed & { detail?: string },
    events: readonly TakenEvent[],
  ): Date | null
  /** The newest run of an automation. A due time with no run is none. */
  last(automation: string): AutomationRunRow | null
  /** A page of the history, the newest first, after the row `before`. */
  page(
    automation: string,
    options: { before?: string | undefined; limit: number },
  ): { runs: AutomationRunRow[]; next: string | null }
}

/** The events of a row in words, as its column holds them. */
export function eventWordsOf(events: readonly TakenEvent[]): string | null {
  return detailOf(gitHubEventsWords(events.map(({ event }) => event)))
}

const isOpen = or(
  isNull(automationRuns.outcome),
  eq(automationRuns.outcome, "waits"),
)

const ofAutomation = (id: string) => eq(automationRuns.automationId, id)

/** The last due time of a row. */
const lastDue = sql`coalesce(${automationRuns.dueTo}, ${automationRuns.dueAt})`

export function automationRunRows(
  orm: BunSQLiteDatabase,
  events: AutomationEventRows,
): AutomationRunRows {
  function add(row: Parameters<AutomationRunRows["add"]>[0]): void {
    run(() =>
      orm
        .insert(automationRuns)
        .values({ count: 1, catchUp: false, ...row })
        .run(),
    )
  }

  function set(id: string, fields: Partial<AutomationRunRow>): void {
    run(() =>
      orm
        .update(automationRuns)
        .set(fields)
        .where(eq(automationRuns.id, id))
        .run(),
    )
  }

  /** The rows that still hold something to give away, the oldest first. */
  const waiting = (
    column: typeof automationRuns.sends | typeof automationRuns.tells,
    automation?: string,
  ): AutomationRunRow[] =>
    run(() =>
      orm
        .select()
        .from(automationRuns)
        .where(
          and(
            isNotNull(column),
            automation === undefined ? undefined : ofAutomation(automation),
          ),
        )
        .orderBy(asc(automationRuns.dueAt), asc(automationRuns.id))
        .all(),
    )

  /** The rows just before and just after a time. */
  function beside(automation: string, at: Date): AutomationRunRow[] {
    const { dueAt } = automationRuns
    const side = (before: boolean) =>
      run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(
            and(
              ofAutomation(automation),
              before ? lte(dueAt, at) : gt(dueAt, at),
            ),
          )
          .orderBy(before ? desc(dueAt) : asc(dueAt))
          .limit(1)
          .all(),
      )
    return [...side(true), ...side(false)]
  }

  return {
    get: (id) =>
      run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(eq(automationRuns.id, id))
          .get(),
      ) ?? null,

    add,
    set,

    open: (automation) =>
      run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(and(ofAutomation(automation), isOpen))
          .orderBy(desc(automationRuns.dueAt))
          .limit(1)
          .get(),
      ) ?? null,

    allOpen: () =>
      run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(isOpen)
          .orderBy(asc(automationRuns.dueAt), asc(automationRuns.id))
          .all(),
      ),

    unsent: () => waiting(automationRuns.sends),
    untold: (automation) => waiting(automationRuns.tells, automation),

    // The order of the writes, because two fires can have one time, and the
    // clock can go back.
    hasNewer: ({ id, automationId, events: ofEvents }) =>
      ofEvents === null &&
      run(() =>
        orm
          .select({ id: automationRuns.id })
          .from(automationRuns)
          .where(
            and(
              ofAutomation(automationId),
              isNotNull(automationRuns.startedAt),
              isNull(automationRuns.events),
              sql`${automationRuns}.rowid > (
                SELECT one.rowid FROM automation_runs AS one WHERE one.id = ${id}
              )`,
            ),
          )
          .limit(1)
          .get(),
      ) !== undefined,

    unfired(automation, slots) {
      const [first] = slots
      if (first === undefined) return []
      const rows = run(() =>
        orm
          .select({
            key: automationRuns.slotKey,
            from: automationRuns.dueAt,
            to: automationRuns.dueTo,
            events: automationRuns.events,
          })
          .from(automationRuns)
          .where(
            and(
              ofAutomation(automation),
              eq(automationRuns.by, "trigger"),
              isNull(automationRuns.events),
              // One key has two instants when the clock of its zone goes back,
              // so the row can be from before the first of these.
              sql`${lastDue} >= ${first.at.getTime() - 24 * 3_600_000}`,
            ),
          )
          .all(),
      )
      return slots.filter(
        ({ at, key }) =>
          !rows.some(
            (row) =>
              row.key === key ||
              // A row of more than one due time has the key of the first.
              (row.to !== null && row.from <= at && at <= row.to),
          ),
      )
    },

    passedAfter: (now) =>
      run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(
            and(
              eq(automationRuns.by, "trigger"),
              isNull(automationRuns.events),
              inArray(automationRuns.outcome, ["skipped", "missed"]),
              sql`${lastDue} > ${now.getTime()}`,
            ),
          )
          .all(),
      ),

    remove(id) {
      run(() =>
        orm.delete(automationRuns).where(eq(automationRuns.id, id)).run(),
      )
    },

    times: (automation, since, until) =>
      run(() =>
        orm
          .select({ dueAt: automationRuns.dueAt })
          .from(automationRuns)
          .where(
            and(
              ofAutomation(automation),
              gt(automationRuns.dueAt, since),
              lte(automationRuns.dueAt, until),
              // Only a run has a thread.
              isNotNull(automationRuns.thread),
              // A run that failed before it started used nothing.
              or(
                isNull(automationRuns.outcome),
                ne(automationRuns.outcome, "failed"),
                isNotNull(automationRuns.startedAt),
              ),
            ),
          )
          .all(),
      ).map(({ dueAt }) => dueAt),

    pass(passed, slots) {
      const [first] = slots
      const to = slots.at(-1)?.at
      if (first === undefined || to === undefined) return
      const newest = run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(ofAutomation(passed.automationId))
          .orderBy(desc(lastDue))
          .limit(1)
          .get(),
      )
      if (
        newest !== undefined &&
        isSamePass(newest, passed) &&
        (newest.dueTo ?? newest.dueAt) < to
      ) {
        set(newest.id, { dueTo: to, count: newest.count + slots.length })
        return
      }
      add({
        id: crypto.randomUUID(),
        ...passed,
        slotKey: first.key,
        dueAt: first.at,
        dueTo: slots.length > 1 ? to : null,
        count: slots.length,
      })
    },

    passEvents({ detail, ...passed }, late) {
      const [first] = late
      const last = late.at(-1)
      if (first === undefined || last === undefined) return null
      const { automationId, outcome } = passed
      const by: AutomationRunBy = "trigger"
      const joined = beside(automationId, last.at).find((row) =>
        isSamePass(row, { by, ...passed }, true),
      )
      const id = joined?.id ?? crypto.randomUUID()
      events.settle(automationId, late, { run: id, state: outcome })
      const all = joined === undefined ? late : events.ofRun(id)
      const to = all.at(-1)?.at ?? last.at
      const fields = {
        dueAt: all[0]?.at ?? first.at,
        dueTo: all.length > 1 ? to : null,
        count: all.length,
        detail: detailOf(detail),
        events: all.length,
        eventWords: eventWordsOf(all),
      }
      if (joined === undefined) {
        add({ id, by, ...passed, slotKey: first.key, ...fields })
        return null
      }
      set(id, fields)
      return joined.dueTo ?? joined.dueAt
    },

    last: (automation) =>
      run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(
            and(
              ofAutomation(automation),
              or(
                isNull(automationRuns.outcome),
                notInArray(automationRuns.outcome, ["skipped", "missed"]),
              ),
            ),
          )
          .orderBy(desc(automationRuns.dueAt), desc(automationRuns.id))
          .limit(1)
          .get(),
      ) ?? null,

    page(automation, { before, limit }) {
      const { dueAt, id } = automationRuns
      const rows = run(() =>
        orm
          .select()
          .from(automationRuns)
          .where(
            and(
              ofAutomation(automation),
              before === undefined
                ? undefined
                : sql`(${dueAt}, ${id}) < (
                    SELECT cursor.due_at, cursor.id
                    FROM automation_runs AS cursor WHERE cursor.id = ${before}
                  )`,
            ),
          )
          .orderBy(desc(dueAt), desc(id))
          .limit(limit + 1)
          .all(),
      )
      const runs = rows.slice(0, limit)
      const next = rows.length > limit ? (runs.at(-1)?.id ?? null) : null
      return { runs, next }
    },
  }
}
