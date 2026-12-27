// The door for GitHub events (event triggers spec 5.7 and 5.10). It takes
// events from any source, and decides which automations they start. The filter
// is in shared/automations/event-filter.ts.

import { wantedBy } from "../../shared/automations/event-filter"
import { claimEventsIn, listEventAutomations } from "../db/automation-events"
import { wakeEventsIn } from "../db/automation-jobs"
import { lockAutomationIn } from "../db/automation-runs"
import { inTransaction, ormOf } from "../db/transaction"

import type { GitHubEvent } from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "../../shared/automations/record"
import type { EventSource } from "../db/automation-events"
import type { Db, Orm } from "../db/pool"

/**
 * Makes sure that the events that wait get settled. The caller holds the lock
 * of the automation in `tx`. A throw takes the claim back too, so the runner
 * reports the events again.
 */
export type WakeEvents = (tx: Orm, id: string, now: Date) => Promise<void>

const isActiveOn = (automation: AutomationRecord, runner: string) =>
  automation.state === "active" &&
  automation.deletedAt === null &&
  automation.runner === runner

/**
 * Takes events for the automations of one runner. Each automation claims its
 * events and wakes its settle once (./settle.ts), in one transaction, so one
 * report starts at most one run of it. An error of one automation does not hold up the others.
 * It throws at the end, so the source reports the events again: the claims
 * that hold then change nothing.
 */
export async function takeEvents(
  { db, wake = wakeEventsIn }: { db: Db; wake?: WakeEvents },
  {
    source,
    runner,
    events,
    now: fixedNow,
  }: {
    source: EventSource
    runner: string
    events: readonly GitHubEvent[]
    now?: Date
  },
): Promise<void> {
  if (events.length === 0) return
  const errors: unknown[] = []
  for (const listed of await listEventAutomations(db, runner)) {
    if (wantedBy(listed, events).length === 0) continue
    try {
      await inTransaction(db, async (client) => {
        const tx = ormOf(client)
        // A pause or a change can come between the list and the lock.
        const automation = await lockAutomationIn(tx, listed.id)
        if (automation === null || !isActiveOn(automation, runner)) return
        // After the lock: a claim must not look older than a change that
        // held the lock before it.
        const now = fixedNow ?? new Date()
        const wanted = wantedBy(automation, events)
        const claimed = await claimEventsIn(tx, automation.id, {
          source,
          events: wanted,
          now,
        })
        if (claimed > 0) await wake(tx, automation.id, now)
      })
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "An automation did not take its events.")
  }
}
