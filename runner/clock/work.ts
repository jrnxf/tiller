// One piece of work of the clock: a transaction of the store, with what
// follows its commit.
import type { AutomationPush } from "../../shared/automations/push"
import type { AutomationRecord } from "../../shared/automations/record"
import type { Store } from "../store/store"

/**
 * What the owner should hear about an automation. The clock sends nothing.
 *
 * - missed: due times or events started no run, because it was too late.
 * - failed: a run failed, or could not start. `turn` is true when its turn
 *   failed, so its thread tells the owner too. A run that was refused leaves
 *   the thread as it was.
 * - asks: a run waits on an approval or an answer. `again` is true for each
 *   one after the first, one a day (automations spec 5.9).
 * - reminder: a reminder is due. `thread` is null when no thread gets its
 *   line. This one comes again until a listener took it (`Clock.onNews`), so
 *   the sender notes it by its `run`. `over` is true from 24h after the
 *   reminder fired, and once it fired again: nobody sends it, and the listener
 *   only says whether somebody saw it.
 * - reads_stopped: no GitHub event starts these automations until the owner
 *   signs in, or can read the repository (event triggers spec 5.11).
 */
export type AutomationNews = {
  /** The words for the lock screen, and the page that a tap opens. */
  push: AutomationPush
} & (
  | ({ automation: string } & (
      | { kind: "missed" }
      | {
          kind: "failed"
          run: string
          thread: string | null
          turn: boolean
        }
      | { kind: "asks"; run: string; thread: string; again: boolean }
      | {
          kind: "reminder"
          run: string
          thread: string | null
          over: boolean
          /** The words when it fired. Those of `push` can say how late it is. */
          bodyAtFire: string
        }
    ))
  | { kind: "reads_stopped"; automations: string[] }
)

/** The part of the store that the clock works with. */
export type ClockStore = Pick<
  Store,
  | "automationEvents"
  | "automationRuns"
  | "automations"
  | "eventReads"
  | "events"
  | "queue"
  | "receipt"
  | "runLog"
  | "thread"
  | "transact"
>

export type Work = {
  store: ClockStore
  /** The id of this runner. */
  runner: string
  now: Date
  /**
   * When the clock last started, or woke after a sleep of the machine. It
   * was away for a part of the wait of an older due time or event.
   */
  upSince: Date
  /** True while the core works on the command of a run. */
  isSending: (run: string) => boolean
  /** The automations that changed, or whose history did. */
  changed: string[]
  news: AutomationNews[]
  /**
   * The rows of the reminders that fired, or whose line ended. The clock reads
   * each row again after the commit, so one that was taken back tells nothing.
   */
  reminders: string[]
}

/**
 * Does a part of a work that can fail alone: a throw takes back its writes
 * and its news, and leaves the rest.
 */
export function part<T>(work: Work, does: () => T): T {
  const { changed, news, store } = work
  const before = [changed.length, news.length] as const
  try {
    return store.transact(does)
  } catch (error) {
    changed.length = before[0]
    news.length = before[1]
    throw error
  }
}

/** Tells the owner of an automation, unless the owner deleted it. */
export function tell(
  work: Work,
  automation: AutomationRecord | null,
  news: AutomationNews,
): void {
  if (automation !== null && automation.deletedAt === null) work.news.push(news)
}

/** The page of a thread. A route of web/src/router.tsx. */
export const threadUrl = (thread: string) => `/threads/${thread}`
