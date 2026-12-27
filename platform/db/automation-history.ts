// The reads of the history of automations (automations spec 5.11 and 5.14).

import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm"

import { run, type Db } from "./pool"
import { automationRuns, automations, threadCopies } from "./schema"

import type { AutomationRunRow } from "./automation-runs"

/**
 * The newest run of each automation that has one, by automation id. A due
 * time that was skipped or missed is no run.
 */
export async function lastAutomationRuns(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, AutomationRunRow>> {
  if (ids.length === 0) return new Map()
  // One read of the index for each automation, whatever the history holds.
  const last = db.orm
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automations.id),
        or(
          isNull(automationRuns.outcome),
          notInArray(automationRuns.outcome, ["skipped", "missed"]),
        ),
      ),
    )
    .orderBy(desc(automationRuns.dueAt), desc(automationRuns.id))
    .limit(1)
    .as("last")
  const rows = await run(
    db.orm
      .select()
      .from(automations)
      .innerJoinLateral(last, sql`true`)
      .where(inArray(automations.id, [...ids])),
  )
  return new Map(rows.map((row) => [row.last.automationId, row.last]))
}

/** Which of these threads the hub has a copy of now, so a link opens them. */
export async function readLiveThreads(
  db: Db,
  threads: readonly string[],
): Promise<Set<string>> {
  if (threads.length === 0) return new Set()
  const rows = await run(
    db.orm
      .select({ id: threadCopies.threadId })
      .from(threadCopies)
      .where(
        and(
          inArray(threadCopies.threadId, [...new Set(threads)]),
          isNull(threadCopies.goneAt),
        ),
      ),
  )
  return new Set(rows.map(({ id }) => id))
}

/**
 * A page of the history of an automation, newest first. `before` is the id
 * of the last row of the page before.
 */
export async function pageAutomationRuns(
  db: Db,
  automation: string,
  options: { before?: string; limit: number },
): Promise<{ runs: AutomationRunRow[]; next: string | null }> {
  const { before, limit } = options
  const rows = await run(
    db.orm
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automation),
          before === undefined
            ? undefined
            : sql`(${automationRuns.dueAt}, ${automationRuns.id}) < (
                SELECT cursor.due_at, cursor.id FROM automation_runs AS cursor
                WHERE cursor.id = ${before}
              )`,
        ),
      )
      .orderBy(desc(automationRuns.dueAt), desc(automationRuns.id))
      .limit(limit + 1),
  )
  const runs = rows.slice(0, limit)
  return {
    runs,
    next: rows.length > limit ? (runs.at(-1)?.id ?? null) : null,
  }
}
