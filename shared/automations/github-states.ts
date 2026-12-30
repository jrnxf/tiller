// The states of the GitHub reads (event triggers spec 5.11): which one an
// automation shows, and the push for the ones that only the owner can end.

import { type AutomationPush, automationUrl } from "./push"

import type {
  EventTrigger,
  GitHubReadState,
  GitHubRepositoryState,
} from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "./record"

/** The values of `eventTrouble` in the API, the first of the order first. */
export type EventTrouble =
  | "github_signed_out"
  | "github_missing"
  | "repository_no_access"
  | "github_limited"
  | "repository_partial"

/** How the reads of GitHub of the runner went. */
export type RunnerGitHub = {
  state: GitHubReadState
  /** By the name in lowercase. */
  repositories: Map<string, { state: GitHubRepositoryState; readAt: Date }>
}

/** Whether the runner reads the list of the open pull requests for it. */
const readsPullRequests = (trigger: EventTrigger): boolean =>
  trigger.event === "check.failed"
    ? trigger.filter.pullRequests === true
    : trigger.event !== "issue.opened"

/**
 * The state that an automation shows, or null for none. `github` is
 * undefined before the first read. With two, the first of this order counts:
 * what the owner must act on, then what stops the reads for now, then what
 * makes them slow or not whole.
 */
export function eventTroubleOf(
  { trigger, state, deletedAt }: AutomationRecord,
  github: RunnerGitHub | undefined,
): EventTrouble | null {
  if (trigger.kind !== "event") return null
  // The runner reads nothing for it, so what is stored can be old.
  if (state !== "active" || deletedAt !== null) return null
  if (github?.state === "signed_out") return "github_signed_out"
  if (github?.state === "missing") return "github_missing"
  const repository = github?.repositories.get(trigger.filter.repository)
  if (repository?.state === "no_access") return "repository_no_access"
  if (github?.state === "limited") return "github_limited"
  return repository?.state === "partial" && readsPullRequests(trigger)
    ? "repository_partial"
    : null
}

/** "a", "a and b", or "a, b and 3 more". */
function namesOf(names: readonly string[]): string {
  const shown = names.length > 3 ? names.slice(0, 2) : names.slice(0, -1)
  const last =
    names.length > 3 ? `${names.length - 2} more` : (names.at(-1) ?? "")
  return shown.length === 0 ? last : `${shown.join(", ")} and ${last}`
}

/** A push that the caller must send now. No other report gets the same one. */
export type GitHubPushClaim = {
  /** The runner has no GitHub sign-in. `repositories` is then empty. */
  signIn: boolean
  /** The repositories that the sign-in cannot read. */
  repositories: string[]
  /** The ids of the active automations that it is about. */
  automations: string[]
}

/** The one push of a state that began (spec 5.11). */
export function gitHubPush(
  { signIn, repositories, automations }: GitHubPushClaim,
  runnerName: string,
): AutomationPush {
  const [only] = automations
  const url =
    only !== undefined && automations.length === 1
      ? automationUrl(only)
      : "/automations"
  return signIn
    ? {
        title: `No GitHub events on ${runnerName}`,
        body: `Sign in to GitHub with gh auth login on ${runnerName}.`,
        url,
      }
    : {
        title: `No GitHub events from ${namesOf(repositories)}`,
        body: `The GitHub sign-in of ${runnerName} cannot read ${namesOf(repositories)}.`,
        url,
      }
}
