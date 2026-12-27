// The queries of GitHub events for automations (event triggers spec 5.7 and
// 5.11): the claim of an event for an automation, and what a runner said of
// its reads.

import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm"

import { toRecord, type AutomationRecord } from "./automations"
import { run, type Db, type Orm } from "./pool"
import { inTransaction, ormOf } from "./runs"
import {
  automationEvents,
  automations,
  runnerGithub,
  runnerGithubRepositories,
} from "./schema"

import type { GitHubEvent, GitHubReport } from "@jrnxf/tiller/chat/protocol"

/** Who reports events. A later source on the host adds its own name. */
export type EventSource = "runner"

/** The active automations of a runner that an event starts. */
export async function listEventAutomations(
  db: Db,
  runner: string,
): Promise<AutomationRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.runner, runner),
          eq(automations.state, "active"),
          isNull(automations.deletedAt),
          eq(sql`${automations.trigger}->>'kind'`, "event"),
        ),
      )
      .orderBy(automations.createdAt, automations.id),
  )
  return rows.map(toRecord)
}

/**
 * Claims events for an automation, and gives the count of the new ones. An
 * event that the automation took before stays as it is, whatever its state.
 */
export async function claimEventsIn(
  tx: Orm,
  automationId: string,
  {
    source,
    events,
    now,
  }: { source: EventSource; events: readonly GitHubEvent[]; now: Date },
): Promise<number> {
  if (events.length === 0) return 0
  const claimed = await run(
    tx
      .insert(automationEvents)
      .values(
        events.map((event) => ({
          automationId,
          key: event.key,
          event,
          // The clock of the runner can be ahead.
          at: new Date(Math.min(event.at, now.getTime())),
          reportedAt: now,
          source,
        })),
      )
      .onConflictDoNothing()
      .returning({ key: automationEvents.key }),
  )
  return claimed.length
}

/** An event that an automation took. */
export type TakenEvent = Pick<
  typeof automationEvents.$inferSelect,
  "key" | "event" | "at" | "reportedAt"
>

const taken = {
  key: automationEvents.key,
  event: automationEvents.event,
  at: automationEvents.at,
  reportedAt: automationEvents.reportedAt,
}

/** The events of an automation that wait, oldest first. */
export async function readWaitingEventsIn(
  tx: Orm,
  automationId: string,
): Promise<TakenEvent[]> {
  return run(
    tx
      .select(taken)
      .from(automationEvents)
      .where(
        and(
          eq(automationEvents.automationId, automationId),
          eq(automationEvents.state, "waits"),
        ),
      )
      .orderBy(automationEvents.at, automationEvents.key),
  )
}

/** The events of a row of the history, oldest first. */
export async function readRunEventsIn(
  tx: Orm,
  runId: string,
): Promise<TakenEvent[]> {
  return run(
    tx
      .select(taken)
      .from(automationEvents)
      .where(eq(automationEvents.run, runId))
      .orderBy(automationEvents.at, automationEvents.key),
  )
}

/** Puts events in a row of the history: they wait no more. */
export async function setEventsRunIn(
  tx: Orm,
  automationId: string,
  events: readonly TakenEvent[],
  to: { run: string; state: "sent" | "missed" | "skipped" },
): Promise<void> {
  if (events.length === 0) return
  const keys = events.map(({ key }) => key)
  await run(
    tx
      .update(automationEvents)
      .set(to)
      .where(
        and(
          eq(automationEvents.automationId, automationId),
          inArray(automationEvents.key, keys),
        ),
      ),
  )
}

/**
 * Stores the states of a report (spec 5.11). A repository that the report
 * does not name keeps its state and the time of its last read. A report that
 * comes after a newer one changes nothing.
 */
export async function storeGitHubStates(
  db: Db,
  runner: string,
  report: Pick<GitHubReport, "readAt" | "github" | "repositories">,
  now: Date,
): Promise<void> {
  // The clock of the runner can be ahead. A time to come would hold off each
  // later report.
  const readAt = new Date(Math.min(report.readAt, now.getTime()))
  const repositories = Object.entries(report.repositories)
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // This row comes first: its lock keeps two reports of a runner apart.
    await run(
      tx
        .insert(runnerGithub)
        .values({ runner, state: report.github, readAt })
        .onConflictDoUpdate({
          target: runnerGithub.runner,
          set: { state: report.github, readAt },
          setWhere: lte(runnerGithub.readAt, readAt),
        }),
    )
    if (repositories.length === 0) return
    await run(
      tx
        .insert(runnerGithubRepositories)
        .values(
          repositories.map(([repository, state]) => ({
            runner,
            repository,
            state,
            readAt,
          })),
        )
        .onConflictDoUpdate({
          target: [
            runnerGithubRepositories.runner,
            runnerGithubRepositories.repository,
          ],
          set: { state: sql`excluded.state`, readAt },
          setWhere: lte(runnerGithubRepositories.readAt, readAt),
        }),
    )
  })
}
