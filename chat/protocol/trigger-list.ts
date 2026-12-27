// The list of what a runner must read on GitHub (event triggers spec 5.13).
// The hub makes it from the active automations of the runner and sends it in
// the frame `triggers` (line.ts). It names repositories, events and branches,
// and nothing of an automation: no id, no name and no prompt.
import { z } from "zod"

import {
  type EventTrigger,
  gitHubEventNameSchema,
  type GitHubEventName,
} from "./automation-events"
import { isBranchName, repositoryKey } from "./repository-name"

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

// The runner puts the repository and each branch in a call of `gh`, so it
// checks them again. An event stays a text here: a newer hub can name one
// that this runner does not know.
const entrySchema = z.object({
  repository: z.string().refine((name) => repositoryKey(name) === name),
  events: z.array(z.string()),
  checks: z
    .object({
      defaultBranch: z.boolean(),
      branches: z.array(z.string().refine(isBranchName)),
      pullRequests: z.boolean(),
    })
    .optional(),
})

/**
 * Reads the list of a `triggers` frame. `refused` counts the entries that are
 * not valid and the events that this side does not know. The rest of the list
 * holds. Null when the value is no list at all.
 */
export function readGitHubTriggerList(
  value: unknown,
): { list: GitHubTriggers[]; refused: number } | null {
  if (!Array.isArray(value)) return null
  const list: GitHubTriggers[] = []
  let refused = 0
  for (const item of value) {
    const entry = entrySchema.safeParse(item)
    if (!entry.success) {
      refused += 1
      continue
    }
    const { repository, checks } = entry.data
    const events: GitHubEventName[] = []
    for (const name of entry.data.events) {
      const event = gitHubEventNameSchema.safeParse(name)
      // A check with no place to look for it gives nothing to read.
      if (
        event.success &&
        (event.data !== "check.failed" || checks !== undefined)
      ) {
        events.push(event.data)
      } else refused += 1
    }
    if (events.length === 0) continue
    list.push({
      repository,
      events,
      ...(checks !== undefined && events.includes("check.failed")
        ? { checks }
        : {}),
    })
  }
  return { list, refused }
}
