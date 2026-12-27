// The door for GitHub events (event triggers spec 5.7 and 5.10). It takes
// events from any source, and decides which automations they start. The filter
// is here and not in the runner, so one place says who can start a run.

import { claimEventsIn, listEventAutomations } from "../db/automation-events"
import { lockAutomationIn } from "../db/automation-runs"
import { inTransaction, ormOf } from "../db/runs"
import { settleEventsIn, type SettleEvents } from "./settle"

import type {
  AutomationTrigger,
  EventTrigger,
  GitHubEvent,
} from "@jrnxf/tiller/chat/protocol"

import type { EventSource } from "../db/automation-events"
import type { AutomationRecord } from "../db/automations"
import type { Db } from "../db/pool"

/** Whether the filter of a trigger lets an event through (spec 5.1). */
function passes(trigger: EventTrigger, event: GitHubEvent): boolean {
  if (trigger.filter.repository !== event.repository) return false
  switch (trigger.event) {
    case "pull_request.opened":
    case "issue.opened": {
      const { from, mine } = trigger.filter
      if (event.event !== trigger.event) return false
      // The owner is no stranger, also where they have no write access.
      if (event.mine === true) return mine === true
      return from === "anyone" || event.writer === true
    }
    case "label.added":
      // An issue form adds its labels in the name of the author, so a
      // stranger can cause this event (spec 5.10).
      return (
        event.event === "label.added" &&
        event.label === trigger.filter.label &&
        event.writer === true
      )
    case "check.failed": {
      const { branch, pullRequests, from } = trigger.filter
      if (event.event !== "check.failed") return false
      if (pullRequests === true) {
        return (
          event.number !== undefined &&
          (event.fork === false || from === "anyone")
        )
      }
      if (event.branch === undefined) return false
      return branch === undefined
        ? event.defaultBranch === true
        : event.branch === branch
    }
  }
}

/**
 * Whether an event is older than the automation. A Mac that slept can report
 * it for another automation of the same repository. A failed check has the
 * time of its read: it says what is red now.
 */
function isBefore(event: GitHubEvent, createdAt: Date): boolean {
  if (event.event === "check.failed") return false
  // GitHub writes a time in whole seconds.
  return event.at < Math.floor(createdAt.getTime() / 1000) * 1000
}

function wantedBy(
  { trigger, createdAt }: { trigger: AutomationTrigger; createdAt: Date },
  events: readonly GitHubEvent[],
): GitHubEvent[] {
  if (trigger.kind !== "event") return []
  return events.filter(
    (event) => passes(trigger, event) && !isBefore(event, createdAt),
  )
}

const isActiveOn = (automation: AutomationRecord, runner: string) =>
  automation.state === "active" &&
  automation.deletedAt === null &&
  automation.runner === runner

/**
 * Takes events for the automations of one runner. Each automation claims its
 * events and settles them once, in one transaction, so one report starts at
 * most one run of it. An error of one automation does not hold up the others.
 * It throws at the end, so the source reports the events again: the claims
 * that hold then change nothing.
 */
export async function takeEvents(
  { db, settle = settleEventsIn }: { db: Db; settle?: SettleEvents },
  {
    source,
    runner,
    events,
    now = new Date(),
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
      const after = await inTransaction(db, async (client) => {
        const tx = ormOf(client)
        // A pause or a change can come between the list and the lock.
        const automation = await lockAutomationIn(tx, listed.id)
        if (automation === null || !isActiveOn(automation, runner)) return null
        const wanted = wantedBy(automation, events)
        const claimed = await claimEventsIn(tx, automation.id, {
          source,
          events: wanted,
          now,
        })
        return claimed === 0 ? null : settle(tx, automation.id, now)
      })
      await after?.()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "An automation did not take its events.")
  }
}
