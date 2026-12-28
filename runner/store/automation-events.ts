// The GitHub events that each automation took (event triggers spec 5.7). The
// keys that the read of GitHub saw are in ./events.ts.
import { and, asc, eq, inArray } from "drizzle-orm"

import { run } from "./run"
import { automationEvents } from "./schema"

import type { GitHubEvent } from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** An event that an automation took. */
export type TakenEvent = Pick<
  typeof automationEvents.$inferSelect,
  "key" | "event" | "at" | "reportedAt"
>

export type AutomationEventRows = {
  /**
   * Takes events for an automation, and gives the count of the new ones. An
   * event that it took before stays as it is, whatever its state.
   */
  claim(automation: string, events: readonly GitHubEvent[], now: Date): number
  /** The events of an automation that wait, the oldest first. */
  waiting(automation: string): TakenEvent[]
  /** The automations with an event that waits. */
  waiters(): string[]
  /** The events of a row of the history, the oldest first. */
  ofRun(run: string): TakenEvent[]
  /** Puts events in a row of the history: they wait no more. */
  settle(
    automation: string,
    events: readonly TakenEvent[],
    to: { run: string; state: "sent" | "missed" | "skipped" },
  ): void
  /** The events of a run that never started are missed with it. */
  missRun(run: string): void
}

const taken = {
  key: automationEvents.key,
  event: automationEvents.event,
  at: automationEvents.at,
  reportedAt: automationEvents.reportedAt,
}

const inOrder = [asc(automationEvents.at), asc(automationEvents.key)] as const

export function automationEventRows(
  orm: BunSQLiteDatabase,
): AutomationEventRows {
  return {
    claim(automation, events, now) {
      if (events.length === 0) return 0
      return run(() =>
        orm
          .insert(automationEvents)
          .values(
            events.map((event) => ({
              automationId: automation,
              key: event.key,
              event,
              // The clock of GitHub can be ahead.
              at: new Date(Math.min(event.at, now.getTime())),
              reportedAt: now,
              state: "waits" as const,
            })),
          )
          .onConflictDoNothing()
          .returning({ key: automationEvents.key })
          .all(),
      ).length
    },

    waiting: (automation) =>
      run(() =>
        orm
          .select(taken)
          .from(automationEvents)
          .where(
            and(
              eq(automationEvents.state, "waits"),
              eq(automationEvents.automationId, automation),
            ),
          )
          .orderBy(...inOrder)
          .all(),
      ),

    waiters: () =>
      run(() =>
        orm
          .selectDistinct({ id: automationEvents.automationId })
          .from(automationEvents)
          .where(eq(automationEvents.state, "waits"))
          .orderBy(asc(automationEvents.automationId))
          .all(),
      ).map(({ id }) => id),

    ofRun: (id) =>
      run(() =>
        orm
          .select(taken)
          .from(automationEvents)
          .where(eq(automationEvents.run, id))
          .orderBy(...inOrder)
          .all(),
      ),

    settle(automation, events, to) {
      if (events.length === 0) return
      const keys = events.map(({ key }) => key)
      run(() =>
        orm
          .update(automationEvents)
          .set(to)
          .where(
            and(
              eq(automationEvents.automationId, automation),
              inArray(automationEvents.key, keys),
            ),
          )
          .run(),
      )
    },

    missRun(id) {
      run(() =>
        orm
          .update(automationEvents)
          .set({ state: "missed" })
          .where(eq(automationEvents.run, id))
          .run(),
      )
    },
  }
}
