import {
  commitShaSchema,
  formatRepository,
  parseRepository,
  type Command,
  type PullRequestCheck,
  type Receipt,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"

import {
  GithubError,
  type FoundPullRequest,
  type GithubClient,
  type GithubSignInCheck,
  type PullRequestRead,
} from "../github/client"
import { causeId } from "../tools/ids"
import { promptName } from "../tools/references"
// The watch of pull requests (tools for threads spec 5.9). One loop in the
// runner, for every thread:
//
// - It checks the GitHub sign-in of `gh` at start and every 10m. A sign-in
//   that held is gone only after a second check, 30s later. While there is
//   none and a window shows a thread, it checks every 30s, so the panel sees
//   a new sign-in soon.
// - It reads each linked pull request that is open, one `gh api graphql`
//   query each: every 30s while a check runs or a window shows the thread,
//   else every 5m. The read that finds a merge or a close is the last one.
// - It finds the open pull request of the branch of each thread that is not
//   a child (a child shares the branch of its parent, spec 6.9): every 30s
//   while a turn runs, and once after a turn ends. One find for each
//   repository and branch in a tick serves each thread that asks for it.
//   A link by branch never takes a pull request that a thread holds.
// - It sends a fix notice to the thread when a check fails on a pull request
//   with auto-fix on: one for each head commit, at most `FIX_TRIES` in a
//   row. A run where each check passes sets the count to 0.
//
// Each call runs on its own, with the time limit of the client, so a call
// that hangs holds one slot and no other thread. At most `calls` run at
// once.
import { branchOf as gitBranchOf, type PlaceBranch } from "./branch"

import type {
  GithubSignIn,
  PrLinkEvent,
  PullRequestView,
  ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

import type { StoredPullRequest, Store } from "../store/store"

/** What the watch needs to know of a thread. */
export type WatchedThread = {
  id: string
  place: ThreadPlace
  /** The parent, for a child thread. */
  parent?: string
  archived: boolean
  /** A turn of the thread runs. */
  live: boolean
  /** The count of turns of the thread that started in this runner. */
  turns: number
  /** A window shows the thread: a reader has its stream open. */
  shown: boolean
}

/** The times of the watch, in ms, and the most calls at once. */
export type WatchPace = {
  /** While a check runs or a window shows the thread. */
  fast: number
  /** Else, while the pull request is open. */
  slow: number
  /** The sign-in check. */
  signIn: number
  /**
   * The next sign-in check after one that gave no answer, or a doubt, or
   * while there is no sign-in and a window shows a thread.
   */
  signInRetry: number
  /** How often the loop looks for work that is due. */
  tick: number
  /** The most `gh` calls at one time. */
  calls: number
}

export const WATCH_PACE: WatchPace = {
  fast: 30_000,
  slow: 5 * 60_000,
  signIn: 10 * 60_000,
  signInRetry: 30_000,
  tick: 5_000,
  calls: 4,
}

/** The refusal of a command that a stop of the runner cut short. */
export const STOPPED =
  "The runner stopped during this command, and the command may or may not have run. Refresh the pull request before you try again."

export type WatchOptions = {
  github: GithubClient
  store: Pick<
    Store,
    | "pullRequests"
    | "openPullRequests"
    | "saveRead"
    | "setMergeMark"
    | "setAutoFix"
    | "saveFix"
    | "clearTries"
    | "receipt"
  >
  /** Each thread of the runner now. */
  threads(): WatchedThread[]
  /**
   * Links a pull request to a thread: the `pr.link` entry and the row in one
   * step. False when the thread has it already or is gone.
   */
  link(
    thread: string,
    event: PrLinkEvent,
    read: PullRequestRead,
  ): Promise<boolean>
  /** The head moved away from the approved head: the mark is cleared. */
  mergeCancelled(thread: string, number: number): Promise<void>
  /** Sends a fix notice: a `message.send` with `from` of the watch. */
  send(command: Command): Promise<Receipt>
  /** The pull requests of a thread changed, or of each thread for null. */
  changed(thread: string | null): void
  /** A read found that a pull request is merged or closed. */
  ended?(): void
  /** The branch and the repository of a place. A test gives its own. */
  branchOf?: (place: ThreadPlace) => Promise<PlaceBranch | null>
  pace?: Partial<WatchPace>
  now?: () => number
}

type PullCommand = Extract<
  Command,
  { type: "pr.ready" | "pr.merge" | "pr.fix" }
>
export type Watch = {
  /** Runs `pr.ready`, `pr.merge` or `pr.fix`. Null when it is done. */
  command(command: PullCommand): Promise<Refusal | null>
  /** The sign-in of `gh`, or undefined before the first check ends. */
  github(): GithubSignIn | undefined
  /** Resolves when the first sign-in check ends. */
  checked: Promise<void>
  /** Checks the sign-in now: a call outside the watch found it gone. */
  checkSignIn(): void
  /**
   * The sign-in of `gh`. When the last check found none, it checks again
   * first: the owner can have signed in since. `timeout` when that check got
   * no answer: then nobody knows if there is a sign-in.
   */
  signInNow(): Promise<GithubSignInCheck | undefined>
  /**
   * The pull requests of a thread, in the shape of the summary, or
   * undefined while `gh` is not signed in (spec 5.9).
   */
  pullRequests(thread: string): PullRequestView[] | undefined
  /** What the merged pull requests brought in. */
  merged(): MergedWork
  /** Reads the pull requests of a thread at the next tick, and its branch. */
  poke(thread: string): void
  /** Stops the loop. A call that runs ends with its time limit, unread. */
  stop(): void
}

/** The work of the merged pull requests, which nothing can take away. */
export type MergedWork = {
  /** The last commit of the branch of each one. */
  heads: string[]
  /** The commits of each one, as GitHub lists them. */
  commits: string[]
}

/** The read of a new link, until the first read of the watch. */
function firstRead(found: { title: string; url: string }): PullRequestRead {
  return {
    title: found.title,
    url: found.url,
    state: "open",
    draft: false,
    merge: "unknown",
    review: null,
    checks: [],
    autoMerge: false,
  }
}

function isRead(value: unknown): value is PullRequestRead {
  if (typeof value !== "object" || value === null) return false
  const read = value as Partial<PullRequestRead>
  return (
    typeof read.title === "string" &&
    typeof read.url === "string" &&
    typeof read.state === "string" &&
    Array.isArray(read.checks)
  )
}

/** The head commit of the runner's merge when green mark, or null. */
function markOf(row: StoredPullRequest): string | null {
  return row.mergeMark ? row.approvedHead : null
}

/**
 * The most fix notices in a row for one pull request (spec 5.9). After them
 * the watch leaves the pull request to the owner.
 */
export const FIX_TRIES = 3

/** The text of a fix notice (spec 5.9), with names that `promptName` made. */
export function fixText(number: number, failed: readonly string[]): string {
  if (failed.length === 1) {
    return `The check ${failed[0]} failed on #${number}. Read its log with \`pr.check_log\`, fix it, and push.`
  }
  const names = `${failed.slice(0, -1).join(", ")} and ${failed.at(-1)}`
  return `The checks ${names} failed on #${number}. Read their logs with \`pr.check_log\`, fix them, and push.`
}

/** Each check passed: a run that sets the tries to 0. */
function allPassed(checks: readonly PullRequestCheck[]): boolean {
  return checks.length > 0 && checks.every((check) => check.state === "passed")
}

/** The view of a row on the summary (tools for threads spec 5.11). */
export function viewOf(row: StoredPullRequest): PullRequestView | null {
  if (!isRead(row.read)) return null
  const read = row.read
  const marked = markOf(row) !== null
  const mergeWhenGreen = read.autoMerge || marked
  const endedAt = endedAtOf(row)
  // The agent fixes the head commit of the last fix notice.
  const fixing =
    row.autoFix && row.fixHead !== null && read.head === row.fixHead
  return {
    number: row.number,
    title: read.title,
    state: read.state,
    checks: read.checks,
    fixer: fixing ? "agent" : null,
    tries: row.tries,
    triesLimit: row.autoFix ? FIX_TRIES : null,
    mergeWhenGreen,
    ...(mergeWhenGreen
      ? { mergeWhenGreenBy: marked ? "runner" : "github" }
      : {}),
    url: read.url,
    draft: read.draft,
    repository: row.repository,
    autoFix: row.autoFix,
    merge: read.merge,
    review: read.review,
    ...(read.head === undefined ? {} : { head: read.head }),
    ...(endedAt === null ? {} : { endedAt }),
  }
}

function keyOf(row: { thread: string; repository: string; number: number }) {
  return `${row.thread}\n${row.repository}\n${row.number}`
}

function ended(row: StoredPullRequest): boolean {
  if (row.readAt === null || !isRead(row.read)) return false
  return row.read.state === "merged" || row.read.state === "closed"
}

/**
 * When a pull request ended, in ms, or null while it is open. A row from
 * before the read held the end takes the time of that read.
 */
export function endedAtOf(row: StoredPullRequest): number | null {
  if (!ended(row) || !isRead(row.read)) return null
  return row.read.endedAt ?? row.readAt
}

function isClosed(row: StoredPullRequest): boolean {
  return ended(row) && isRead(row.read) && row.read.state === "closed"
}

/**
 * The most closed pull requests that get a read at the slow pace. Each one
 * costs 12 points an hour, and closed rows only grow, so the newest links
 * win: 20 cost at most 240 of the 5,000 points an hour (spec 5.9).
 */
export const MAX_CLOSED_READS = 20

/**
 * The closed pull requests to read at the slow pace: those of threads that
 * are not archived, newest link first, at most `MAX_CLOSED_READS`.
 */
export function closedToRead(
  rows: StoredPullRequest[],
  live: (thread: string) => boolean,
): StoredPullRequest[] {
  return rows
    .filter((row) => isClosed(row) && live(row.thread))
    .toSorted((a, b) => b.linkedAt - a.linkedAt)
    .slice(0, MAX_CLOSED_READS)
}

export function startWatch(options: WatchOptions): Watch {
  const { github, store } = options
  const pace = { ...WATCH_PACE, ...options.pace }
  const now = options.now ?? Date.now
  const branchOf = options.branchOf ?? gitBranchOf

  // A command supersedes any watch read that has not returned yet. Do not
  // let that read act on the mark, even for the same head.
  const reading = new Map<string, StoredPullRequest | "command">()

  /** Keeps a read. False when the row is gone. */
  function keep(row: StoredPullRequest, read: PullRequestRead): boolean {
    if (!store.saveRead(row, read, now())) return false
    const over = read.state === "merged" || read.state === "closed"
    if (over && !ended(row)) options.ended?.()
    return true
  }

  async function command(action: PullCommand): Promise<Refusal | null> {
    const { thread, number } = action
    const row = store
      .pullRequests(thread)
      .find(
        (r) =>
          r.repository === action.repository.toLowerCase() &&
          r.number === number,
      )
    const repository = row && parseRepository(row.repository)
    if (!row || !repository)
      return {
        code: "pr_unknown",
        message: "This pull request is not linked to this thread.",
      }
    const key = keyOf(row)
    if (action.type === "pr.fix") {
      // Only the owner's on starts the tries again. An agent's `pr.watch`
      // carries `from`, which the app socket refuses.
      const owner = action.from === undefined || action.from.kind === "device"
      if (!store.setAutoFix(row, action.on, owner))
        return {
          code: "pr_unknown",
          message: "This pull request is not linked to this thread.",
        }
      // On turns it off in the other rows of the pull request (gap 22).
      for (const other of store.pullRequests()) {
        if (other.repository === row.repository && other.number === number)
          options.changed(other.thread)
      }
      // A check that failed already gets its fix at the next tick.
      readSoon.add(thread)
      queueMicrotask(tick)
      return null
    }
    // GitHub auto-merge that is on already (the runner never turns it on).
    const last = isRead(row.read) ? row.read : null
    const auto = last?.autoMerge === true
    if (
      action.type === "pr.merge" &&
      action.when === "off" &&
      markOf(row) === null &&
      !auto
    )
      return null

    reading.set(key, "command")
    try {
      if (action.type === "pr.ready") {
        await github.ready(repository, number, calls.signal)
      } else if (action.when === "off") {
        store.setMergeMark(row, null)
        if (last?.autoMerge) {
          await github.disableAuto(repository, number, calls.signal)
          keep(row, { ...last, autoMerge: false })
        }
      } else {
        const found = await github.read(repository, number, calls.signal)
        keep(row, found)
        options.changed(thread)
        const head = action.head
        if (
          !head ||
          !commitShaSchema.safeParse(head).success ||
          found.head !== head ||
          found.state !== "open"
        ) {
          return {
            code: "pr_changed",
            message:
              "Refresh the pull request and check its latest commit before merging.",
          }
        }
        if (action.when === "now") {
          const method = await github.mergeMethod(repository, calls.signal)
          await github.merge(repository, number, head, method, calls.signal)
          store.setMergeMark(row, null)
        } else if (found.checks.length === 0) {
          return {
            code: "pr_failed",
            message:
              "This pull request has no checks, so merge it now instead.",
          }
        } else {
          // The watch merges this head, and only this head, when it is green.
          store.setMergeMark(row, head)
        }
      }
      options.changed(thread)
      return null
    } catch (error) {
      if (!(error instanceof GithubError)) throw error
      // The stop ended the `gh` call: no turn of the agent ended, and the
      // call can have reached github.com before it died.
      if (stopped) return { code: "pr_failed", message: STOPPED }
      return { code: "pr_failed", message: error.message }
    } finally {
      reading.delete(key)
      readSoon.add(thread)
      queueMicrotask(tick)
    }
  }

  let signIn: GithubSignIn | undefined
  /** The last sign-in check, and how long the next one waits after it. */
  let lastCheck: { at: number; wait: number } | null = null
  /** The sign-in check that runs now, with its answer. */
  let checking: Promise<GithubSignInCheck> | null = null
  /** The last check says that a sign-in that held is gone. */
  let doubted = false
  /** The last sign-in check got no answer in time. */
  let slowSignIn = false
  let stopped = false
  /** Ends the `gh` calls that run when the watch stops. */
  const calls = new AbortController()
  /** When GitHub said that the rate limit is used up. No read for a while. */
  let refusedAt: number | null = null
  let running = 0
  /** The keys of the reads and the looks that run. */
  const busy = new Set<string>()
  /** When a read or a look of a key last started, to space a failed one. */
  const tried = new Map<string, number>()
  /** The threads whose pull requests to read at the next tick. */
  const readSoon = new Set<string>()
  /** The threads whose branch to look at at the next tick. */
  const lookSoon = new Set<string>()
  /** The keys of ended rows to read once more: the pull request opened again. */
  const readAgain = new Set<string>()
  /** What each thread was at its last look: its turn count, and a live turn. */
  const looked = new Map<string, { turns: number; live: boolean }>()
  /** The threads whose last look got no answer: it is tried again. */
  const unanswered = new Set<string>()
  /** The count of ticks: a find serves the looks of its own tick. */
  let round = 0
  /** The finds of a repository and a branch, by the tick that started them. */
  const finds = new Map<
    string,
    { round: number; found: Promise<FoundPullRequest | null> }
  >()

  const { promise: checked, resolve: firstChecked } =
    Promise.withResolvers<void>()

  /** The time since `at`. A clock that was set back counts as long ago. */
  function since(at: number): number {
    const passed = now() - at
    return passed < 0 ? Number.POSITIVE_INFINITY : passed
  }

  /** The last check found no sign-in, or no `gh`. */
  const signedOut = () => signIn === "signed_out" || signIn === "missing"

  function signInDue() {
    if (lastCheck === null) return true
    const passed = since(lastCheck.at)
    if (passed >= lastCheck.wait) return true
    return (
      passed >= pace.signInRetry &&
      signedOut() &&
      options.threads().some((thread) => thread.shown)
    )
  }

  function checkSignIn(): void {
    if (checking !== null || stopped) return
    // A failed read asks for a check too, and must not cut the doubt short.
    if (doubted && !signInDue()) return
    const check = { at: now(), wait: pace.signIn }
    lastCheck = check
    checking = github
      .signIn(calls.signal)
      .then((found) => {
        if (stopped) return found
        if (found === "timeout") {
          // A slow machine or no network is not a sign-out: the watch keeps what it knew,
          // and checks again soon, not at the next sign-in pace.
          check.wait = pace.signInRetry
          // One line for each slow spell, not one for each try.
          if (!slowSignIn) {
            console.log(
              `The watch could not check the gh sign-in: GitHub gave no answer. It tries again every ${pace.signInRetry / 1000}s.`,
            )
          }
          slowSignIn = true
          return found
        }
        if (slowSignIn) {
          slowSignIn = false
          console.log("The watch checked the gh sign-in again.")
        }
        if (found === "signed_out" && signIn === "signed_in" && !doubted) {
          // A Mac that wakes can look signed out for a moment, so one check
          // is no proof. A push would ask the owner to sign in for nothing.
          doubted = true
          check.wait = pace.signInRetry
          return found
        }
        doubted = false
        const before = signIn
        signIn = found
        if (found !== before) {
          if (found !== "signed_in") {
            console.log(`The watch of pull requests waits: gh is ${found}.`)
          }
          options.changed(null)
          if (found === "signed_in") tick()
        }
        return found
      })
      .finally(() => {
        checking = null
        firstChecked()
      })
  }

  async function signInNow() {
    // A check that runs already can have read `gh` before the new sign-in, so
    // one more follows. After a check with no answer, one more only waits as
    // long again.
    if (signedOut() && checking !== null && (await checking) === "timeout")
      return "timeout"
    if (signedOut()) {
      checkSignIn()
      if (checking !== null && (await checking) === "timeout") return "timeout"
    }
    return signIn
  }

  /** A failed call: a sign-in problem checks the sign-in at once. */
  function failed(error: unknown, what: string) {
    // A stop ends the calls that run: their failure is no news.
    if (stopped) return
    if (!(error instanceof GithubError)) {
      console.error(error)
      return
    }
    if (error.kind === "signed_out" || error.kind === "missing") {
      checkSignIn()
      return
    }
    if (error.kind === "rate_limit") refusedAt = now()
    // The sentence of the client only: the output of `gh` stays out of
    // the log.
    console.log(`The watch could not read ${what}: ${error.message}`)
  }

  /** Runs one call in a free slot. False when no slot is free. */
  function launch(
    key: string,
    what: string,
    work: () => Promise<void>,
  ): boolean {
    if (running >= pace.calls) return false
    running += 1
    busy.add(key)
    tried.set(key, now())
    void work()
      .catch((error: unknown) => failed(error, what))
      .finally(() => {
        running -= 1
        busy.delete(key)
        if (reading.get(key) !== "command") reading.delete(key)
      })
    return true
  }

  /** Reads one pull request. False when no slot is free. */
  function read(row: StoredPullRequest): boolean {
    const repository = parseRepository(row.repository)
    // A row with a repository that is not `owner/name` is never read.
    if (repository === null) return true
    const what = `${row.repository}#${row.number}`
    const key = keyOf(row)
    if (reading.get(key) === "command") return true
    return launch(key, what, async () => {
      reading.set(key, row)
      const found = await github.read(repository, row.number, calls.signal)
      // The store closes after a stop. A command during the read made it
      // stale.
      if (stopped || reading.get(key) !== row) return
      if (!keep(row, found)) return
      options.changed(row.thread)
      await fix(row, found)
      if (stopped || reading.get(key) !== row) return
      const mark = markOf(row)
      if (mark === null) return
      if (found.state !== "open" || found.head !== mark) {
        // A push after the approval cancels the mark: the owner approved
        // that commit only (rule 6).
        if (!store.setMergeMark(row, null)) return
        options.changed(row.thread)
        if (found.state === "open")
          await options.mergeCancelled(row.thread, row.number)
        return
      }
      if (
        found.draft ||
        found.merge !== "clean" ||
        !found.green ||
        found.checks.length === 0 ||
        !found.checks.every((check) => check.state === "passed")
      )
        return
      // The slot stays busy through the merge, so no other tick can repeat
      // it. `--match-head-commit` makes GitHub refuse any other head.
      const method = await github.mergeMethod(repository, calls.signal)
      if (stopped || reading.get(key) !== row) return
      await github.merge(repository, row.number, mark, method, calls.signal)
      if (stopped) return
      store.setMergeMark(row, null)
      options.changed(row.thread)
      const after = await github.read(repository, row.number, calls.signal)
      if (!stopped && reading.get(key) === row && keep(row, after))
        options.changed(row.thread)
    })
  }

  /**
   * Sends a fix notice for a failed check, after a read (spec 5.9). The
   * read slot stays busy until it ends, so no other read repeats it. The
   * command id names the pull request, the head and the check, so a second
   * send of the same failure, also after a crash, gets the first receipt.
   */
  async function fix(stale: StoredPullRequest, found: PullRequestRead) {
    // The row now: a command can change auto-fix or the tries in a read.
    const row = store
      .pullRequests(stale.thread)
      .find((one) => keyOf(one) === keyOf(stale))
    if (row === undefined || found.state !== "open") return
    if (allPassed(found.checks)) {
      if (row.tries > 0) {
        store.clearTries(row)
        options.changed(row.thread)
      }
      return
    }
    const head = found.head
    // A check name comes from the repository, which an agent can change:
    // one line with no brackets, so it cannot fake a heading of the runner.
    const failed = found.checks
      .filter((check) => check.state === "failed")
      .map((check) => promptName(check.name) || "unnamed")
    if (
      !row.autoFix ||
      failed.length === 0 ||
      head === undefined ||
      head === row.fixHead ||
      row.tries >= FIX_TRIES
    )
      return
    // An archived thread does no new work.
    const thread = options.threads().find((one) => one.id === row.thread)
    if (thread === undefined || thread.archived) return
    const id = causeId(
      `fix:${row.repository}#${row.number}:${head}:${failed[0]}`,
    )
    // The thread has this notice already: the same head and check came
    // back, as after a force-push back to an older head, or it was refused.
    // No second send and no try. (A crash between a send and its `saveFix`
    // lands here too, and that one try goes uncounted.)
    const kept = store.receipt(row.thread, id)
    if (kept !== null) {
      if (kept.state === "accepted" && store.saveFix(row, head, false))
        options.changed(row.thread)
      return
    }
    let receipt: Receipt
    try {
      receipt = await options.send({
        id,
        thread: row.thread,
        type: "message.send",
        draft: { id, text: fixText(row.number, failed) },
        how: "auto",
        from: { kind: "watch", repository: row.repository, number: row.number },
      })
    } catch (error) {
      // The host stopped: the next read sends it again, with the same id.
      console.log(
        `The fix notice of ${row.repository}#${row.number} failed: ${error instanceof Error ? error.name : "error"}.`,
      )
      return
    }
    // A refused notice reached no agent: no try, and the head stays unfixed.
    if (receipt.state === "refused") {
      console.log(
        `The fix notice of ${row.repository}#${row.number} was refused: ${receipt.reason.code}.`,
      )
      return
    }
    if (store.saveFix(row, head, true)) options.changed(row.thread)
  }

  /** The find of a branch, shared by each look of the same tick. */
  function find(
    repository: PlaceBranch["repository"],
    branch: string,
    at: number,
  ): Promise<FoundPullRequest | null> {
    const key = `${formatRepository(repository).toLowerCase()}\n${branch}`
    const shared = finds.get(key)
    if (shared !== undefined && shared.round === at) return shared.found
    const found = github.find(repository, branch, calls.signal)
    finds.set(key, { round: at, found })
    // Each look that waits on it handles a failure. This catch keeps a
    // failure with no look left from being unhandled.
    found.catch(() => undefined)
    return found
  }

  /** Looks for the pull request of the branch of a thread. */
  function look(thread: WatchedThread): boolean {
    const what = `the branch of thread ${thread.id}`
    const at = round
    return launch(`branch\n${thread.id}`, what, async () => {
      // The look is done when it gets an answer, with or without a pull
      // request. A failed one (a network error) stays in the set.
      unanswered.add(thread.id)
      const place = await branchOf(thread.place)
      if (place === null || stopped) {
        unanswered.delete(thread.id)
        return
      }
      const found = await find(place.repository, place.branch, at)
      unanswered.delete(thread.id)
      if (found === null || stopped) return
      const repository = formatRepository(place.repository)
      const known = store
        .pullRequests(thread.id)
        .find(
          (row) =>
            row.repository === repository.toLowerCase() &&
            row.number === found.number,
        )
      if (known !== undefined) {
        // An open pull request that the thread has as merged or closed
        // opened again: read it once more.
        if (ended(known)) {
          readAgain.add(keyOf(known))
          readSoon.add(thread.id)
        }
        return
      }
      const event: PrLinkEvent = {
        type: "pr.link",
        repository,
        number: found.number,
        url: found.url,
        title: found.title,
        by: "branch",
      }
      if (await options.link(thread.id, event, firstRead(found))) {
        // The first read of the new link comes at the next tick.
        readSoon.add(thread.id)
        options.changed(thread.id)
      }
    })
  }

  function due(key: string, last: number | null, fast: boolean, at: number) {
    if (busy.has(key)) return false
    const since = Math.max(
      last ?? Number.NEGATIVE_INFINITY,
      tried.get(key) ?? Number.NEGATIVE_INFINITY,
    )
    return at - since >= (fast ? pace.fast : pace.slow)
  }

  /**
   * A look of the branch is due while a turn runs, at the fast pace, and
   * once when a turn started or ended since the last look. A look that got
   * no answer is tried again at the slow pace. An idle thread gets no other
   * look: its branch has no new pull request of its own.
   */
  function lookDue(thread: WatchedThread, key: string, at: number) {
    if (busy.has(key)) return false
    const last = looked.get(thread.id)
    if (thread.live) {
      return last?.turns !== thread.turns || due(key, null, true, at)
    }
    const changed =
      last === undefined
        ? thread.turns > 0
        : last.live || last.turns !== thread.turns
    if (changed) return true
    return unanswered.has(thread.id) && due(key, null, false, at)
  }

  function tick() {
    if (stopped) return
    const at = now()
    round += 1
    for (const [key, shared] of finds) {
      if (shared.round < round) finds.delete(key)
    }
    if (signInDue()) checkSignIn()
    if (signIn !== "signed_in") return
    if (refusedAt !== null && since(refusedAt) < pace.slow) return
    const threads = new Map(options.threads().map((t) => [t.id, t]))
    const toRead = new Set(readSoon)
    readSoon.clear()
    const toLook = new Set(lookSoon)
    lookSoon.clear()
    /** The keys that this tick sees: the other `tried` keys go. */
    const seen = new Set<string>()
    const again = [...readAgain].flatMap((key) => {
      const thread = key.slice(0, key.indexOf("\n"))
      return store.pullRequests(thread).filter((row) => keyOf(row) === key)
    })
    // A closed pull request can open again on github.com, with no turn of
    // the thread: its row is read at the slow pace, while the thread is not
    // archived. A merged one cannot open again.
    const closed = closedToRead(store.pullRequests(), (id) => {
      const thread = threads.get(id)
      return thread !== undefined && !thread.archived
    })
    const slow = new Set(closed.map(keyOf))
    for (const row of [...store.openPullRequests(), ...closed, ...again]) {
      const thread = threads.get(row.thread)
      const key = keyOf(row)
      if (thread === undefined || seen.has(key)) continue
      seen.add(key)
      const once = readAgain.has(key) && !busy.has(key)
      const over = ended(row)
      if (over && !once && !slow.has(key)) continue
      const checkRuns =
        !over &&
        isRead(row.read) &&
        row.read.checks.some((check) => check.state === "running")
      if (toRead.has(row.thread) && busy.has(key)) readSoon.add(row.thread)
      const ask = toRead.has(row.thread) && !busy.has(key)
      if (
        !ask &&
        !once &&
        !due(
          key,
          row.readAt,
          markOf(row) !== null || checkRuns || (!over && thread.shown),
          at,
        )
      ) {
        continue
      }
      if (!read(row)) {
        if (ask) readSoon.add(row.thread)
        return
      }
      readAgain.delete(key)
    }
    for (const thread of threads.values()) {
      // A child shares the branch of its parent, so it gets no link by
      // branch (spec 6.9). An archived thread does no new work.
      if (thread.parent !== undefined || thread.archived) continue
      if (thread.place.folder === undefined) continue
      const key = `branch\n${thread.id}`
      seen.add(key)
      const ask = toLook.has(thread.id) && !busy.has(key)
      if (!ask && !lookDue(thread, key, at)) continue
      if (!look(thread)) {
        if (ask) lookSoon.add(thread.id)
        return
      }
      looked.set(thread.id, { turns: thread.turns, live: thread.live })
    }
    for (const key of tried.keys()) {
      if (!seen.has(key) && !busy.has(key)) tried.delete(key)
    }
    for (const key of readAgain) {
      if (!seen.has(key)) readAgain.delete(key)
    }
    for (const id of looked.keys()) {
      if (!threads.has(id)) looked.delete(id)
    }
    for (const id of unanswered) {
      if (!threads.has(id)) unanswered.delete(id)
    }
  }

  const timer = setInterval(tick, pace.tick)
  checkSignIn()

  return {
    command,
    github: () => signIn,
    checked,
    checkSignIn,
    signInNow,
    merged() {
      const reads = store
        .pullRequests()
        .flatMap(({ read }) =>
          isRead(read) && read.state === "merged" ? read : [],
        )
      return {
        heads: reads.flatMap(({ head }) => head ?? []),
        commits: reads.flatMap(({ commits }) => commits ?? []),
      }
    },

    pullRequests(thread) {
      if (signIn !== "signed_in") return undefined
      return store.pullRequests(thread).flatMap((row) => viewOf(row) ?? [])
    },
    poke(thread) {
      readSoon.add(thread)
      lookSoon.add(thread)
      queueMicrotask(tick)
    },
    stop() {
      stopped = true
      clearInterval(timer)
      calls.abort()
    },
  }
}
