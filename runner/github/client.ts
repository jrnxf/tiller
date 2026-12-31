// The GitHub client of the runner (tools for threads spec 5.1 and 5.9). It
// runs the `gh` of a trusted folder of the owner's shell `PATH`, with only
// those folders on its `PATH` (`ownerTool`, `trustedPath`). `gh` holds the
// owner's sign-in. The runner reads a GitHub token only to hand it to `gh`
// (`ghLogin`): it never stores, logs or shows one.
//
// Each call:
// - gives `gh` its arguments as a list, with no shell;
// - checks each value from an agent, a link or a folder against a strict
//   pattern first, and passes it as the value of a flag (`-f name=value`),
//   so it can never become a flag;
// - gives `gh` a new config folder, so no setting of the owner's `gh` counts;
// - has a time limit, after which the process group of `gh` is killed;
// - keeps the output of `gh auth status` out of each log: it holds a masked
//   token line, so the check reads only the exit code.

import {
  formatRepository,
  isBranchName,
  parseRepository,
} from "@jrnxf/tiller/chat/protocol"

import { ownerTool, refusedReason, trustedPath } from "../system/tools"
import { GitError } from "./git"
import {
  RunAborted,
  runLimited,
  TimeLimitReached,
  type LimitedRun,
} from "./limited"
import { ghLogin } from "./login"
import { inScratch } from "./scratch"

import type {
  GithubSignIn,
  PullRequestCheck,
  RepositoryName,
} from "@jrnxf/tiller/chat/protocol"

/** The time limit of one `gh` call, in ms. */
export const GH_LIMIT_MS = 20_000

/** The host of each call. `GH_HOST` of the owner's shell does not move it. */
const HOST = "github.com"

/** The repository of a git remote URL on GitHub, or null. */
export function repositoryOfRemote(url: string): RepositoryName | null {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    )
  return match?.[1] === undefined ? null : parseRepository(match[1])
}

/** Why a call failed, each with a plain sentence for the owner. */
export type GithubFailure =
  | "missing"
  | "signed_out"
  | "not_found"
  | "rate_limit"
  | "timeout"
  | "failed"

const SENTENCES: Record<GithubFailure, string> = {
  missing: refusedReason("The GitHub CLI (`gh`)"),
  signed_out:
    "Sign in to GitHub with `gh auth login` on the machine that runs the agents.",
  not_found:
    "GitHub has no such pull request, or the sign-in of the machine that runs the agents cannot see it.",
  rate_limit:
    "The GitHub rate limit of the sign-in of the machine that runs the agents is used up. The watch reads again later.",
  timeout: "GitHub took too long to answer.",
  failed: "The GitHub CLI failed.",
}

export class GithubError extends Error {
  readonly kind: GithubFailure
  /**
   * `sentence`: a sentence of the runner for a known case. Never the output
   * of `gh`: it can hold a URL with a token, or a path.
   */
  constructor(kind: GithubFailure, sentence?: string) {
    super(sentence ?? SENTENCES[kind])
    this.name = "GithubError"
    this.kind = kind
  }
}

export type MergeMethod = "squash" | "merge" | "rebase"

/** What GitHub says of a pull request, as the runner keeps it. */
export type PullRequestRead = {
  title: string
  url: string
  state: "open" | "merged" | "closed" | "unknown"
  draft: boolean
  merge: "clean" | "blocked" | "conflicts" | "unknown"
  review: "approved" | "changes_requested" | "required" | null
  /** The head commit, when GitHub gave one. */
  head?: string
  /**
   * The newest 100 commits of a merged one. A squash merge puts none of them
   * on the base branch, and a merge that GitHub made can be on no clone.
   */
  commits?: string[]
  /** When it was merged or closed, in ms. */
  endedAt?: number
  checks: PullRequestCheck[]
  /** Includes checks beyond the first page. */
  green?: boolean
  /** GitHub's auto-merge is on for it. */
  autoMerge: boolean
  /** The review threads that are not resolved, of the newest 100. */
  openThreads?: number
}

/** An open pull request whose head is a branch. */
export type FoundPullRequest = { number: number; title: string; url: string }

/** A new pull request, as `gh pr create` takes it. */
export type NewPullRequest = {
  /** The branch with the commits. It is checked with `isBranchName`. */
  head: string
  /** The branch to merge into. It is checked with `isBranchName`. */
  base: string
  title: string
  body: string
  draft: boolean
}

/** The number and the link of a pull request. */
export type PullRequestRef = { number: number; url: string }

/**
 * The answer of a sign-in check: a sign-in, or `timeout` when `gh auth
 * status` gave no answer in its time limit. A slow machine is not signed
 * out, so the caller keeps what it knew and checks again soon.
 */
export type GithubSignInCheck = GithubSignIn | "timeout"

/** The author of a comment, as GitHub gives it. */
export type CommentAuthor = {
  /** The login, or `ghost` for a deleted account. */
  login: string
  kind: "user" | "bot"
  /** The association with the repository is owner, member or collaborator. */
  trusted: boolean
  /** The sign-in of this Mac wrote it. */
  you: boolean
}

/** One comment, with its body as GitHub keeps it: the Markdown source. */
export type RawComment = {
  author: CommentAuthor
  at: string
  body: string
}

/** One review thread of a pull request. */
export type RawReviewThread = {
  id: string
  /** The cursor of its place in the list: the next page starts after it. */
  cursor: string
  path: string
  line: number | null
  startLine: number | null
  side: "new" | "old"
  resolved: boolean
  outdated: boolean
  canResolve: boolean
  /** The diff hunk of the first comment. */
  hunk: string
  /** The first comment, then the last ones, with no comment two times. */
  comments: RawComment[]
  /** The comments between the first and the last ones that GitHub gave. */
  leftOut: number
}

/** A review, with a verdict and a text. */
export type RawReview = RawComment & {
  state: "approved" | "changes_requested" | "commented" | "dismissed"
}

/** One read of the comments of a pull request (pr review tools spec 5.2). */
export type PullRequestComments = {
  head: string | null
  threads: RawReviewThread[]
  /** More review threads follow after the last one. */
  more: boolean
  reviews: RawReview[]
  /** Each review of the pull request, the ones not read too. */
  reviewsTotal: number
  conversation: RawComment[]
  /** Each conversation comment, the ones not read too. */
  conversationTotal: number
}

/** A review thread by its id, as the check of an id reads it. */
export type ThreadOwner = {
  id: string
  repository: RepositoryName
  number: number
  path: string
  line: number | null
  resolved: boolean
  /** GitHub sets it false on a thread that is resolved already. */
  canResolve: boolean
  /** The sign-in can open the thread again. */
  canUnresolve: boolean
}

/** One job of a workflow run. */
export type RunJob = {
  id: number
  name: string
  /** `success`, `failure`, `skipped` and so on, or null while it runs. */
  conclusion: string | null
  labels: string[]
}

/** One check run of the head commit, with its job and its workflow run. */
export type CheckRunRef = {
  name: string
  state: PullRequestCheck["state"]
  /** False for a commit status, which no GitHub Actions job has. */
  actions: boolean
  /** The id of the job of GitHub Actions: the id of the check run. */
  job: number | null
  /** The id of its workflow run. */
  run: number | null
}

/** What to read of a repository for its events (event triggers spec 5.3). */
export type RepositoryParts = {
  /** The head of the default branch. */
  defaultBranch: boolean
  /** The heads of these branches. Each one is checked with `isBranchName`. */
  branches: readonly string[]
  /** The open pull requests that changed last, with their heads. */
  pullRequests: boolean
  /** The open issues that changed last. */
  issues: boolean
  /**
   * The newest change that the read before gave, in ms. When each item of a
   * page changed since then, the next page can hold more of them.
   */
  since: number
}

/** A label event of an issue or a pull request. */
export type LabelRead = {
  name: string
  at: number
  /** The login of who added it, or null for a deleted account. */
  by: string | null
}

/** A head commit, and whether its checks failed. */
export type HeadRead = {
  head: string
  failed: boolean
  committedAt: number
}

/** An open issue, or what an open pull request shares with one. */
export type OpenItem = {
  number: number
  title: string
  url: string
  createdAt: number
  updatedAt: number
  /** The login of the author, or null for a deleted account. */
  author: string | null
  /** The author is an owner, a member or a collaborator. */
  writer: boolean
  labels: LabelRead[]
}

export type OpenPullRequest = OpenItem & {
  draft: boolean
  fork: boolean
  /** Null when GitHub gave no commit. */
  commit: HeadRead | null
}

/** One read of a repository. A part that was not asked for is empty. */
export type RepositoryRead = {
  private: boolean
  /** The login of the sign-in. */
  viewer: string
  /** The name of the default branch, or null in an empty repository. */
  defaultBranch: string | null
  /** The heads of the branches that were asked for and that exist. */
  branches: (HeadRead & { branch: string })[]
  pullRequests: OpenPullRequest[]
  /** More open pull requests follow after the first 50. */
  morePullRequests: boolean
  issues: OpenItem[]
  /** More changed since `since` than `EVENT_PAGES` hold. */
  cut: boolean
  /** The points that the sign-in has left, when GitHub gave them. */
  remaining: number | null
}

export type GithubClient = {
  /**
   * The sign-in of `gh` for github.com. `missing`: no `gh` in the `PATH`.
   * `timeout`: no answer, as with no network. It never throws.
   */
  signIn(signal?: AbortSignal): Promise<GithubSignInCheck>
  /** One read of a pull request. It throws a `GithubError`. */
  read(
    repository: RepositoryName,
    number: number,
    signal?: AbortSignal,
    options?: { threads?: boolean },
  ): Promise<PullRequestRead>
  /**
   * The open pull request whose head is `branch` in the same repository,
   * or null. A branch that is the default branch of the repository gets
   * null. It throws a `GithubError`.
   */
  find(
    repository: RepositoryName,
    branch: string,
    signal?: AbortSignal,
  ): Promise<FoundPullRequest | null>
  /**
   * One read of a repository for its events. It throws a `GithubError`:
   * `not_found` when the sign-in cannot read the repository, and `failed`
   * when the answer lacks a part that was asked for.
   */
  repository(
    repository: RepositoryName,
    parts: RepositoryParts,
    signal?: AbortSignal,
  ): Promise<RepositoryRead>
  /** The default branch of a repository. It throws a `GithubError`. */
  defaultBranch(repository: RepositoryName): Promise<string>
  /**
   * Opens a pull request with `gh pr create`, for a head that is pushed
   * already. It throws a `GithubError`, with a sentence of its own when a
   * pull request of the head is open already or the head has no commit.
   */
  create(
    repository: RepositoryName,
    pr: NewPullRequest,
    signal?: AbortSignal,
  ): Promise<PullRequestRef>
  /** Edits the title or the body. It throws a `GithubError`. */
  edit(
    repository: RepositoryName,
    number: number,
    change: { title?: string; body?: string },
  ): Promise<void>
  /** The first merge method that the repository allows. */
  mergeMethod(
    repository: RepositoryName,
    signal?: AbortSignal,
  ): Promise<MergeMethod>
  /**
   * Merges now, only while the head is `head` (`--match-head-commit`). It
   * throws a `GithubError`.
   */
  merge(
    repository: RepositoryName,
    number: number,
    head: string,
    method: MergeMethod,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Turns off GitHub auto-merge that is on for a pull request. The runner
   * never turns it on (spec 5.9).
   */
  disableAuto(
    repository: RepositoryName,
    number: number,
    signal?: AbortSignal,
  ): Promise<void>
  /** Marks a draft ready for review. It throws a `GithubError`. */
  ready(
    repository: RepositoryName,
    number: number,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * The log of the failed steps of one failed check of a pull request, from
   * `gh run view --log-failed`: its last `LOG_TAIL_BYTES`, with `cut` true
   * when it was longer. It throws a `GithubError`, with a sentence of its
   * own for a check that is not there, did not fail, or has no log.
   */
  failedLog(
    repository: RepositoryName,
    number: number,
    check: string,
  ): Promise<{ text: string; cut: boolean }>
  /**
   * The review threads, the reviews and the conversation of a pull request,
   * in one query. `after` is the cursor of a thread: the threads start after
   * it. It throws a `GithubError`.
   */
  comments(
    repository: RepositoryName,
    number: number,
    options: { after?: string },
    signal?: AbortSignal,
  ): Promise<PullRequestComments>
  /**
   * The pull request of each review thread id, in the order of the ids, or
   * null for an id that is no review thread that the sign-in can see.
   */
  threadsOf(
    ids: readonly string[],
    signal?: AbortSignal,
  ): Promise<(ThreadOwner | null)[]>
  /** Adds a reply to a review thread. Gives the link of the reply. */
  replyThread(
    thread: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<string>
  /** Resolves a review thread, or opens it again. */
  resolveThread(
    thread: string,
    resolved: boolean,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Adds a comment to the conversation. Gives the link of the comment, or
   * null when `gh` posted it and printed no link.
   */
  comment(
    repository: RepositoryName,
    number: number,
    body: string,
    signal?: AbortSignal,
  ): Promise<string | null>
  /** The check runs of the head commit of a pull request. */
  checkRuns(repository: RepositoryName, number: number): Promise<CheckRunRef[]>
  /** The attempt and the status of a workflow run. */
  runOf(
    repository: RepositoryName,
    run: number,
  ): Promise<{ attempt: number; status: string }>
  /**
   * The jobs of the latest attempt of a workflow run, at most 100, each
   * with its conclusion and its runner labels.
   */
  runJobs(repository: RepositoryName, run: number): Promise<RunJob[]>
  /** Runs the failed jobs of a workflow run again, or one job. */
  rerun(
    repository: RepositoryName,
    target: { run: number } | { job: number },
  ): Promise<void>
}

export type GithubClientOptions = {
  /** The data folder of the runner, for the config folder of each call. */
  dataFolder: string
  /** The `gh` program. A test gives a fake one. */
  gh?: string
  /** The time limit of each call, in ms. */
  limitMs?: number
  /** The time limit of a call that writes or reads a log, in ms. */
  longLimitMs?: number
  /** More environment for `gh`, for a test. */
  env?: Record<string, string>
}

type GhRun = LimitedRun

// The read of one pull request (spec 5.9): the state, the draft mark, the
// merge state, the review decision, the auto-merge request and the rollup
// of checks, in one query. `rateLimit { cost }` gives its point cost.
export const READ_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      title url state isDraft mergeStateStatus reviewDecision headRefOid mergedAt closedAt
      autoMergeRequest { enabledAt }
      branch: commits(last: 100) { nodes { commit { oid } } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status conclusion startedAt completedAt }
        ... on StatusContext { context state createdAt }
      } } } } } }
    }
  }
}`

// The read of a pull request with the count of its open review threads,
// for the agent's own reads. It costs 1 point, as READ_QUERY does, but on a
// pull request with 100 threads it took about 0.3s more (measured
// 2026-12-26), so the watch, which reads every 30s, uses READ_QUERY.
export const READ_THREADS_QUERY = READ_QUERY.replace(
  "autoMergeRequest { enabledAt }",
  "autoMergeRequest { enabledAt }\n      reviewThreads(last: 100) { nodes { isResolved } }",
)

// The open pull request of a branch, in the same repository: a pull request
// from a fork with a branch of the same name is not the thread's.
export const FIND_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequests(headRefName: $branch, states: OPEN, first: 10, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number title url isCrossRepository }
    }
  }
}`

/** The open pull requests that one read of a repository gives. */
const EVENT_PULL_REQUESTS = 50

/**
 * The open issues that one read of a repository gives. 50 would cost 2
 * points in a large repository, not 1 (event triggers spec 2.2).
 */
const EVENT_ISSUES = 20

/**
 * The most pages of one read, 1 point each: 200 issues and 500 pull
 * requests. The issues of the busiest repository of spec 2.2 give that many
 * changes in about three days.
 */
const EVENT_PAGES = 10

/** The fields of a head commit in `repositoryQuery`. */
const EVENT_HEAD = "oid committedDate statusCheckRollup { state }"
const EVENT_TARGET = `target { ... on Commit { ${EVENT_HEAD} } }`

// The read of a repository for its events (event triggers spec 5.3). It
// holds only the parts that are asked for. A branch name is the variable of
// its alias, never a part of the query text. So is the cursor of a page.
export function repositoryQuery(parts: RepositoryParts): string {
  const names = [
    ...parts.branches.map((_, at) => `, $b${at}: String!`),
    ...(parts.pullRequests ? [", $pullRequests: String"] : []),
    ...(parts.issues ? [", $issues: String"] : []),
  ].join("")
  const item = `number title url createdAt updatedAt author { login } authorAssociation
        timelineItems(itemTypes: [LABELED_EVENT], last: 20) {
          nodes { ... on LabeledEvent { createdAt actor { login } label { name } } }
        }`
  const newest = "orderBy: { field: UPDATED_AT, direction: DESC }"
  const read = [
    "isPrivate",
    `defaultBranchRef { name ${parts.defaultBranch ? EVENT_TARGET : ""} }`,
    ...parts.branches.map(
      (_, at) => `b${at}: ref(qualifiedName: $b${at}) { ${EVENT_TARGET} }`,
    ),
    ...(parts.pullRequests
      ? [
          `pullRequests(states: OPEN, first: ${EVENT_PULL_REQUESTS}, after: $pullRequests, ${newest}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${item}
        isDraft isCrossRepository
        commits(last: 1) { nodes { commit { ${EVENT_HEAD} } } }
      }
    }`,
        ]
      : []),
    ...(parts.issues
      ? [
          `issues(states: OPEN, first: ${EVENT_ISSUES}, after: $issues, ${newest}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${item}
      }
    }`,
        ]
      : []),
  ]
  return `query RepositoryEvents($owner: String!, $name: String!${names}) {
  rateLimit { cost remaining }
  viewer { login }
  repository(owner: $owner, name: $name) {
    ${read.join("\n    ")}
  }
}`
}

// The default branch of a repository, the base of a new pull request.
export const DEFAULT_BRANCH_QUERY = `query($owner: String!, $name: String!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) { defaultBranchRef { name } }
}`

// The check runs of the head of a pull request, with the job of each one:
// a check run of GitHub Actions is a job, with the same id.
export const CHECKS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status conclusion databaseId checkSuite { workflowRun { databaseId } } }
        ... on StatusContext { context state }
      } } } } } }
    }
  }
}`

/** The review threads of one page of `COMMENTS_QUERY`. */
export const THREAD_PAGE = 50

/** The last comments of a thread that `COMMENTS_QUERY` gives, after the first. */
export const THREAD_LAST = 9

/** The reviews that `COMMENTS_QUERY` reads, the newest ones. */
const REVIEWS_READ = 50

/** The conversation comments that `COMMENTS_QUERY` gives, the newest ones. */
export const CONVERSATION_COMMENTS = 30

// The comments of a pull request (pr review tools spec 5.2): one page of
// review threads with the first comment and the last ones of each, the
// newest reviews and the newest conversation comments. The cursor of the
// agent is the variable `after`, never a part of the query text.
export const COMMENTS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      reviewThreads(first: ${THREAD_PAGE}, after: $after) {
        pageInfo { hasNextPage }
        edges { cursor node {
          id isResolved isOutdated path line startLine diffSide viewerCanResolve
          first: comments(first: 1) { totalCount nodes { ...said diffHunk } }
          last: comments(last: ${THREAD_LAST}) { nodes { ...said } }
        } }
      }
      reviews(last: ${REVIEWS_READ}) { totalCount nodes { ...said state submittedAt } }
      comments(last: ${CONVERSATION_COMMENTS}) { totalCount nodes { ...said } }
    }
  }
}
fragment said on Comment {
  author { login __typename } authorAssociation createdAt body viewerDidAuthor
}`

// The pull request of each review thread id: the check of an id of the
// agent before a write (pr review tools spec, rule 3).
export const THREADS_QUERY = `query($ids: [ID!]!) {
  rateLimit { cost remaining }
  nodes(ids: $ids) {
    __typename
    ... on PullRequestReviewThread {
      id isResolved path line viewerCanResolve viewerCanUnresolve
      pullRequest { number repository { nameWithOwner } }
    }
  }
}`

export const REPLY_MUTATION = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) {
    comment { url }
  }
}`

export const RESOLVE_MUTATION = `mutation($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } }
}`

export const UNRESOLVE_MUTATION = `mutation($thread: ID!) {
  unresolveReviewThread(input: { threadId: $thread }) { thread { isResolved } }
}`

// A global id of GitHub, as `PRRT_kwDO...`: letters, digits, `_`, `-` and `=`.
const NODE_ID = /^[A-Za-z0-9_=-]{1,100}$/

/** Whether a text can be a global id of GitHub. */
export function isNodeId(text: string): boolean {
  return NODE_ID.test(text)
}

/** The time limit of a push, a `gh pr create` or a log read, in ms. */
export const GH_LONG_LIMIT_MS = 120_000

/**
 * The most bytes of a failed log that the runner holds: the end of it. A
 * log of a job can be hundreds of MB.
 */
export const LOG_TAIL_BYTES = 1_048_576

/** The pull request of a link `https://github.com/owner/name/pull/n`. */
export function pullRequestOfUrl(
  url: string,
): { repository: RepositoryName; number: number } | null {
  const match =
    /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/([1-9][0-9]{0,9})(?:[/?#][^\s]*)?$/.exec(
      url.trim(),
    )
  if (match === null) return null
  const repository = parseRepository(match[1] ?? "")
  const number = Number(match[2])
  if (repository === null || !Number.isSafeInteger(number)) return null
  return { repository, number }
}

/** Two repositories are one: GitHub names them in any case. */
export function sameRepository(a: RepositoryName, b: RepositoryName): boolean {
  return formatRepository(a).toLowerCase() === formatRepository(b).toLowerCase()
}

function failureOf(run: GhRun): GithubFailure {
  const text = `${run.err}\n${run.out}`
  if (/rate limit/i.test(text)) return "rate_limit"
  // Before the sign-in: a "not found" answer can name the authentication
  // of the sign-in that cannot see the repository.
  if (/could not resolve to|NOT_FOUND|HTTP 404/i.test(text)) return "not_found"
  if (
    /gh auth login|not logged in|authentication|bad credentials|HTTP 401/i.test(
      text,
    )
  ) {
    return "signed_out"
  }
  return "failed"
}

function time(text: unknown): number | null {
  if (typeof text !== "string") return null
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : at
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"])
const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
])
const RUNNING = new Set([
  "QUEUED",
  "IN_PROGRESS",
  "WAITING",
  "PENDING",
  "REQUESTED",
  "EXPECTED",
])

/** The state of one check of the rollup. A new GitHub value reads `unknown`. */
function checkState(value: unknown): PullRequestCheck["state"] {
  if (typeof value !== "string") return "unknown"
  if (PASSED.has(value)) return "passed"
  if (FAILED.has(value)) return "failed"
  if (RUNNING.has(value)) return "running"
  return "unknown"
}

type Node = Record<string, unknown>

function asNode(value: unknown): Node | null {
  return typeof value === "object" && value !== null ? (value as Node) : null
}

function nodesOf(value: unknown): Node[] {
  const nodes = asNode(value)?.nodes
  return Array.isArray(nodes)
    ? nodes.flatMap((node) => {
        const one = asNode(node)
        return one === null ? [] : [one]
      })
    : []
}

function checkOf(node: Node): PullRequestCheck | null {
  if (node.__typename === "CheckRun" && typeof node.name === "string") {
    const done = node.status === "COMPLETED"
    return {
      name: node.name,
      state: done ? checkState(node.conclusion) : checkState(node.status),
      startedAt: time(node.startedAt),
      endedAt: done ? time(node.completedAt) : null,
    }
  }
  if (node.__typename === "StatusContext" && typeof node.context === "string") {
    const state = checkState(node.state)
    return {
      name: node.context,
      state,
      startedAt: time(node.createdAt),
      endedAt: null,
    }
  }
  return null
}

const MERGE: Record<string, PullRequestRead["merge"]> = {
  CLEAN: "clean",
  HAS_HOOKS: "clean",
  UNSTABLE: "clean",
  BLOCKED: "blocked",
  BEHIND: "blocked",
  DRAFT: "blocked",
  DIRTY: "conflicts",
}

const REVIEW: Record<string, NonNullable<PullRequestRead["review"]>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "required",
}

const STATE: Record<string, PullRequestRead["state"]> = {
  OPEN: "open",
  MERGED: "merged",
  CLOSED: "closed",
}

/** The read of the answer of `READ_QUERY`, or null when it holds none. */
export function readOf(answer: unknown): PullRequestRead | null {
  const pr = asNode(
    asNode(asNode(asNode(answer)?.data)?.repository)?.pullRequest,
  )
  if (pr === null) return null
  const commit = asNode(nodesOf(pr.commits)[0]?.commit)
  const contexts = asNode(commit?.statusCheckRollup)?.contexts
  const review = typeof pr.reviewDecision === "string" ? pr.reviewDecision : ""
  const endedAt = time(pr.mergedAt) ?? time(pr.closedAt)
  return {
    title: typeof pr.title === "string" ? pr.title : "",
    url: typeof pr.url === "string" ? pr.url : "",
    state: STATE[String(pr.state)] ?? "unknown",
    draft: pr.isDraft === true,
    merge: MERGE[String(pr.mergeStateStatus)] ?? "unknown",
    review: REVIEW[review] ?? null,
    ...(typeof pr.headRefOid === "string" ? { head: pr.headRefOid } : {}),
    ...(pr.state === "MERGED"
      ? {
          commits: nodesOf(pr.branch).flatMap((node) => {
            const oid = asNode(node.commit)?.oid
            return typeof oid === "string" ? oid : []
          }),
        }
      : {}),
    ...(endedAt === null ? {} : { endedAt }),
    green: asNode(commit?.statusCheckRollup)?.state === "SUCCESS",
    checks: nodesOf(contexts).flatMap((node) => checkOf(node) ?? []),
    autoMerge: asNode(pr.autoMergeRequest) !== null,
    ...(asNode(pr.reviewThreads) === null
      ? {}
      : {
          openThreads: nodesOf(pr.reviewThreads).filter(
            (node) => node.isResolved === false,
          ).length,
        }),
  }
}

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"])

function authorOf(node: Node): CommentAuthor {
  const author = asNode(node.author)
  return {
    login:
      typeof author?.login === "string" && author.login !== ""
        ? author.login
        : "ghost",
    kind: author?.__typename === "Bot" ? "bot" : "user",
    trusted:
      typeof node.authorAssociation === "string" &&
      TRUSTED.has(node.authorAssociation),
    you: node.viewerDidAuthor === true,
  }
}

function commentOf(node: Node): RawComment {
  return {
    author: authorOf(node),
    at:
      typeof node.submittedAt === "string"
        ? node.submittedAt
        : typeof node.createdAt === "string"
          ? node.createdAt
          : "",
    body: typeof node.body === "string" ? node.body : "",
  }
}

const REVIEW_STATE: Record<string, RawReview["state"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
}

/** A whole number of an answer, as a line or an id, or null. */
const lineOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null

function threadOf(edge: Node): RawReviewThread | null {
  const node = asNode(edge.node)
  if (
    node === null ||
    typeof node.id !== "string" ||
    typeof edge.cursor !== "string"
  ) {
    return null
  }
  const first = asNode(node.first)
  const total = typeof first?.totalCount === "number" ? first.totalCount : 0
  const head = nodesOf(first)[0]
  const last = nodesOf(node.last)
  // With up to `THREAD_LAST` comments, the last ones hold the first one.
  const said =
    head === undefined || total <= THREAD_LAST ? last : [head, ...last]
  return {
    id: node.id,
    cursor: edge.cursor,
    path: typeof node.path === "string" ? node.path : "",
    line: lineOf(node.line),
    startLine: lineOf(node.startLine),
    side: node.diffSide === "LEFT" ? "old" : "new",
    resolved: node.isResolved === true,
    outdated: node.isOutdated === true,
    canResolve: node.viewerCanResolve === true,
    hunk: typeof head?.diffHunk === "string" ? head.diffHunk : "",
    comments: said.map(commentOf),
    leftOut: Math.max(0, total - said.length),
  }
}

/** The comments of the answer of `COMMENTS_QUERY`, or null with none. */
export function commentsOf(answer: unknown): PullRequestComments | null {
  const pr = asNode(
    asNode(asNode(asNode(answer)?.data)?.repository)?.pullRequest,
  )
  if (pr === null) return null
  const threads = asNode(pr.reviewThreads)
  const edges = Array.isArray(threads?.edges) ? threads.edges : []
  return {
    head: typeof pr.headRefOid === "string" ? pr.headRefOid : null,
    threads: edges.flatMap((edge) => {
      const one = asNode(edge)
      return one === null ? [] : (threadOf(one) ?? [])
    }),
    more: asNode(threads?.pageInfo)?.hasNextPage === true,
    // A pending review is a draft of the sign-in that nobody else sees.
    reviews: nodesOf(pr.reviews)
      .filter((node) => node.state !== "PENDING")
      .map((node) => ({
        ...commentOf(node),
        state: REVIEW_STATE[String(node.state)] ?? "commented",
      })),
    conversation: nodesOf(pr.comments).map(commentOf),
    ...totals(pr),
  }
}

/** The counts of the reviews and the conversation, at least those read. */
function totals(pr: Node) {
  const count = (value: unknown) => {
    const total = asNode(value)?.totalCount
    return Math.max(
      typeof total === "number" ? total : 0,
      nodesOf(value).length,
    )
  }
  const pending = nodesOf(pr.reviews).filter(
    (node) => node.state === "PENDING",
  ).length
  return {
    reviewsTotal: count(pr.reviews) - pending,
    conversationTotal: count(pr.comments),
  }
}

/** The owner of each review thread of the answer of `THREADS_QUERY`. */
export function threadOwnersOf(
  answer: unknown,
  ids: readonly string[],
): (ThreadOwner | null)[] {
  const nodes = asNode(asNode(answer)?.data)?.nodes
  const list = Array.isArray(nodes) ? nodes : []
  return ids.map((id, at) => {
    const node = asNode(list[at])
    if (node?.__typename !== "PullRequestReviewThread" || node.id !== id) {
      return null
    }
    const pr = asNode(node.pullRequest)
    const repository = parseRepository(
      String(asNode(pr?.repository)?.nameWithOwner ?? ""),
    )
    const number = pr?.number
    if (repository === null || typeof number !== "number") return null
    return {
      id,
      repository,
      number,
      path: typeof node.path === "string" ? node.path : "",
      line: lineOf(node.line),
      resolved: node.isResolved === true,
      canResolve: node.viewerCanResolve === true,
      canUnresolve: node.viewerCanUnresolve === true,
    }
  })
}

/** The pull request of the answer of `FIND_QUERY`, or null. */
export function foundOf(
  answer: unknown,
  branch: string,
): FoundPullRequest | null {
  const repository = asNode(asNode(asNode(answer)?.data)?.repository)
  if (repository === null) return null
  // The default branch is the base of the pull requests, not a head of one.
  if (asNode(repository.defaultBranchRef)?.name === branch) return null
  for (const node of nodesOf(repository.pullRequests)) {
    if (node.isCrossRepository !== false) continue
    if (
      typeof node.number === "number" &&
      Number.isInteger(node.number) &&
      node.number > 0 &&
      typeof node.title === "string" &&
      typeof node.url === "string"
    ) {
      return { number: node.number, title: node.title, url: node.url }
    }
  }
  return null
}

function loginOf(value: unknown): string | null {
  const login = asNode(value)?.login
  return typeof login === "string" && login !== "" ? login : null
}

/** The head of a commit node of `repositoryQuery`, or null with none. */
function headOf(value: unknown): HeadRead | null {
  const commit = asNode(value)
  const committedAt = time(commit?.committedDate)
  if (typeof commit?.oid !== "string" || committedAt === null) return null
  // A commit has no rollup in the first seconds after a push.
  const state = asNode(commit.statusCheckRollup)?.state
  const failed = state === "FAILURE" || state === "ERROR"
  return { head: commit.oid, failed, committedAt }
}

function openItemOf(node: Node): OpenItem | null {
  const number = lineOf(node.number)
  const createdAt = time(node.createdAt)
  const updatedAt = time(node.updatedAt)
  if (
    number === null ||
    createdAt === null ||
    updatedAt === null ||
    typeof node.url !== "string"
  ) {
    return null
  }
  return {
    number,
    title: typeof node.title === "string" ? node.title : "",
    url: node.url,
    createdAt,
    updatedAt,
    author: loginOf(node.author),
    writer: TRUSTED.has(String(node.authorAssociation)),
    labels: nodesOf(node.timelineItems).flatMap((event): LabelRead[] => {
      const name = asNode(event.label)?.name
      const at = time(event.createdAt)
      return typeof name === "string" && at !== null
        ? [{ name, at, by: loginOf(event.actor) }]
        : []
    }),
  }
}

/**
 * The read of an answer of `repositoryQuery`. Null when the answer lacks a
 * part that was asked for: with a part gone, the first read of a repository
 * would miss what is there, and the next one would take it as new.
 */
export function repositoryReadOf(
  answer: unknown,
  parts: RepositoryParts,
): RepositoryRead | null {
  const data = asNode(asNode(answer)?.data)
  const repository = asNode(data?.repository)
  const viewer = loginOf(data?.viewer)
  if (
    repository === null ||
    viewer === null ||
    typeof repository.isPrivate !== "boolean" ||
    repository.defaultBranchRef === undefined ||
    (parts.pullRequests &&
      !Array.isArray(asNode(repository.pullRequests)?.nodes)) ||
    (parts.issues && !Array.isArray(asNode(repository.issues)?.nodes))
  ) {
    return null
  }
  const main = asNode(repository.defaultBranchRef)
  const defaultBranch = typeof main?.name === "string" ? main.name : null
  const heads = new Map<string, HeadRead>()
  const mainHead = headOf(main?.target)
  if (defaultBranch !== null && mainHead !== null) {
    heads.set(defaultBranch, mainHead)
  }
  for (const [at, branch] of parts.branches.entries()) {
    const head = headOf(asNode(repository[`b${at}`])?.target)
    if (head !== null) heads.set(branch, head)
  }
  return {
    private: repository.isPrivate,
    viewer,
    defaultBranch,
    branches: [...heads].map(([branch, head]) => ({ branch, ...head })),
    pullRequests: nodesOf(repository.pullRequests).flatMap((node) => {
      const item = openItemOf(node)
      if (item === null) return []
      return [
        {
          ...item,
          draft: node.isDraft === true,
          // Not known reads as a fork: a fork starts fewer runs.
          fork: node.isCrossRepository !== false,
          commit: headOf(nodesOf(node.commits)[0]?.commit),
        },
      ]
    }),
    morePullRequests:
      asNode(asNode(repository.pullRequests)?.pageInfo)?.hasNextPage === true,
    issues: nodesOf(repository.issues).flatMap(
      (node) => openItemOf(node) ?? [],
    ),
    cut: false,
    remaining: lineOf(asNode(data?.rateLimit)?.remaining),
  }
}

/**
 * The cursor of the next page of a list, when that page can hold more of what
 * changed since `since`: each item of this page did. A time of GitHub is in
 * whole seconds, so an item at `since` can be a new one.
 */
function nextPageOf(
  answer: unknown,
  list: "pullRequests" | "issues",
  items: readonly OpenItem[],
  since: number,
): string | null {
  const repository = asNode(asNode(asNode(answer)?.data)?.repository)
  const page = asNode(asNode(repository?.[list])?.pageInfo)
  const goesOn =
    page?.hasNextPage === true &&
    items.every(({ updatedAt }) => updatedAt >= since) &&
    items.some(({ updatedAt }) => updatedAt > since)
  return goesOn && typeof page.endCursor === "string" ? page.endCursor : null
}

function errorsOf(answer: unknown): unknown[] {
  const errors = asNode(answer)?.errors
  return Array.isArray(errors) ? errors : []
}

/** The sign-in cannot read the repository, or a part of it. */
function noAccess(answer: unknown): boolean {
  return errorsOf(answer).some((error) =>
    // FORBIDDEN: an organization that asks for its own approval of `gh`.
    ["NOT_FOUND", "FORBIDDEN"].includes(String(asNode(error)?.type)),
  )
}

/** `--repo` with the host, so `GH_HOST` of the shell does not move it. */
const repoFlag = (repository: RepositoryName) =>
  `--repo=${HOST}/${formatRepository(repository)}`

function checkNumber(number: number) {
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new GithubError("not_found")
  }
}

/** The cursor of the page to read, for each list that goes on. */
type PageCursors = { pullRequests?: string; issues?: string }

/** More for one run of `gh`. */
type RunMore = {
  /** Text for stdin. */
  input?: string
  /** The long time limit. */
  long?: boolean
  /** Keep only the end of the output. */
  tailBytes?: number
  /** Stops the run. */
  signal?: AbortSignal
}

export function makeGithubClient(options: GithubClientOptions): GithubClient {
  const gh = () => options.gh ?? ownerTool("gh")
  const limitMs = options.limitMs ?? GH_LIMIT_MS
  const longLimitMs = options.longLimitMs ?? GH_LONG_LIMIT_MS

  /**
   * Runs `gh` with a list of arguments and a time limit. It throws a
   * `GithubError`: `missing` when `gh` cannot start, `timeout` past the
   * limit. Each other end is for the caller. `input` goes to stdin.
   */
  async function run(
    args: readonly string[],
    output: "pipe" | "ignore" = "pipe",
    more: RunMore = {},
  ): Promise<GhRun> {
    try {
      const program = gh()
      const env = { ...process.env, ...options.env }
      return await inScratch(options.dataFolder, (dir) =>
        runLimited([program, ...args], {
          limitMs: more.long === true ? longLimitMs : limitMs,
          output,
          ...(more.input === undefined ? {} : { input: more.input }),
          ...(more.tailBytes === undefined
            ? {}
            : { tailBytes: more.tailBytes }),
          ...(more.signal === undefined ? {} : { signal: more.signal }),
          env: {
            ...env,
            ...ghLogin(dir, env),
            // A program that gh runs, such as git, comes from a trusted folder.
            PATH: trustedPath(),
            // No prompt, no colour, no update check.
            GH_PROMPT_DISABLED: "1",
            GH_NO_UPDATE_NOTIFIER: "1",
            NO_COLOR: "1",
            CLICOLOR: "0",
          },
        }),
      )
    } catch (error) {
      // At the limit, the group of `gh` is dead, with each child of it.
      if (error instanceof TimeLimitReached) throw new GithubError("timeout")
      if (error instanceof RunAborted) {
        throw new GithubError("failed", "The calling turn ended.")
      }
      // The data folder took no config folder for the call.
      if (error instanceof GitError) {
        throw new GithubError("failed", error.message)
      }
      throw new GithubError("missing")
    }
  }

  /** One `gh api graphql` call with its variables, after `--` the endpoint. */
  async function graphql(
    query: string,
    fields: Record<string, string>,
    numbers: Record<string, number> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    const args = ["api", "--hostname", HOST, "-f", `query=${query}`]
    for (const [key, value] of Object.entries(fields)) {
      // `-f` takes the value as raw text: no `@file` read, no type guess.
      args.push("-f", `${key}=${value}`)
    }
    for (const [key, value] of Object.entries(numbers)) {
      if (!Number.isSafeInteger(value)) throw new GithubError("not_found")
      args.push("-F", `${key}=${value}`)
    }
    args.push("--", "graphql")
    const done = await run(args, "pipe", signal === undefined ? {} : { signal })
    if (done.code !== 0) throw new GithubError(failureOf(done))
    try {
      return JSON.parse(done.out) as unknown
    } catch {
      throw new GithubError("failed")
    }
  }

  /**
   * One `gh api graphql` call whose query and variables go through stdin as
   * JSON, so a text of the agent is never an argument. `partial`: an answer
   * with `errors` still gives its `data`, as for an id that names nothing.
   */
  async function graphqlInput(
    query: string,
    variables: Record<string, unknown>,
    more: { signal?: AbortSignal; partial?: boolean } = {},
  ): Promise<unknown> {
    const done = await run(
      ["api", "--hostname", HOST, "--input", "-", "--", "graphql"],
      "pipe",
      {
        input: JSON.stringify({ query, variables }),
        ...(more.signal === undefined ? {} : { signal: more.signal }),
      },
    )
    let answer: unknown = null
    try {
      answer = JSON.parse(done.out) as unknown
    } catch {
      answer = null
    }
    if (done.code === 0 && answer !== null) return answer
    if (more.partial === true && asNode(asNode(answer)?.data) !== null) {
      return answer
    }
    throw new GithubError(failureOf(done))
  }

  /** One page of a read of a repository, and the cursors of the next one. */
  async function repositoryPage(
    repository: RepositoryName,
    parts: RepositoryParts,
    after: PageCursors,
    signal: AbortSignal | undefined,
  ): Promise<{ read: RepositoryRead; next: PageCursors }> {
    const answer = await graphqlInput(
      repositoryQuery(parts),
      {
        owner: repository.owner,
        name: repository.name,
        ...after,
        ...Object.fromEntries(
          parts.branches.map((name, at) => [`b${at}`, `refs/heads/${name}`]),
        ),
      },
      { partial: true, ...(signal === undefined ? {} : { signal }) },
    )
    // GitHub can give a part and an error. A first read with a part gone
    // misses what is there, so a later one would take it as new.
    if (
      asNode(asNode(asNode(answer)?.data)?.repository) === null ||
      errorsOf(answer).length > 0
    ) {
      throw noAccess(answer)
        ? new GithubError(
            "not_found",
            `The GitHub sign-in of the machine that runs the agents cannot read ${formatRepository(repository)}.`,
          )
        : new GithubError("failed")
    }
    const read = repositoryReadOf(answer, parts)
    if (read === null) throw new GithubError("failed")
    const { pullRequests, issues } = read
    const pulls = nextPageOf(answer, "pullRequests", pullRequests, parts.since)
    const more = nextPageOf(answer, "issues", issues, parts.since)
    return {
      read,
      next: {
        ...(pulls === null ? {} : { pullRequests: pulls }),
        ...(more === null ? {} : { issues: more }),
      },
    }
  }

  /** The check runs of the head of a pull request, as `CHECKS_QUERY` gives. */
  async function checkNodes(
    repository: RepositoryName,
    number: number,
  ): Promise<Node[]> {
    checkNumber(number)
    const answer = await graphql(
      CHECKS_QUERY,
      { owner: repository.owner, name: repository.name },
      { number },
    )
    const pr = asNode(
      asNode(asNode(asNode(answer)?.data)?.repository)?.pullRequest,
    )
    if (pr === null) throw new GithubError("not_found")
    const commit = asNode(nodesOf(pr.commits)[0]?.commit)
    return nodesOf(asNode(commit?.statusCheckRollup)?.contexts)
  }

  /** Runs a `gh` command that writes, and throws on a failure. */
  async function write(
    args: readonly string[],
    more: RunMore = {},
  ): Promise<GhRun> {
    const done = await run(args, "pipe", more)
    if (done.code !== 0) throw new GithubError(failureOf(done))
    return done
  }

  return {
    async signIn(signal) {
      // `--hostname`: with no host, a bad sign-in of any host fails the
      // command (`gh auth status --help`). `--active`: only the account
      // that `gh` uses. Its output holds a masked token, so it goes nowhere.
      try {
        const done = await run(
          ["auth", "status", "--hostname", HOST, "--active"],
          "ignore",
          signal === undefined ? {} : { signal },
        )
        if (done.code === 0) return "signed_in"
        // With no network, the command says that the token is not valid. So
        // only a refusal of a call proves it. This one costs no point.
        const probe = await run(
          ["api", "--hostname", HOST, "--silent", "--", "rate_limit"],
          "pipe",
          signal === undefined ? {} : { signal },
        )
        if (probe.code === 0) return "signed_in"
        return failureOf(probe) === "signed_out" ? "signed_out" : "timeout"
      } catch (error) {
        if (error instanceof GithubError && error.kind === "missing") {
          return "missing"
        }
        return "timeout"
      }
    },

    async read(repository, number, signal, options = {}) {
      if (!Number.isSafeInteger(number) || number < 1) {
        throw new GithubError("not_found")
      }
      const answer = await graphql(
        options.threads === true ? READ_THREADS_QUERY : READ_QUERY,
        { owner: repository.owner, name: repository.name },
        { number },
        signal,
      )
      const read = readOf(answer)
      if (read === null) throw new GithubError("not_found")
      return read
    },

    async find(repository, branch, signal) {
      if (!isBranchName(branch)) return null
      const answer = await graphql(
        FIND_QUERY,
        { owner: repository.owner, name: repository.name, branch },
        {},
        signal,
      )
      return foundOf(answer, branch)
    },

    async repository(repository, parts, signal) {
      if (!parts.branches.every(isBranchName)) {
        throw new GithubError("failed", "The name of the branch is not valid.")
      }
      let page = await repositoryPage(repository, parts, {}, signal)
      const { read } = page
      for (let pages = 1; Object.keys(page.next).length > 0; pages += 1) {
        if (pages === EVENT_PAGES) return { ...read, cut: true }
        const { next } = page
        page = await repositoryPage(
          repository,
          {
            defaultBranch: false,
            branches: [],
            pullRequests: next.pullRequests !== undefined,
            issues: next.issues !== undefined,
            since: parts.since,
          },
          next,
          signal,
        )
        read.pullRequests.push(...page.read.pullRequests)
        read.issues.push(...page.read.issues)
        read.remaining = page.read.remaining
      }
      return read
    },

    async defaultBranch(repository) {
      const answer = await graphql(DEFAULT_BRANCH_QUERY, {
        owner: repository.owner,
        name: repository.name,
      })
      const name = asNode(
        asNode(asNode(asNode(answer)?.data)?.repository)?.defaultBranchRef,
      )?.name
      if (typeof name !== "string" || name === "") {
        throw new GithubError(
          "not_found",
          "GitHub has no such repository, or the sign-in of the machine that runs the agents cannot see it.",
        )
      }
      return name
    },

    async create(repository, pr, signal) {
      if (!isBranchName(pr.head) || !isBranchName(pr.base)) {
        throw new GithubError("failed", "The branch name is not one git takes.")
      }
      // Each value of the agent sits after `=` of its flag, and the body
      // goes through stdin, so no text of the agent can read as a flag.
      const done = await run(
        [
          "pr",
          "create",
          repoFlag(repository),
          `--head=${pr.head}`,
          `--base=${pr.base}`,
          `--title=${pr.title}`,
          "--body-file=-",
          ...(pr.draft ? ["--draft"] : []),
        ],
        "pipe",
        {
          input: pr.body,
          long: true,
          ...(signal === undefined ? {} : { signal }),
        },
      )
      if (done.code !== 0) {
        const said = `${done.err}\n${done.out}`
        const open = /already exists:?\s*(https:\/\/github\.com\/\S+)/i.exec(
          said,
        )
        const found = open === null ? null : pullRequestOfUrl(open[1] ?? "")
        if (found !== null) {
          throw new GithubError(
            "failed",
            `A pull request of this branch is open already: #${found.number}. Link it with link, or change it with update.`,
          )
        }
        if (/no commits between/i.test(said)) {
          throw new GithubError(
            "failed",
            "GitHub sees no commit of this branch ahead of the base. Commit your work, then try again.",
          )
        }
        throw new GithubError(failureOf(done))
      }
      // `gh pr create` prints the link of the new pull request. After a
      // rename of the repository, the link names the new name, and GitHub
      // sends the old name there. The pull request is in the repository of
      // `--repo` either way, so only its number counts: the caller reads it
      // in the repository of the place.
      for (const line of done.out.split("\n").toReversed()) {
        const made = pullRequestOfUrl(line)
        if (made !== null) return { number: made.number, url: line.trim() }
      }
      throw new GithubError(
        "failed",
        "GitHub opened no pull request that the runner can see.",
      )
    },

    async edit(repository, number, change) {
      checkNumber(number)
      const args = ["pr", "edit", String(number), repoFlag(repository)]
      if (change.title !== undefined) args.push(`--title=${change.title}`)
      if (change.body !== undefined) args.push("--body-file=-")
      await write(args, {
        ...(change.body === undefined ? {} : { input: change.body }),
        long: true,
      })
    },

    async mergeMethod(repository, signal) {
      const result = await graphql(
        `
          query ($owner: String!, $name: String!) {
            repository(owner: $owner, name: $name) {
              squashMergeAllowed
              mergeCommitAllowed
              rebaseMergeAllowed
            }
          }
        `,
        { owner: repository.owner, name: repository.name },
        {},
        signal,
      )
      const settings = asNode(asNode(asNode(result)?.data)?.repository)
      if (settings?.squashMergeAllowed === true) return "squash"
      if (settings?.mergeCommitAllowed === true) return "merge"
      if (settings?.rebaseMergeAllowed === true) return "rebase"
      throw new GithubError("failed", "GitHub gave no allowed merge method.")
    },

    async merge(repository, number, head, method, signal) {
      checkNumber(number)
      await write(
        [
          "pr",
          "merge",
          String(number),
          repoFlag(repository),
          `--${method}`,
          `--match-head-commit=${head}`,
        ],
        signal === undefined ? {} : { signal },
      )
    },

    async disableAuto(repository, number, signal) {
      checkNumber(number)
      await write(
        ["pr", "merge", String(number), repoFlag(repository), "--disable-auto"],
        signal === undefined ? {} : { signal },
      )
    },

    async ready(repository, number, signal) {
      checkNumber(number)
      await write(
        ["pr", "ready", String(number), repoFlag(repository)],
        signal === undefined ? {} : { signal },
      )
    },

    async failedLog(repository, number, check) {
      const nodes = await checkNodes(repository, number)
      const named = nodes.filter(
        (node) => node.name === check || node.context === check,
      )
      if (named.length === 0) {
        const names = [
          ...new Set(
            nodes.flatMap((node) => {
              const name = node.name ?? node.context
              return typeof name === "string" ? [name] : []
            }),
          ),
        ]
        throw new GithubError(
          "not_found",
          names.length === 0
            ? "The pull request has no checks."
            : `The pull request has no check of that name. Its checks: ${names.slice(0, 20).join(", ")}.`,
        )
      }
      const failed = named.find(
        (node) =>
          node.__typename === "CheckRun" &&
          node.status === "COMPLETED" &&
          checkState(node.conclusion) === "failed",
      )
      if (failed === undefined) {
        throw new GithubError(
          "failed",
          named.some((node) => node.__typename === "CheckRun")
            ? "That check did not fail. Read the checks with read."
            : "That check is a commit status, not a GitHub Actions check, so it has no log here.",
        )
      }
      const job = failed.databaseId
      const workflowRun = asNode(asNode(failed.checkSuite)?.workflowRun)
      if (
        typeof job !== "number" ||
        !Number.isSafeInteger(job) ||
        workflowRun === null
      ) {
        throw new GithubError(
          "failed",
          "That check is not a job of GitHub Actions, so it has no log here.",
        )
      }
      const done = await run(
        ["run", "view", repoFlag(repository), `--job=${job}`, "--log-failed"],
        "pipe",
        { long: true, tailBytes: LOG_TAIL_BYTES },
      )
      if (done.code !== 0) {
        if (/in progress/i.test(`${done.err}\n${done.out}`)) {
          throw new GithubError(
            "failed",
            "The run of that check still runs. GitHub gives the log of a failed step only after the whole run ends. Call check_log again later.",
          )
        }
        throw new GithubError(failureOf(done))
      }
      return { text: done.out, cut: done.cut }
    },

    async comments(repository, number, options, signal) {
      checkNumber(number)
      // The cursor is text of the agent: it goes through stdin, as a
      // variable, never on the command line of `gh`.
      const answer = await graphqlInput(
        COMMENTS_QUERY,
        {
          owner: repository.owner,
          name: repository.name,
          number,
          after: options.after ?? null,
        },
        signal === undefined ? {} : { signal },
      )
      const comments = commentsOf(answer)
      if (comments === null) throw new GithubError("not_found")
      return comments
    },

    async threadsOf(ids, signal) {
      // An id that is no global id of GitHub names nothing: only the others
      // go to GitHub.
      const valid = ids.filter(isNodeId)
      if (valid.length === 0) return ids.map(() => null)
      const answer = await graphqlInput(
        THREADS_QUERY,
        { ids: valid },
        { partial: true, ...(signal === undefined ? {} : { signal }) },
      )
      const owners = threadOwnersOf(answer, valid)
      const byId = new Map(valid.map((id, at) => [id, owners[at] ?? null]))
      return ids.map((id) => byId.get(id) ?? null)
    },

    async replyThread(thread, body, signal) {
      if (!isNodeId(thread)) throw new GithubError("not_found")
      const answer = await graphqlInput(
        REPLY_MUTATION,
        { thread, body },
        signal === undefined ? {} : { signal },
      )
      const url = asNode(
        asNode(asNode(asNode(answer)?.data)?.addPullRequestReviewThreadReply)
          ?.comment,
      )?.url
      if (typeof url !== "string") {
        throw new GithubError("failed", "GitHub gave no reply.")
      }
      return url
    },

    async resolveThread(thread, resolved, signal) {
      if (!isNodeId(thread)) throw new GithubError("not_found")
      await graphqlInput(
        resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION,
        { thread },
        signal === undefined ? {} : { signal },
      )
    },

    async comment(repository, number, body, signal) {
      checkNumber(number)
      const done = await write(
        [
          "pr",
          "comment",
          String(number),
          repoFlag(repository),
          "--body-file=-",
        ],
        {
          input: body,
          long: true,
          ...(signal === undefined ? {} : { signal }),
        },
      )
      // `gh pr comment` prints the link of the new comment.
      const url = done.out
        .split("\n")
        .map((line) => line.trim())
        .findLast((line) => line.startsWith("https://github.com/"))
      return url ?? null
    },

    async checkRuns(repository, number) {
      const nodes = await checkNodes(repository, number)
      return nodes.flatMap((node): CheckRunRef[] => {
        if (node.__typename === "CheckRun" && typeof node.name === "string") {
          const done = node.status === "COMPLETED"
          const job = node.databaseId
          const run = asNode(asNode(node.checkSuite)?.workflowRun)?.databaseId
          return [
            {
              name: node.name,
              state: done
                ? checkState(node.conclusion)
                : checkState(node.status),
              actions: lineOf(run) !== null,
              job: lineOf(job),
              run: lineOf(run),
            },
          ]
        }
        if (
          node.__typename === "StatusContext" &&
          typeof node.context === "string"
        ) {
          return [
            {
              name: node.context,
              state: checkState(node.state),
              actions: false,
              job: null,
              run: null,
            },
          ]
        }
        return []
      })
    },

    async runOf(repository, runId) {
      checkNumber(runId)
      const done = await run(
        [
          "run",
          "view",
          String(runId),
          repoFlag(repository),
          "--json=attempt,status",
        ],
        "pipe",
      )
      if (done.code !== 0) throw new GithubError(failureOf(done))
      let answer: Node | null = null
      try {
        answer = asNode(JSON.parse(done.out) as unknown)
      } catch {
        answer = null
      }
      const attempt = answer?.attempt
      const status = answer?.status
      if (typeof attempt !== "number" || typeof status !== "string") {
        throw new GithubError("failed", "GitHub gave no state of that run.")
      }
      return { attempt, status }
    },

    async runJobs(repository, runId) {
      checkNumber(runId)
      const done = await run(
        [
          "api",
          "--hostname",
          HOST,
          "--",
          `repos/${formatRepository(repository)}/actions/runs/${runId}/jobs?per_page=100`,
        ],
        "pipe",
      )
      if (done.code !== 0) throw new GithubError(failureOf(done))
      let jobs: unknown = null
      try {
        jobs = asNode(JSON.parse(done.out) as unknown)?.jobs
      } catch {
        jobs = null
      }
      return (Array.isArray(jobs) ? jobs : []).flatMap((value): RunJob[] => {
        const job = asNode(value)
        const id = lineOf(job?.id)
        if (job === null || id === null) return []
        const labels = Array.isArray(job.labels) ? job.labels : []
        return [
          {
            id,
            name: typeof job.name === "string" ? job.name : "",
            conclusion:
              typeof job.conclusion === "string" ? job.conclusion : null,
            labels: labels.filter(
              (label): label is string => typeof label === "string",
            ),
          },
        ]
      })
    },

    async rerun(repository, target) {
      const args =
        "job" in target
          ? ["run", "rerun", repoFlag(repository), `--job=${target.job}`]
          : [
              "run",
              "rerun",
              String(target.run),
              repoFlag(repository),
              "--failed",
            ]
      checkNumber("job" in target ? target.job : target.run)
      await write(args)
    },
  }
}
