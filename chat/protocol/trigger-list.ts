// The list of what a runner must read on GitHub (event triggers spec 5.13).
// The clock of the runner makes it from the active automations, and the hub
// from its own ones for the frame `triggers` (line.ts). It names
// repositories, events and branches, and nothing of an automation: no id, no
// name and no prompt.
import type { EventTrigger, GitHubEventName } from "./automation-events"

/** Where the runner looks for a failed check. */
export type GitHubCheckPlaces = {
  defaultBranch: boolean
  /** The branches that a trigger names. */
  branches: string[]
  /** The heads of the open pull requests. */
  pullRequests: boolean
}

/** What the runner must read of one repository. */
export type GitHubTriggers = {
  /** `owner/name` in lowercase. The list holds each repository once. */
  repository: string
  events: GitHubEventName[]
  /** Only with the event `check.failed`. */
  checks?: GitHubCheckPlaces
}

/** The list of these triggers. Equal triggers in any order give one list. */
export function gitHubTriggerList(
  triggers: readonly EventTrigger[],
): GitHubTriggers[] {
  const byRepository = new Map<
    string,
    { events: Set<GitHubEventName>; checks: GitHubCheckPlaces }
  >()
  for (const { event, filter } of triggers) {
    const entry = byRepository.get(filter.repository) ?? {
      events: new Set(),
      checks: { defaultBranch: false, branches: [], pullRequests: false },
    }
    byRepository.set(filter.repository, entry)
    entry.events.add(event)
    if (event !== "check.failed") continue
    const { checks } = entry
    if (filter.pullRequests) checks.pullRequests = true
    else if (filter.branch === undefined) checks.defaultBranch = true
    else if (!checks.branches.includes(filter.branch)) {
      checks.branches.push(filter.branch)
    }
  }
  return [...byRepository.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([repository, { events, checks }]) => ({
      repository,
      events: [...events].toSorted(),
      ...(events.has("check.failed")
        ? { checks: { ...checks, branches: checks.branches.toSorted() } }
        : {}),
    }))
}
