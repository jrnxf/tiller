// The loop of the GitHub reads (event triggers spec 5.5 to 5.7 and 5.11).
// One loop in the runner, beside the watch of pull requests:
//
// - It runs while an active automation of this runner wants an event read,
//   and reads one repository after the other, the one that waits the longest
//   first.
// - It hands each new event to the clock, which writes the key and the run in
//   one transaction. An event that the clock did not take goes again after
//   the next read.
// - It takes the sign-in of `gh` from the watch, and reads nothing with none.
// - One failure of a read, of the clock or of the store ends that step only.
//
// Each tick compares the time of the last read with now, so a machine that
// wakes reads each repository that is due. No log line holds a title or a
// login.
import { GithubError, type GithubClient } from "../github/client"
import { FIRST_READ_BACK_MS } from "../store/events"
import { foundOf, readEvents, watchesOf, type RepositoryEvents } from "./events"

import type {
  GitHubReadState,
  GithubSignIn,
  GitHubTriggers,
} from "@jrnxf/tiller/chat/protocol"

import type { Clock, GitHubRead } from "../clock/clock"
import type { EventRows } from "../store/events"

/** The numbers of spec 5.5 and 5.7. Each time is in ms. */
export const EVENT_PACE = {
  /** Between two reads of one repository. */
  read: 60_000,
  /** Above 20 repositories: this for each one, so 1,250 reads an hour. */
  share: 2_880,
  /** With a low count, and for a repository that keeps on failing. */
  slow: 5 * 60_000,
  /** The failed reads in a row that make a repository slow. */
  failures: 5,
  /** Fewer points than this are a low count. */
  low: 1_000,
  /** The reads in a row that prove a low count, or its end. */
  proof: 2,
  /** How often the loop looks for a read that is due. */
  tick: 5_000,
}

export type EventLoopOptions = {
  clock: Pick<Clock, "onChange" | "read" | "take" | "wanted">
  github: Pick<GithubClient, "repository">
  /** The name of this machine, for the owner. */
  machine: string
  /** The sign-in that the watch found, or undefined before its first check. */
  signIn: () => GithubSignIn | undefined
  /** Makes the watch check the sign-in now: a read found it gone. */
  checkSignIn: () => void
  store: EventRows
  now?: () => number
  log?: (line: string) => void
}

export type EventLoop = {
  /**
   * Reads what is due, and resolves when that is done. A call while a round
   * runs gets that round. The loop calls it by itself.
   */
  tick(): Promise<void>
  /** Stops the loop. It touches the store no more after this. */
  stop(): void
}

/** A repository of the list. A changed entry of the list makes a new one. */
type Watched = {
  wanted: GitHubTriggers
  /** When its last read started, also a failed one. */
  readAt: number | null
  /** The reads in a row that gave nothing of it. */
  failures: number
  /** Its last read whose events the clock took. Null: none yet. */
  last: Pick<RepositoryEvents, "pullRequests" | "newest"> | null
  /** The log names its branches that do not exist. */
  missing: boolean
}

export function startEventLoop(options: EventLoopOptions): EventLoop {
  const { clock, github, store } = options
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.log(line))

  /** What the automations want read. Null before the first look. */
  let list: GitHubTriggers[] | null = null
  const watched = new Map<string, Watched>()
  const calls = new AbortController()
  let timer: ReturnType<typeof setInterval> | null = null
  let round: Promise<void> | null = null
  let stopped = false
  /** The low and the high counts in a row, and what they proved. */
  let lows = 0
  let highs = 0
  let limited = false
  /** When GitHub said that the limit is used up. No read for a while. */
  let refusedAt: number | null = null
  /** The state of `gh` that the clock got last. */
  let told: { state: GitHubReadState; at: number } | null = null

  /** The time since `at`. A clock that was set back counts as long ago. */
  function since(at: number): number {
    const passed = now() - at
    return passed < 0 ? Number.POSITIVE_INFINITY : passed
  }

  const isWanted = () => !stopped && watched.size > 0

  function paceOf(one: Watched): number {
    const pace = Math.max(EVENT_PACE.read, watched.size * EVENT_PACE.share)
    return limited || one.failures >= EVENT_PACE.failures
      ? Math.max(pace, EVENT_PACE.slow)
      : pace
  }

  function readState(): GitHubReadState | null {
    const signIn = options.signIn()
    if (signIn === undefined) return null
    if (signIn !== "signed_in") return signIn
    return limited ? "limited" : "ok"
  }

  function setLimited(next: boolean) {
    if (next === limited) return
    limited = next
    log(
      next
        ? "The GitHub limit of the sign-in is near, so the events are read every 5m."
        : "The GitHub limit is far again, so the events are read at the usual pace.",
    )
  }

  function count(remaining: number | null) {
    if (remaining === null) return
    const low = remaining < EVENT_PACE.low
    lows = low ? lows + 1 : 0
    highs = low ? 0 : highs + 1
    if (lows >= EVENT_PACE.proof) setLimited(true)
    if (highs >= EVENT_PACE.proof) setLimited(false)
  }

  /** The repository that is due and waits the longest, or null. */
  function nextDue(): Watched | null {
    if (!isWanted() || options.signIn() !== "signed_in") return null
    if (refusedAt !== null && since(refusedAt) < EVENT_PACE.slow) return null
    let next: Watched | null = null
    for (const one of watched.values()) {
      if (one.readAt === null) return one
      if (since(one.readAt) < paceOf(one)) continue
      if (next?.readAt == null || one.readAt < next.readAt) next = one
    }
    return next
  }

  /** Tells the clock how the reads go. */
  function tell(repository: GitHubRead["repository"]): void {
    const state = readState()
    if (state === null) return
    told = { state, at: now() }
    clock.read({ github: state, machine: options.machine, repository })
  }

  async function read(one: Watched): Promise<void> {
    const { repository } = one.wanted
    const readAt = now()
    one.readAt = readAt
    let found: RepositoryEvents
    try {
      found = await readEvents(
        github,
        one.wanted,
        readAt,
        one.last?.newest ?? readAt - FIRST_READ_BACK_MS,
        calls.signal,
      )
    } catch (error) {
      if (!stopped) failed(one, error)
      return
    }
    if (stopped) return
    count(found.remaining)
    // The list changed during the read. The new entry gets its own read.
    if (watched.get(repository) !== one) return
    if (found.state === "no_access") {
      failedAgain(one, "the sign-in has no access.")
    } else {
      if (one.failures > 0) log(`The events of ${repository} are read again.`)
      one.failures = 0
    }
    if (found.cut) {
      log(
        `Too much changed in ${repository} since the last read, so some events are lost.`,
      )
    }
    if (found.missing.length > 0 && !one.missing) {
      one.missing = true
      log(
        `${repository} has no branch ${found.missing.join(", ")}, so no failed check on it starts a run.`,
      )
    }
    tell({ name: repository, state: found.state, at: new Date(readAt) })
    if (found.state !== "no_access") {
      const watches = watchesOf(one.wanted, found.defaultBranch)
      const fresh = store.unseen(
        repository,
        watches,
        foundOf(watches, found, one.last?.pullRequests ?? null),
        readAt,
      )
      const events = found.events.filter(({ key }) => fresh.has(key))
      const taken = new Set(clock.take(repository, events).taken)
      // Else the next read goes back as far as this one, so it finds the
      // others again.
      if (events.every(({ key }) => taken.has(key))) {
        one.last = { pullRequests: found.pullRequests, newest: found.newest }
      }
      store.prune(
        repository,
        found.events.map(({ key }) => key),
      )
    }
  }

  /** One more failed read of a repository, with one log line for a spell. */
  function failedAgain(one: Watched, why: string) {
    one.failures += 1
    if (one.failures > 1) return
    log(`The events of ${one.wanted.repository} could not be read: ${why}`)
  }

  function failed(one: Watched, error: unknown) {
    const kind = error instanceof GithubError ? error.kind : null
    if (kind === "rate_limit") {
      // An answer of GitHub, so it needs no second one.
      refusedAt = now()
      highs = 0
      setLimited(true)
      return
    }
    // The sentence of the client only, as in the watch.
    failedAgain(one, error instanceof GithubError ? error.message : "an error.")
    if (kind === "signed_out" || kind === "missing") options.checkSignIn()
  }

  /**
   * Tells the clock the state of `gh`, when no read did it. An automation
   * can be newer than the last time, so it goes again at the usual pace.
   */
  function tellState(): void {
    if (!isWanted()) return
    if (told?.state === readState() && since(told.at) < EVENT_PACE.read) return
    tell(null)
  }

  async function run(): Promise<void> {
    for (;;) {
      const next = nextDue()
      try {
        if (next !== null) await read(next)
        if (!stopped) tellState()
      } catch (error) {
        // The store: the text of its error can hold a key with a label.
        log(
          `The loop of the GitHub events had an error: ${error instanceof Error ? error.name : "unknown"}.`,
        )
      }
      if (next === null || stopped) return
    }
  }

  function tick(): Promise<void> {
    if (!isWanted()) return round ?? Promise.resolve()
    round ??= run().finally(() => {
      round = null
    })
    return round
  }

  /** Reads what the automations want now, after each change of one. */
  function follow() {
    const next = clock.wanted()
    // Most changes are of a run or a name, and they change no read.
    if (Bun.deepEquals(list, next)) return
    list = next
    const entries = new Map(next.map((entry) => [entry.repository, entry]))
    for (const repository of watched.keys()) {
      if (!entries.has(repository)) watched.delete(repository)
    }
    for (const [repository, entry] of entries) {
      if (Bun.deepEquals(watched.get(repository)?.wanted, entry)) continue
      watched.set(repository, {
        wanted: entry,
        readAt: null,
        failures: 0,
        last: null,
        missing: false,
      })
    }
    try {
      store.keep(
        new Map(next.map((one) => [one.repository, watchesOf(one, null)])),
      )
    } catch (error) {
      log(
        `The old watches of the GitHub events stay: ${error instanceof Error ? error.name : "unknown"}.`,
      )
    }
    if (next.length === 0) {
      told = null
      if (timer !== null) clearInterval(timer)
      timer = null
      return
    }
    timer ??= setInterval(() => void tick(), EVENT_PACE.tick)
    void tick()
  }

  const unfollow = clock.onChange(follow)
  follow()

  return {
    tick,
    stop() {
      stopped = true
      unfollow()
      if (timer !== null) clearInterval(timer)
      calls.abort()
    },
  }
}
