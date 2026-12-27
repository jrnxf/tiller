// The events of one read of a repository (event triggers spec 5.3 and 5.4).
// `eventsOf` is a pure function: one answer of GitHub always gives the same
// keys, so one event never starts two runs.
import {
  gitHubEventKey,
  gitHubEventSchema,
  parseRepository,
} from "@jrnxf/tiller/chat/protocol"

import { GithubError } from "../github/client"
import { DEFAULT_PLACE } from "../store/events"

import type {
  GitHubEvent,
  GitHubRepositoryState,
  GitHubTriggers,
} from "@jrnxf/tiller/chat/protocol"

import type {
  GithubClient,
  LabelRead,
  OpenItem,
  OpenPullRequest,
  RepositoryParts,
  RepositoryRead,
} from "../github/client"
import type { EventWatch, FoundEvent } from "../store/events"

// With its name, so a new default branch gets a first read of its own. It is
// often the old one with a new name, and red at the same commit.
const defaultPlace = (branch: string | null) =>
  branch === null ? DEFAULT_PLACE : `${DEFAULT_PLACE}:${branch}`
const PULL_REQUESTS = "pull_requests"
const branchPlace = (branch: string) => `branch:${branch}`

/** The parts of a repository that its triggers need, and no other one. */
export function partsOf(
  { events, checks }: GitHubTriggers,
  since: number,
): RepositoryParts {
  const labels = events.includes("label.added")
  return {
    defaultBranch: checks?.defaultBranch ?? false,
    branches: checks?.branches ?? [],
    pullRequests:
      labels ||
      events.includes("pull_request.opened") ||
      (checks?.pullRequests ?? false),
    issues: labels || events.includes("issue.opened"),
    since,
  }
}

/**
 * Each watch of a repository, as the store keeps it. `defaultBranch` is the
 * one that a read gave. Null when it is not known.
 */
export function watchesOf(
  { events, checks }: GitHubTriggers,
  defaultBranch: string | null,
): EventWatch[] {
  return events.flatMap((event): EventWatch[] => {
    if (event !== "check.failed") return [{ event, place: "" }]
    return [
      ...(checks?.defaultBranch ? [defaultPlace(defaultBranch)] : []),
      ...(checks?.branches ?? []).map(branchPlace),
      ...(checks?.pullRequests ? [PULL_REQUESTS] : []),
    ].map((place) => ({ event, place }))
  })
}

/** The watches that find this event. */
function watchesFor(
  event: GitHubEvent,
  watches: readonly EventWatch[],
): EventWatch[] {
  return watches.filter((watch) => {
    if (watch.event !== event.event) return false
    if (event.event !== "check.failed") return true
    if (event.branch === undefined) return watch.place === PULL_REQUESTS
    return (
      watch.place === branchPlace(event.branch) ||
      (event.defaultBranch === true &&
        watch.place === defaultPlace(event.branch))
    )
  })
}

const sameLogin = (a: string | null, b: string | null) =>
  a?.toLowerCase() === b?.toLowerCase()

/** The facts of a person: the author of an item, or who added a label. */
const person = (login: string | null, writer: boolean, viewer: string) => ({
  ...(login === null ? {} : { login }),
  writer,
  mine: sameLogin(login, viewer),
})

/**
 * Who added a label can start a run, less one case: an issue form adds its
 * labels in the name of the author, who can be a stranger (spec 5.10). Two
 * deleted accounts count as one person.
 */
const labelWriter = (item: OpenItem, label: LabelRead) =>
  item.writer || !sameLogin(label.by, item.author)

/** What `gitHubEventKey` reads, and the other facts of an event. */
type KeylessEvent = Parameters<typeof gitHubEventKey>[0] & Partial<GitHubEvent>

/**
 * The events of a read that `wanted` asks for, the oldest first, each one
 * once. `readAt` is the time of the read, in ms.
 */
export function eventsOf(
  wanted: GitHubTriggers,
  read: RepositoryRead,
  readAt: number,
): GitHubEvent[] {
  const { repository } = wanted
  const wants = new Set(wanted.events)
  const facts = { repository, private: read.private }
  const found: KeylessEvent[] = []

  function addItem(item: OpenItem, pullRequest: OpenPullRequest | null) {
    const about = {
      ...facts,
      number: item.number,
      title: item.title,
      link: item.url,
      ...(pullRequest === null
        ? {}
        : {
            draft: pullRequest.draft,
            fork: pullRequest.fork,
            ...(pullRequest.commit === null
              ? {}
              : { head: pullRequest.commit.head }),
          }),
    }
    const author = person(item.author, item.writer, read.viewer)
    const opened = pullRequest === null ? "issue.opened" : "pull_request.opened"
    if (wants.has(opened)) {
      found.push({ ...about, ...author, event: opened, at: item.createdAt })
    }
    if (wants.has("label.added")) {
      for (const label of item.labels) {
        found.push({
          ...about,
          ...person(label.by, labelWriter(item, label), read.viewer),
          event: "label.added",
          label: label.name,
          at: label.at,
        })
      }
    }
    if (wanted.checks?.pullRequests && pullRequest?.commit?.failed) {
      found.push({ ...about, ...author, event: "check.failed", at: readAt })
    }
  }
  for (const item of read.pullRequests) addItem(item, item)
  for (const item of read.issues) addItem(item, null)
  for (const { branch, head, failed } of read.branches) {
    if (!failed) continue
    found.push({
      ...facts,
      event: "check.failed",
      at: readAt,
      branch,
      head,
      defaultBranch: branch === read.defaultBranch,
      link: `https://github.com/${repository}/commit/${head}`,
    })
  }

  const byKey = new Map<string, GitHubEvent>()
  for (const event of found) {
    // The service refuses a whole report for one event that is not valid, so
    // such an event stops here. The schema also cleans the texts.
    const checked = gitHubEventSchema.safeParse({
      ...event,
      key: gitHubEventKey(event),
    })
    if (checked.success) byKey.set(checked.data.key, checked.data)
  }
  return [...byKey.values()].toSorted((a, b) => a.at - b.at)
}

/** Each open pull request of a read, with the time of its newest part. */
export type PullRequestTimes = ReadonlyMap<number, number>

/**
 * The events with their watches, as `unseen` of the store takes them.
 * `before` is the pull requests of the read before, or null with none.
 *
 * A comment or a reopen brings an old pull request into a read, and its
 * check can be red for a long time. So a red pull request that the read
 * before did not hold gets the time of its commit. After a start of the
 * runner that read is not known. Then only a repository with more pull
 * requests than one read holds can bring one in.
 */
export function foundOf(
  all: readonly EventWatch[],
  read: Pick<RepositoryEvents, "events" | "state" | "pullRequests">,
  before: PullRequestTimes | null,
): FoundEvent[] {
  const isBack = (number: number) =>
    before === null ? read.state === "partial" : !before.has(number)
  return read.events.map((event) => {
    const { key, number } = event
    const watches = watchesFor(event, all)
    if (event.event !== "check.failed") return { key, at: event.at, watches }
    const at =
      number !== undefined && isBack(number)
        ? (read.pullRequests.get(number) ?? null)
        : null
    return { key, at, watches }
  })
}

/** The answer of one read, for the report and for the pace. */
export type RepositoryEvents = {
  state: GitHubRepositoryState
  events: GitHubEvent[]
  defaultBranch: string | null
  pullRequests: PullRequestTimes
  /** The newest change of it, in ms: the `since` of the next read. */
  newest: number
  /** The branches that a trigger names and that do not exist. */
  missing: string[]
  /** More changed than one read gives, so events are lost. */
  cut: boolean
  /** The points that the sign-in has left, when GitHub gave them. */
  remaining: number | null
}

/**
 * Reads one repository. `since` is the newest change of the read before.
 *
 * A repository that the sign-in cannot read is a
 * state, `no_access`. It throws a `GithubError` for each other failure.
 *
 * Give the events to `unseen` of the store only with the state `ok` or
 * `partial`. With `no_access` nothing was read, so it is no first read.
 */
export async function readEvents(
  client: Pick<GithubClient, "repository">,
  wanted: GitHubTriggers,
  readAt: number,
  since: number,
  signal?: AbortSignal,
): Promise<RepositoryEvents> {
  const name = parseRepository(wanted.repository)
  if (name === null) throw new GithubError("failed")
  let read: RepositoryRead
  try {
    read = await client.repository(name, partsOf(wanted, since), signal)
  } catch (error) {
    if (error instanceof GithubError && error.kind === "not_found") {
      return {
        state: "no_access",
        events: [],
        defaultBranch: null,
        pullRequests: new Map(),
        newest: since,
        missing: [],
        cut: false,
        remaining: null,
      }
    }
    throw error
  }
  const items = [...read.pullRequests, ...read.issues].map(
    ({ updatedAt }) => updatedAt,
  )
  return {
    state: read.morePullRequests ? "partial" : "ok",
    events: eventsOf(wanted, read, readAt),
    defaultBranch: read.defaultBranch,
    pullRequests: new Map(
      read.pullRequests.map(({ number, createdAt, commit }) => [
        number,
        Math.max(createdAt, commit?.committedAt ?? createdAt),
      ]),
    ),
    newest: items.length === 0 ? since : Math.max(...items),
    missing: (wanted.checks?.branches ?? []).filter(
      (name) => !read.branches.some(({ branch }) => branch === name),
    ),
    cut: read.cut,
    remaining: read.remaining,
  }
}
