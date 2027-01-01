// The alert events of the thread list (desktop shell spec 5.18, issue 12):
// a thread starts to need you, or a turn ends (`running` to `idle`, or to
// `failed` for a thread that does not need you, as a snoozed one, or for a
// thread that waited for you and then failed). The core gives the events
// from one snapshot to the next. The window decides whether each one alerts
// (it knows the focus and the open thread), and the Dock badge reads
// `needsYouOf`. Pure: no DOM, no Electron, no clock.
import { ownerOf, REST_WORDS, restOf } from "../owner-label"
import { ownerInputOf, seenSeqOf } from "./needs-you"
import { titleOf } from "./search"

import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"
import type { ThreadListSnapshot } from "./store"

export type ThreadAlert = {
  /** `needs-you`: the thread starts to need you. `turn-end`: a turn ended. */
  kind: "needs-you" | "turn-end"
  thread: string
  title: string
  /** The one line under the title: "Wants to push to main", "Failed", or a word of `REST_WORDS`. */
  line: string
}

/** The needs-you count and the first threads of the set, for the Dock. */
export type NeedsYouSummary = {
  count: number
  /** At most `NEEDS_YOU_THREADS`, newest first. */
  threads: { id: string; title: string }[]
}

/** How many threads the Dock menu and the menu bar item list (spec 5.1). */
export const NEEDS_YOU_THREADS = 5

/** The count and the newest threads that need you, from a snapshot. */
export function needsYouOf(snapshot: ThreadListSnapshot): NeedsYouSummary {
  const threads = snapshot.threads
    .filter((thread) => snapshot.needsYou.has(thread.summary.id))
    .slice(0, NEEDS_YOU_THREADS)
    .map(({ summary }) => ({ id: summary.id, title: titleOf(summary) }))
  return { count: snapshot.counts.needYou, threads }
}

/**
 * The line of a thread that starts to need you: the text of the owner label
 * (the question of an approval, as "Wants to push to main"), or "Failed"
 * for a failed turn, seen or not.
 */
export function needsYouLine(
  snapshot: ThreadListSnapshot,
  thread: ListThread,
): string {
  const { summary } = thread
  const owner = ownerOf(
    ownerInputOf(summary, {
      seenSeq: seenSeqOf(summary, snapshot.marks),
      openCard: snapshot.openCards.get(summary.id) ?? null,
      now: snapshot.now,
    }),
  )
  return owner.case === "failed" ||
    owner.case === "failed-unseen" ||
    owner.case === "failed-check-unseen"
    ? "Failed"
    : owner.text
}

type Seen = {
  state: string
  needsYou: boolean
  seq: number
  /**
   * The turn of the last end that is no news: the end at the last rest, or an
   * end from before the state that the app saw first.
   */
  rested: string | null
}

/** The turn of an end from before the state of a thread that is new here. */
function endBefore({ lastResult, stateSince }: ThreadRow): string | null {
  if (lastResult == null || stateSince === undefined) return null
  return lastResult.at < stateSince ? lastResult.turn : null
}

/**
 * Whether a thread rests again at an end from before its last turn. That turn
 * opened only for the card of a sub-agent, so the end is no new one.
 */
function isOldEnd(before: Seen | undefined, { lastResult }: ThreadRow) {
  if (before?.state !== "running" && before?.state !== "waiting") return false
  if (lastResult == null || lastResult.turn === null) return false
  return lastResult.turn === before.rested
}

/**
 * Gives the alert events of each new snapshot. Each change alerts once: a
 * thread that stays in the set, or a reconnect that replays the same
 * summaries, gives no event. The threads of a source give no event until
 * that source has read its list once, so the threads that already wait at
 * the start of the app do not alert. A thread that turns `failed` from
 * `idle` with no new entry (a runner update) does not alert either. A thread
 * that turns `failed` from `waiting` alerts "Failed" once, with or without a
 * new `seq`. An end that alerted before the card of a sub-agent does not
 * alert again after it.
 */
export function makeAlertWatch(): (
  snapshot: ThreadListSnapshot,
) => ThreadAlert[] {
  let seen = new Map<string, Seen>()
  let loaded = new Set<string>()

  return (snapshot) => {
    const events: ThreadAlert[] = []
    const next = new Map<string, Seen>()
    for (const thread of snapshot.threads) {
      const { summary } = thread
      const before = seen.get(summary.id)
      const rests = summary.state === "idle" || summary.state === "failed"
      const now: Seen = {
        state: summary.state,
        needsYou: snapshot.needsYou.has(summary.id),
        seq: summary.seq,
        // What ended before the list of the source loaded is no news.
        rested: rests
          ? (summary.lastResult?.turn ?? null)
          : before === undefined || !loaded.has(thread.source)
            ? endBefore(summary)
            : before.rested,
      }
      next.set(summary.id, now)
      if (!loaded.has(thread.source)) continue
      if (rests && isOldEnd(before, summary)) continue
      const title = titleOf(summary)
      // `idle` to `failed` with the same `seq` is no new event: a runner
      // update reads its old log by the rule of `failed`. The thread joins
      // the set and the Dock count with no alert.
      const oldFailure =
        before?.state === "idle" &&
        now.state === "failed" &&
        before.seq === now.seq
      if (now.needsYou && before?.needsYou !== true && !oldFailure) {
        events.push({
          kind: "needs-you",
          thread: summary.id,
          title,
          line: needsYouLine(snapshot, thread),
        })
      } else if (
        // A run of an automation with nothing to report tells nobody.
        (before?.state === "running" &&
          ((now.state === "idle" && summary.lastResult?.quiet !== true) ||
            now.state === "failed")) ||
        // The thread waited for you, so it was in the set already: no new
        // "needs you". The failure is the news. It needs no new `seq`.
        (before?.state === "waiting" && now.state === "failed")
      ) {
        events.push({
          kind: "turn-end",
          thread: summary.id,
          title,
          line:
            now.state === "failed"
              ? "Failed"
              : REST_WORDS[restOf(summary, snapshot.now)],
        })
      }
    }
    seen = next
    loaded = new Set(
      snapshot.sources
        // The rows of the saved copy are old news: what changed while the
        // page was closed gives no alert when the source answers.
        .filter((source) => source.loaded && !source.saved)
        .map((source) => source.config.key),
    )
    return events
  }
}
