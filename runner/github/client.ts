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

import {
  formatRepository,
  isBranchName,
  parseRepository,
} from "@jrnxf/tiller/chat/protocol"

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

export type GithubClient = {
  /**
   * The sign-in of `gh` for github.com. `missing`: no `gh` in the `PATH`.
   * `timeout`: no answer in the time limit. It never throws: another
   * failure reads as signed out.
   */
  signIn(signal?: AbortSignal): Promise<GithubSignInCheck>
  /** One read of a pull request. It throws a `GithubError`. */
  read(
    repository: RepositoryName,
    number: number,
    signal?: AbortSignal,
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
  }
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
const repoFlag = (repository: RepositoryName) =>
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

    async read(repository, number, signal) {
      if (!Number.isSafeInteger(number) || number < 1) {
        throw new GithubError("not_found")
      }
      const answer = await graphql(
        READ_QUERY,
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
      const nodes = nodesOf(asNode(commit?.statusCheckRollup)?.contexts)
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
  }
}
