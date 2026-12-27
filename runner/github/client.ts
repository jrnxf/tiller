// The GitHub client of the runner (tools for threads spec 5.1 and 5.9). It
// runs the `gh` of a trusted folder of the owner's shell `PATH`, with only
// those folders on its `PATH` (`ownerTool`, `trustedPath`). `gh` holds the
// owner's sign-in: the runner never reads a GitHub token (rule 7).
//
// Each call:
// - gives `gh` its arguments as a list, with no shell;
// - checks each value from an agent, a link or a folder against a strict
//   pattern first, and passes it as the value of a flag (`-f name=value`),
//   so it can never become a flag;
// - has a time limit, after which the process group of `gh` is killed;
// - keeps the output of `gh auth status` out of each log: it holds a masked
//   token line, so the check reads only the exit code.

import { ownerTool, refusedReason, trustedPath } from "../system/tools"
import {
  RunAborted,
  runLimited,
  TimeLimitReached,
  type LimitedRun,
} from "./limited"

import type {
  GithubSignIn,
  PullRequestCheck,
} from "@jrnxf/tiller/chat/protocol"

/** The time limit of one `gh` call, in ms. */
export const GH_LIMIT_MS = 20_000

/** The host of each call. `GH_HOST` of the owner's shell does not move it. */
const HOST = "github.com"

/** A repository on GitHub, as `owner/name`, checked by `parseRepository`. */
export type Repository = { owner: string; name: string }

// Owner: a GitHub login, at most 39 letters, digits and inner hyphens.
// Name: letters, digits, `.`, `_` and `-`, with no `-` first, and not `.`
// or `..`. Neither part can start with `-`, so neither can read as a flag.
const REPOSITORY =
  /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._][A-Za-z0-9._-]{0,99})$/

/** The repository of a text `owner/name`, or null when the text is not one. */
export function parseRepository(text: string): Repository | null {
  const match = REPOSITORY.exec(text)
  if (match === null) return null
  const [, owner = "", name = ""] = match
  if (name === "." || name === "..") return null
  return { owner, name }
}

/**
 * The key of a repository in the runner settings: the trimmed `owner/name`
 * in lowercase, or null when the text is not one. GitHub names do not
 * depend on case, and a thread place keeps the case of its remote while the
 * host list is lowercase, so both must find the same override.
 */
export function repositoryKey(text: string): string | null {
  const repository = parseRepository(text.trim())
  return repository === null ? null : formatRepository(repository).toLowerCase()
}

export function formatRepository(repository: Repository): string {
  return `${repository.owner}/${repository.name}`
}

// A branch name that git allows, less the rare forms: no `-` first, no
// space, no control character, no `..`, no `@{`, at most 255 bytes.
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/+-]{1,255}$/

/** Whether a text is a branch name that the watch looks up. */
export function isBranchName(text: string): boolean {
  return BRANCH.test(text)
}

/** The repository of a git remote URL on GitHub, or null. */
export function repositoryOfRemote(url: string): Repository | null {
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
  signed_out: "Sign in to GitHub with `gh auth login` on this Mac.",
  not_found:
    "GitHub has no such pull request, or the sign-in of this Mac cannot see it.",
  rate_limit:
    "The GitHub rate limit of the sign-in of this Mac is used up. The watch reads again later.",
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
  repository: Repository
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

export type GithubClient = {
  /**
   * The sign-in of `gh` for github.com. `missing`: no `gh` in the `PATH`.
   * `timeout`: no answer in the time limit. It never throws: another
   * failure reads as signed out.
   */
  signIn(signal?: AbortSignal): Promise<GithubSignInCheck>
  /** One read of a pull request. It throws a `GithubError`. */
  read(
    repository: Repository,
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
    repository: Repository,
    branch: string,
    signal?: AbortSignal,
  ): Promise<FoundPullRequest | null>
  /** The default branch of a repository. It throws a `GithubError`. */
  defaultBranch(repository: Repository): Promise<string>
  /**
   * Opens a pull request with `gh pr create`, for a head that is pushed
   * already. It throws a `GithubError`, with a sentence of its own when a
   * pull request of the head is open already or the head has no commit.
   */
  create(
    repository: Repository,
    pr: NewPullRequest,
    signal?: AbortSignal,
  ): Promise<PullRequestRef>
  /** Edits the title or the body. It throws a `GithubError`. */
  edit(
    repository: Repository,
    number: number,
    change: { title?: string; body?: string },
  ): Promise<void>
  /** The first merge method that the repository allows. */
  mergeMethod(
    repository: Repository,
    signal?: AbortSignal,
  ): Promise<MergeMethod>
  /**
   * Merges now, only while the head is `head` (`--match-head-commit`). It
   * throws a `GithubError`.
   */
  merge(
    repository: Repository,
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
    repository: Repository,
    number: number,
    signal?: AbortSignal,
  ): Promise<void>
  /** Marks a draft ready for review. It throws a `GithubError`. */
  ready(
    repository: Repository,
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
    repository: Repository,
    number: number,
    check: string,
  ): Promise<{ text: string; cut: boolean }>
  /**
   * The review threads, the reviews and the conversation of a pull request,
   * in one query. `after` is the cursor of a thread: the threads start after
   * it. It throws a `GithubError`.
   */
  comments(
    repository: Repository,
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
    repository: Repository,
    number: number,
    body: string,
    signal?: AbortSignal,
  ): Promise<string | null>
  /** The check runs of the head commit of a pull request. */
  checkRuns(repository: Repository, number: number): Promise<CheckRunRef[]>
  /** The attempt and the status of a workflow run. */
  runOf(
    repository: Repository,
    run: number,
  ): Promise<{ attempt: number; status: string }>
  /**
   * The jobs of the latest attempt of a workflow run, at most 100, each
   * with its conclusion and its runner labels.
   */
  runJobs(repository: Repository, run: number): Promise<RunJob[]>
  /** Runs the failed jobs of a workflow run again, or one job. */
  rerun(
    repository: Repository,
    target: { run: number } | { job: number },
  ): Promise<void>
}

export type GithubClientOptions = {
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
      title url state isDraft mergeStateStatus reviewDecision headRefOid
      autoMergeRequest { enabledAt }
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
): { repository: Repository; number: number } | null {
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
export function sameRepository(a: Repository, b: Repository): boolean {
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
  return {
    title: typeof pr.title === "string" ? pr.title : "",
    url: typeof pr.url === "string" ? pr.url : "",
    state: STATE[String(pr.state)] ?? "unknown",
    draft: pr.isDraft === true,
    merge: MERGE[String(pr.mergeStateStatus)] ?? "unknown",
    review: REVIEW[review] ?? null,
    ...(typeof pr.headRefOid === "string" ? { head: pr.headRefOid } : {}),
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

/** `--repo` with the host, so `GH_HOST` of the shell does not move it. */
const repoFlag = (repository: Repository) =>
  `--repo=${HOST}/${formatRepository(repository)}`

function checkNumber(number: number) {
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new GithubError("not_found")
  }
}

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

export function makeGithubClient(
  options: GithubClientOptions = {},
): GithubClient {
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
      return await runLimited([gh(), ...args], {
        limitMs: more.long === true ? longLimitMs : limitMs,
        output,
        ...(more.input === undefined ? {} : { input: more.input }),
        ...(more.tailBytes === undefined ? {} : { tailBytes: more.tailBytes }),
        ...(more.signal === undefined ? {} : { signal: more.signal }),
        env: {
          ...process.env,
          ...options.env,
          // A program that gh runs, such as git, comes from a trusted folder.
          PATH: trustedPath(),
          // No prompt, no colour, no update check.
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
          CLICOLOR: "0",
        },
      })
    } catch (error) {
      // At the limit, the group of `gh` is dead, with each child of it.
      if (error instanceof TimeLimitReached) throw new GithubError("timeout")
      if (error instanceof RunAborted) {
        throw new GithubError("failed", "The calling turn ended.")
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

  /** The check runs of the head of a pull request, as `CHECKS_QUERY` gives. */
  async function checkNodes(
    repository: Repository,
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
        return done.code === 0 ? "signed_in" : "signed_out"
      } catch (error) {
        if (error instanceof GithubError && error.kind === "missing") {
          return "missing"
        }
        if (error instanceof GithubError && error.kind === "timeout") {
          return "timeout"
        }
        return "signed_out"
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
          "GitHub has no such repository, or the sign-in of this Mac cannot see it.",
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
