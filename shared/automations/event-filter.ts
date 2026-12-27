// Which GitHub events start an automation (event triggers spec 5.1). The
// filter is here and not in the reader of GitHub, so one place says who can
// start a run.

import type { EventTrigger, GitHubEvent } from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "./record"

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
 * Whether an event is older than the automation, or than its last resume or
 * its trigger. A Mac that slept can report one for another automation of the
 * same repository, and it never saw a pause of that time. A failed check has
 * the time of its read: it says what is red now.
 */
function isBefore(event: GitHubEvent, since: Date): boolean {
  if (event.event === "check.failed") return false
  // GitHub writes a time in whole seconds.
  return event.at < Math.floor(since.getTime() / 1000) * 1000
}

/** The events that start this automation. */
export function wantedBy(
  {
    trigger,
    createdAt,
    eventsSince,
  }: Pick<AutomationRecord, "trigger" | "createdAt" | "eventsSince">,
  events: readonly GitHubEvent[],
): GitHubEvent[] {
  if (trigger.kind !== "event") return []
  const since = eventsSince ?? createdAt
  return events.filter(
    (event) => passes(trigger, event) && !isBefore(event, since),
  )
}
