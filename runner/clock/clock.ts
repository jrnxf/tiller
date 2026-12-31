// The clock of the automations (no server spec 5.8 and 5.9). It starts the
// runs of this runner at their due times and on GitHub events, and follows
// each run to its end.
//
// Due times are rows of the store, and one tick each minute compares them
// with now. So a sleep of the machine, a clock that steps and a restart are
// one case: a later tick finds what is due.
//
// A step of the clock is one transaction. It writes the row of a run with the
// command that starts it, and the send comes after the commit. The row keeps
// the command until the core took it, and the core does a command once. So a
// stop at any point starts each run once. The push of a reminder stays in its
// row in the same way, until a listener took it (./remind.ts).
import { act } from "./act"
import { makeClockApi, type ClockApi } from "./api"
import { settleEvents, takeEvents } from "./events"
import { failDue, fireDue, stepBack } from "./fire"
import { takeRead, wantedReads, type GitHubRead } from "./reads"
import {
  dropReminder,
  reminded,
  type Reminded,
  reminderNews,
  takeReminder,
  type Taken,
} from "./remind"
import { giveUp, isTooLate, takeSend, trackRun } from "./track"

import type {
  Command,
  GitHubEvent,
  GitHubTriggers,
  Receipt,
} from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "../../shared/automations/record"
import type { AutomationRunRow } from "../store/automation-runs"
import type { AutomationNews, ClockStore, Work } from "./work"

export type { ClockAnswer, ClockApi } from "./api"
export type { GitHubRead } from "./reads"
export type { Taken } from "./remind"
export type { AutomationNews } from "./work"

export type Clock = {
  /** The automations of this runner, for its paths and its tools. */
  readonly api: ClockApi
  /**
   * What the active automations want read on GitHub. A change of it comes
   * with a call of `onChange`.
   */
  wanted(): GitHubTriggers[]
  /**
   * Keeps how a read of GitHub went, for the state that an automation shows.
   * The first one that says that the reads stopped gives news.
   */
  read(read: GitHubRead): void
  /**
   * Takes the new events of a read of GitHub. One transaction keeps their
   * keys as seen and writes the runs that they start, so a crash loses no
   * event and starts none twice. `taken` has the keys that are seen now. Hand
   * in the others again at the next read.
   */
  take(repository: string, events: readonly GitHubEvent[]): { taken: string[] }
  /**
   * Calls the listener after each change of an automation or its history,
   * with its id, or with null for the settings. Returns the stop.
   */
  onChange(listener: (automation: string | null) => void): () => void
  /**
   * Calls the listener with what the owner should hear, after the commit.
   *
   * News comes once: a crash right then loses it, and the history still says
   * it. Only a `reminder` stays in the store until the listener took it, so
   * return a promise that settles when the push is out. A throw or a rejection
   * gives the same reminder again at the next tick, and a stop before the
   * promise settles gives it again at the next start. So claim its `run`
   * before you send, and send nothing for a `run` that has a claim.
   *
   * A reminder that reached nobody also comes again at each tick, until its
   * 24h are over.
   *
   * With no listener, a reminder waits for the first one. `reaches` says
   * whether the listener could show a reminder to the owner now.
   */
  onNews(listener: NewsListener, reaches?: () => boolean): () => void
  /**
   * When a reminder fired, and the `seq` of its line in the thread, or null
   * before it is there. Null when it is no news now: the owner changed, paused
   * or deleted the automation or its thread since, or it fired again.
   */
  reminded(run: string): Reminded | null
  /** Whether a reminder that is due now could reach the owner. */
  reaches(): boolean
  /**
   * Gives each reminder that a device still misses again now: a new way opened,
   * or the wait of `run` is over.
   */
  tellAgain(run?: string): void
  /** Does what is due now. The timer calls it each minute. */
  tick(): void
  stop(): void
}

export type NewsListener = (news: AutomationNews) => Taken | Promise<Taken>

/** The part of the runner that the clock works through. */
export type ClockCore = {
  command(command: Command): Promise<Receipt>
  /** Calls the listener with each thread that changed. */
  watch(listener: (thread: string) => void): () => void
  /** Settles when the core takes commands. */
  ready: Promise<unknown>
}

type SentCommand = NonNullable<AutomationRunRow["sends"]>

const TICK_MS = 60_000

/** With a longer gap between two ticks, the machine slept. */
const AWAY_MS = 2 * TICK_MS

/** A thread that works changes many times a second. One check reads all. */
const CHECK_MS = 100

/** So many sends with no answer of the core make a run failed. */
const SEND_TRIES = 5

/**
 * The id of the command that takes a thread out of the archive for a run. It
 * follows from the id of the run, so a second send does it once.
 */
const unarchiveId = (run: string) =>
  Bun.randomUUIDv5(run, "c4cf2ab6-04b6-4a83-9d6e-5f0d6d1f8c1e")

export function startClock({
  store,
  runner,
  core,
  now: time,
}: {
  store: ClockStore
  /** The id of this runner. */
  runner: string
  core: ClockCore
  now: () => number
}): Clock {
  const changes = new Set<(automation: string | null) => void>()
  /** Each listener, with whether it can reach the owner. */
  const listeners = new Map<NewsListener, () => boolean>()
  /** The reminders whose push a listener has now. */
  const telling = new Set<string>()
  /** The runs whose command the core works on. */
  const sending = new Set<string>()
  /** How many sends of a run got no answer. */
  const tries = new Map<string, number>()
  /** The threads that changed since the last check. */
  const changed = new Set<string>()
  let checkTimer: ReturnType<typeof setTimeout> | null = null
  let tickTimer: ReturnType<typeof setTimeout> | null = null
  let unwatch: (() => void) | null = null
  let upSince = new Date(time())
  let started = false
  let stopped = false

  /** One transaction, then what it changed. */
  function step<T>(does: (work: Work) => T): T {
    const work: Work = {
      store,
      runner,
      now: new Date(time()),
      upSince,
      isSending: (run) => sending.has(run),
      changed: [],
      news: [],
      reminders: [],
    }
    const value = store.transact(() => does(work))
    for (const id of new Set(work.changed)) emit(changes, id)
    for (const news of work.news) void tell(news)
    for (const id of work.reminders) remind(store.automationRuns.get(id))
    pump(false)
    return value
  }

  /** A step that must not hold up the others. */
  function attempt(what: string, does: (work: Work) => void): void {
    try {
      step(does)
    } catch (error) {
      console.error(`${what} failed.`, error)
    }
  }

  /** Gives news to each listener. False when one of them did not take it. */
  async function tell(news: AutomationNews): Promise<Taken | false> {
    const answers = await Promise.allSettled(
      // Async, so a throw of one does not stop the others.
      [...listeners.keys()].map(async (listener) => listener(news)),
    )
    let taken: Taken | false = undefined
    for (const answer of answers) {
      if (answer.status === "rejected") {
        console.error("A listener of the automations failed.", answer.reason)
        taken = false
      } else if (answer.value === "nobody" && taken !== false) {
        taken = "nobody"
      } else if (answer.value === "again" && taken === undefined) {
        taken = "again"
      }
    }
    return taken
  }

  /** Gives the push of a reminder to the listeners, unless one has it now. */
  function remind(row: AutomationRunRow | null): void {
    if (row === null || stopped || listeners.size === 0) return
    const { id, automationId } = row
    if (telling.has(id)) return
    const automation = store.automations.get(automationId)
    const news = reminderNews(store, row, new Date(time()))
    if (news === null) return
    const end = (does: (work: Work) => void) =>
      attempt(`The end of the push of the reminder ${id}`, does)
    // The owner deleted it since.
    if (automation === null || automation.deletedAt !== null) {
      end((work) => dropReminder(work, id))
      return
    }
    const over = news.kind === "reminder" && news.over
    telling.add(id)
    void tell(news).then((taken) => {
      telling.delete(id)
      if (stopped || taken === false) return
      end((work) => takeReminder(work, id, taken, over))
    })
  }

  function tellAgain(run?: string): void {
    if (!started || stopped) return
    for (const row of store.automationRuns.untold()) {
      if (run === undefined || row.id === run) remind(row)
    }
  }

  function settle(automation: string): void {
    attempt(`The events of the automation ${automation}`, (work) =>
      settleEvents(work, automation, act),
    )
  }

  function track({ id, automationId }: AutomationRunRow, receipt?: Receipt) {
    let ended = false
    attempt(`The check of the run ${id}`, (work) => {
      ended = trackRun(work, id, receipt) === "ended"
    })
    // The events that came during the run waited for its end.
    if (ended) settle(automationId)
  }

  /** Sends each command that the core does not have. */
  function pump(again: boolean): void {
    if (!started || stopped) return
    for (const row of store.automationRuns.unsent()) {
      const { id, sends } = row
      if (sends === null || sending.has(id)) continue
      // The next check of the run ends it as missed.
      if (isTooLate(row, new Date(time()))) continue
      // A send that got no answer waits for the next tick.
      if (!again && tries.has(id)) continue
      sending.add(id)
      void send(row, sends)
    }
  }

  async function send(row: AutomationRunRow, command: SentCommand) {
    const { id } = row
    let receipt: Receipt | undefined
    let failure: unknown
    try {
      const { thread } = command
      if (
        command.type === "message.send" &&
        store.thread(thread)?.archived === true
      ) {
        // The message goes too when the thread stays in the archive.
        await core.command({
          type: "thread.update",
          id: unarchiveId(id),
          thread,
          archived: false,
        })
      }
      if (stopped) return
      receipt = await core.command(command)
    } catch (error) {
      failure = error
    } finally {
      sending.delete(id)
    }
    if (stopped) return
    if (receipt !== undefined) {
      tries.delete(id)
      track(row, receipt)
      return
    }
    // The core can have done the command and failed after. Then its receipt
    // is in the store.
    const count = (tries.get(id) ?? 0) + 1
    tries.set(id, count)
    console.error(`The run ${id} got no answer to its start.`, failure)
    if (count >= SEND_TRIES && store.receipt(command.thread, id) === null) {
      attempt(`The end of the run ${id}`, (work) => {
        giveUp(work, row)
      })
      tries.delete(id)
      settle(row.automationId)
      return
    }
    track(row)
  }

  /** Reads the runs of the threads that changed. */
  function check(): void {
    checkTimer = null
    if (stopped) return
    const threads = new Set(changed)
    changed.clear()
    try {
      for (const row of store.automationRuns.allOpen()) {
        if (row.thread !== null && threads.has(row.thread)) track(row)
      }
    } catch (error) {
      console.error("The check of the runs failed.", error)
    }
  }

  function seen(thread: string): void {
    if (stopped) return
    changed.add(thread)
    if (checkTimer !== null) return
    checkTimer = setTimeout(check, CHECK_MS)
    checkTimer.unref()
  }

  /** Compares the last tick with now. */
  function readTime(work: Work): void {
    const { now } = work
    const { automations } = store
    const last = automations.lastTick()
    const gap = last === null ? Infinity : now.getTime() - last.getTime()
    if (gap < 0 || gap > AWAY_MS) upSince = now
    if (last !== null && gap < 0) stepBack(work, last)
    automations.ticked(now)
  }

  /**
   * A read of GitHub can come before the first tick of a clock that went
   * back. Its events and its news need the right times of the automations.
   */
  function checkTime(): void {
    const last = store.automations.lastTick()
    if (last === null || last.getTime() <= time()) return
    attempt("The step back of the clock", readTime)
  }

  function fire(id: string): void {
    // A listener of the step before can have changed the row.
    const withRow = (does: (work: Work, row: AutomationRecord) => void) =>
      step((work) => {
        const row = store.automations.get(id)
        if (row !== null) does(work, row)
      })
    try {
      withRow((work, row) => fireDue(work, row, act))
    } catch (error) {
      console.error(`The fire of the automation ${id} failed.`, error)
      try {
        withRow((work, row) => failDue(work, row, error))
      } catch (second) {
        // The next tick tries the fire again.
        console.error(`The fire of ${id} has no row.`, second)
      }
    }
  }

  function tick(): void {
    if (stopped) return
    attempt("The tick of the automations", readTime)
    // The runs first: an end leaves its note for the next one, and a due time
    // is skipped only behind a run that still goes on.
    for (const row of store.automationRuns.allOpen()) track(row)
    for (const { id } of store.automations.due(new Date(time()))) fire(id)
    for (const automation of store.automationEvents.waiters()) {
      settle(automation)
    }
    for (const row of store.automationRuns.untold()) remind(row)
    pump(true)
  }

  function arm(): void {
    if (stopped) return
    // At the start of a minute, as the due times are.
    tickTimer = setTimeout(
      () => {
        try {
          tick()
        } catch (error) {
          console.error("The tick of the automations failed.", error)
        }
        arm()
      },
      TICK_MS - (time() % TICK_MS),
    )
    tickTimer.unref()
  }

  // Before the core takes a command: a delete of a thread takes its receipts
  // too, and a run that started must not start again after it.
  step((work) => {
    for (const row of store.automationRuns.unsent()) {
      if (row.sends === null) continue
      const receipt = store.receipt(row.sends.thread, row.id)
      if (receipt?.state === "accepted") takeSend(work, row)
    }
  })

  function start(): void {
    if (stopped) return
    started = true
    unwatch = core.watch(seen)
    try {
      tick()
    } catch (error) {
      console.error("The first tick of the automations failed.", error)
    }
    arm()
  }
  // A thread that did not open must not stop the clock.
  void core.ready.then(start, start)

  return {
    api: makeClockApi({
      store,
      runner,
      step,
      settle,
      isStopped: () => stopped,
      settingsChanged: () => emit(changes, null),
      now: () => new Date(time()),
    }),
    wanted: () => wantedReads(store),
    read(read) {
      if (stopped) return
      checkTime()
      step((work) => takeRead(work, read))
    },
    take(repository, events) {
      if (stopped || events.length === 0) return { taken: [] }
      checkTime()
      return step((work) => {
        const { failed, errors } = takeEvents(work, events, act)
        for (const error of errors) {
          console.error("An automation did not take its events.", error)
        }
        const taken = events
          .map(({ key }) => key)
          .filter((key) => !failed.has(key))
        store.events.take(repository, taken)
        return { taken }
      })
    },
    onChange: (listener) => listen(changes, listener),
    onNews(listener, reaches = () => false) {
      listeners.set(listener, reaches)
      // The ones that no listener was there for.
      tellAgain()
      return () => {
        listeners.delete(listener)
      }
    },
    reminded: (run) => reminded(store, run),
    reaches: () => [...listeners.values()].some((reaches) => reaches()),
    tellAgain,
    tick,
    stop() {
      stopped = true
      if (tickTimer !== null) clearTimeout(tickTimer)
      if (checkTimer !== null) clearTimeout(checkTimer)
      unwatch?.()
      changes.clear()
      listeners.clear()
    },
  }
}

function emit<T>(listeners: ReadonlySet<(value: T) => void>, value: T): void {
  for (const listener of listeners) {
    try {
      listener(value)
    } catch (error) {
      console.error("A listener of the automations failed.", error)
    }
  }
}

/** Adds a listener, and returns its stop. */
function listen<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
