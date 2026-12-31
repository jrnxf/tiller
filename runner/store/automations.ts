// The automations of the runner, their settings and the last tick of their
// clock (no server spec 5.8). The history is in ./automation-runs.ts, and the
// GitHub events that wait are in ./automation-events.ts. The rules of a write
// are in shared/automations/ and in runner/clock/.
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm"

import {
  patchedModes,
  settingsOf,
  type ChangedSettings,
} from "../../shared/automations/settings"
import { run } from "./run"
import {
  automationClock,
  automationReceipts,
  automations,
  automationSettings,
} from "./schema"

import type {
  AutomationSettings,
  AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"
import type { AnyColumn } from "drizzle-orm"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

import type {
  AutomationKind,
  AutomationRecord,
} from "../../shared/automations/record"
import type { RunNote } from "../../shared/automations/run-end"

/** The fields that a write can set. An undefined field stays as it is. */
export type AutomationFields = Partial<
  Omit<AutomationRecord, "id" | "kind" | "madeBy" | "createdAt" | "runner">
> & { noteClearedAt?: Date }

export type AutomationRows = {
  /** One automation, deleted ones too, or null. */
  get(id: string): AutomationRecord | null
  /** Each one that is not deleted, the next due time first. */
  list(): AutomationRecord[]
  /** The ones whose due time has come, the oldest due time first. */
  due(now: Date): AutomationRecord[]
  /** The ones whose due time comes after `now`. */
  later(now: Date): AutomationRecord[]
  /** The active ones that a GitHub event starts, the oldest first. */
  onEvents(): AutomationRecord[]
  /** How many runs are active. A reminder does not count. */
  active(): number
  /** The automation that a thread made with this kind and name, or null. */
  twin(thread: string, kind: AutomationKind, name: string): string | null
  add(record: Omit<AutomationRecord, "runner">): void
  /** Sets fields. It leaves `updatedAt` alone unless the caller names it. */
  set(id: string, fields: AutomationFields): void
  /** Keeps the note of a run, unless the owner cleared a newer one. */
  setNote(id: string, note: RunNote): void
  /** The automation that the write with this key made or changed, or null. */
  written(key: string): string | null
  /** Keeps the key of a write, in the transaction of that write. */
  keepWritten(key: string, id: string, at: Date): void
  settings(): AutomationSettings
  changeSettings(patch: AutomationSettingsPatch): AutomationSettings
  /**
   * Moves each time of a save or a resume that comes after `now` back by
   * `ms`, and to `now` at most. Gives the ids of what changed.
   */
  moveBack(now: Date, ms: number): string[]
  lastTick(): Date | null
  ticked(now: Date): void
}

type Row = typeof automations.$inferSelect

const kept = isNull(automations.deletedAt)

/** `runner`: the id of this runner, which each automation runs on. */
export function automationRows(
  orm: BunSQLiteDatabase,
  runner: string,
): AutomationRows {
  function recordOf(row: Row): AutomationRecord {
    // Only the write of a note reads the time of the last clear.
    const { noteClearedAt: _, ...fields } = row
    // A reminder at a time with no thread is a push, and needs no runner.
    const needs =
      row.kind === "run" || row.thread !== null || row.trigger.kind === "event"
    return { ...fields, runner: needs ? runner : null }
  }

  const changed = (): ChangedSettings | undefined =>
    run(() => orm.select().from(automationSettings).get())

  return {
    get(id) {
      const row = run(() =>
        orm.select().from(automations).where(eq(automations.id, id)).get(),
      )
      return row === undefined ? null : recordOf(row)
    },

    written: (key) =>
      run(() =>
        orm
          .select({ automation: automationReceipts.automation })
          .from(automationReceipts)
          .where(eq(automationReceipts.key, key))
          .get(),
      )?.automation ?? null,

    keepWritten(key, id, at) {
      run(() =>
        orm
          .insert(automationReceipts)
          .values({ key, automation: id, at })
          .run(),
      )
    },

    list: () =>
      run(() =>
        orm
          .select()
          .from(automations)
          .where(kept)
          .orderBy(
            sql`${automations.nextAt} ASC NULLS LAST`,
            desc(automations.createdAt),
            asc(automations.id),
          )
          .all(),
      ).map(recordOf),

    due: (now) =>
      run(() =>
        orm
          .select()
          .from(automations)
          .where(
            and(isNotNull(automations.nextAt), lte(automations.nextAt, now)),
          )
          .orderBy(asc(automations.nextAt), asc(automations.id))
          .all(),
      ).map(recordOf),

    later: (now) =>
      run(() =>
        orm
          .select()
          .from(automations)
          .where(gt(automations.nextAt, now))
          .orderBy(asc(automations.nextAt), asc(automations.id))
          .all(),
      ).map(recordOf),

    onEvents: () =>
      run(() =>
        orm
          .select()
          .from(automations)
          .where(
            and(
              kept,
              eq(automations.state, "active"),
              eq(sql`json_extract(${automations.trigger}, '$.kind')`, "event"),
            ),
          )
          .orderBy(asc(automations.createdAt), asc(automations.id))
          .all(),
      ).map(recordOf),

    active() {
      const row = run(() =>
        orm
          .select({ active: count() })
          .from(automations)
          .where(
            and(
              kept,
              eq(automations.kind, "run"),
              eq(automations.state, "active"),
            ),
          )
          .get(),
      )
      return row?.active ?? 0
    },

    twin(thread, kind, name) {
      const row = run(() =>
        orm
          .select({ id: automations.id })
          .from(automations)
          .where(
            and(
              kept,
              eq(sql`json_extract(${automations.madeBy}, '$.thread')`, thread),
              eq(automations.kind, kind),
              eq(automations.name, name),
            ),
          )
          .get(),
      )
      return row?.id ?? null
    },

    add(record) {
      run(() => orm.insert(automations).values(record).run())
    },

    set(id, fields) {
      run(() =>
        orm.update(automations).set(fields).where(eq(automations.id, id)).run(),
      )
    },

    setNote(id, { text, at }) {
      run(() =>
        orm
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
          )
          .run(),
      )
    },

    moveBack(now, ms) {
      const back = (column: AnyColumn) =>
        sql`min(${column} - ${ms}, ${now.getTime()})`
      const fields = ["createdAt", "updatedAt", "eventsSince"] as const
      const moved = fields.flatMap((field) =>
        run(() =>
          orm
            .update(automations)
            .set({ [field]: back(automations[field]) })
            .where(gt(automations[field], now))
            .returning({ id: automations.id })
            .all(),
        ),
      )
      return [...new Set(moved.map(({ id }) => id))]
    },

    settings: () => settingsOf(changed()),

    changeSettings(patch) {
      return orm.transaction(
        () => {
          const before = changed()
          const set = {
            ...patch.limits,
            ...patch.defaults,
            modes: patchedModes(before?.modes ?? {}, patch.modes),
          }
          run(() =>
            orm
              .insert(automationSettings)
              .values({ id: 1, ...set })
              .onConflictDoUpdate({ target: automationSettings.id, set })
              .run(),
          )
          return settingsOf(changed())
        },
        { behavior: "immediate" },
      )
    },

    lastTick() {
      const row = run(() => orm.select().from(automationClock).get())
      return row?.lastTickAt ?? null
    },

    ticked(now) {
      const set = { lastTickAt: now }
      run(() =>
        orm
          .insert(automationClock)
          .values({ id: 1, ...set })
          .onConflictDoUpdate({ target: automationClock.id, set })
          .run(),
      )
    },
  }
}
