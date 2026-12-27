// The loop of the GitHub reads (event triggers spec 5.5 to 5.7 and 5.11).
// One loop in the runner, beside the watch of pull requests:
//
// - It runs while the hub wants an event read, and reads one repository
//   after the other, the one that waits the longest first.
// - It hands each new event to the hub. The runner remembers a key only
//   after the hub took it, so the next read finds an event again that got
//   no answer.
// - It takes the sign-in of `gh` from the watch, and reads nothing with none.
// - One failure of a read, of a report or of the store ends that step only.
//
// Each tick compares the time of the last read with now, so a machine that
// wakes reads each repository that is due. No log line holds a title or a
// login.
import {
  GITHUB_REPORT_EVENTS_MAX,
  type GitHubEvent,
  type GitHubReadState,
  type GitHubRepositoryState,
  type GitHubTriggers,
  type GithubSignIn,
} from "@jrnxf/tiller/chat/protocol"

import { GithubError, type GithubClient } from "../github/client"
import { FIRST_READ_BACK_MS } from "../store/events"
import { foundOf, readEvents, watchesOf, type RepositoryEvents } from "./events"

import type { GitHubReportApi } from "../hub/automations"
import type { EventRows } from "../store/events"
import type { TriggerList, TriggerListValue } from "./triggers"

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
  /** The longest time between two reports. */
  report: 5 * 60_000,
  /** How often the loop looks for a read that is due. */
  tick: 5_000,
}

export type EventLoopOptions = {
  triggers: TriggerList
  github: Pick<GithubClient, "repository">
  /** The sign-in that the watch found, or undefined before its first check. */
  signIn: () => GithubSignIn | undefined
  /** Makes the watch check the sign-in now: a read found it gone. */
  checkSignIn: () => void
  store: EventRows
  report: GitHubReportApi["report"]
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
  /** Its last good read. Null: no read yet. */
  last: Pick<RepositoryEvents, "pullRequests" | "newest"> | null
  /** The log names its branches that do not exist. */
  missing: boolean
  /** What the hub took last. Null: the next read sends a report. */
  told: { state: GitHubRepositoryState; at: number } | null
}

export function startEventLoop(options: EventLoopOptions): EventLoop {
  const { triggers, github, store } = options
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.log(line))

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
  /** The state of `gh` that the hub took last, and the last try to tell it. */
  let told: { state: GitHubReadState; at: number } | null = null
  let tried: { state: GitHubReadState; at: number } | null = null
  /** The last report failed. One log line for each such spell. */
  let hubFails = false

  /** The time since `at`. A clock that was set back counts as long ago. */
  function since(at: number): number {
    const passed = now() - at
    return passed < 0 ? Number.POSITIVE_INFINITY : passed
  }

  /** The hub wants something read, and its list holds. */
  const wanted = () => !stopped && (triggers.current()?.length ?? 0) > 0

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
    if (!wanted() || options.signIn() !== "signed_in") return null
    if (refusedAt !== null && since(refusedAt) < EVENT_PACE.slow) return null
    let next: Watched | null = null
    for (const one of watched.values()) {
      if (one.readAt === null) return one
      if (since(one.readAt) < paceOf(one)) continue
      if (next?.readAt == null || one.readAt < next.readAt) next = one
    }
    return next
  }

  /** Sends one report. True when the hub answered, also with a refusal. */
  async function send(
    state: GitHubReadState,
    readAt: number,
    about: { one: Watched; state: GitHubRepositoryState } | null,
    events: GitHubEvent[],
  ): Promise<boolean> {
    tried = { state, at: now() }
    const repository = about?.one.wanted.repository
    const result = await options.report(
      {
        readAt,
        github: state,
        repositories:
          about === null || repository === undefined
            ? {}
            : { [repository]: about.state },
        events,
      },
      calls.signal,
    )
    if (stopped) return false
    if (!result.ok) {
      if (!hubFails) {
        log(
          `The hub took no report of the GitHub events (${result.reason}). Each event goes again after the next read.`,
        )
      }
      hubFails = true
      return !result.lost
    }
    if (hubFails) log("The hub takes the reports of the GitHub events again.")
    hubFails = false
    told = { state, at: now() }
    if (about !== null && repository !== undefined) {
      about.one.told = { state: about.state, at: readAt }
      const taken = new Set(result.taken)
      store.take(
        repository,
        events.map(({ key }) => key).filter((key) => taken.has(key)),
      )
    }
    return true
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
    let events: GitHubEvent[] = []
    if (found.state !== "no_access") {
      const watches = watchesOf(one.wanted, found.defaultBranch)
      const fresh = store.unseen(
        repository,
        watches,
        foundOf(watches, found, one.last?.pullRequests ?? null),
        readAt,
      )
      one.last = { pullRequests: found.pullRequests, newest: found.newest }
      events = found.events.filter(({ key }) => fresh.has(key))
      store.prune(
        repository,
        found.events.map(({ key }) => key),
      )
    }
    const state = readState()
    if (state === null) return
    // Now, when the next read would come too late for it.
    const late =
      one.told === null ||
      since(one.told.at) + paceOf(one) + EVENT_PACE.tick >= EVENT_PACE.report
    if (
      events.length === 0 &&
      !late &&
      one.told?.state === found.state &&
      told?.state === state
    ) {
      return
    }
    const about = { one, state: found.state }
    let at = 0
    do {
      const part = events.slice(at, at + GITHUB_REPORT_EVENTS_MAX)
      // A refused part holds back no other one. With no answer, the next
      // part would wait for its time limit too.
      if (!(await send(state, readAt, about, part))) return
      at += GITHUB_REPORT_EVENTS_MAX
    } while (at < events.length)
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

  /** Tells the hub the state of `gh`, when no read did it. */
  async function tellState(): Promise<void> {
    const state = readState()
    if (!wanted() || state === null) return
    const holds =
      told?.state === state &&
      since(told.at) + EVENT_PACE.tick < EVENT_PACE.report
    const waits = tried?.state === state && since(tried.at) < EVENT_PACE.read
    if (holds || waits) return
    await send(state, now(), null, [])
  }

  async function run(): Promise<void> {
    for (;;) {
      const next = nextDue()
      try {
        if (next !== null) await read(next)
        if (!stopped) await tellState()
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
    if (!wanted()) return round ?? Promise.resolve()
    round ??= run().finally(() => {
      round = null
    })
    return round
  }

  function follow(list: TriggerListValue) {
    if (list === null || list.length === 0) {
      if (timer !== null) clearInterval(timer)
      timer = null
    }
    // No hub: the list can come back, so nothing is forgotten.
    if (list === null) return
    const entries = new Map(list.map((entry) => [entry.repository, entry]))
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
        told: null,
      })
    }
    if (list.length === 0) {
      told = null
      tried = null
    }
    try {
      store.keep(
        new Map(list.map((one) => [one.repository, watchesOf(one, null)])),
      )
    } catch (error) {
      log(
        `The old watches of the GitHub events stay: ${error instanceof Error ? error.name : "unknown"}.`,
      )
    }
    if (list.length === 0) return
    timer ??= setInterval(() => void tick(), EVENT_PACE.tick)
    void tick()
  }

  const unfollow = triggers.onChange(follow)
  follow(triggers.current())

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
