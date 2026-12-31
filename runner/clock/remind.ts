// The push of a reminder on its way to a listener. The row of the reminder
// holds it (`tells`) until somebody saw it, for at most 24h. So a stop of the
// runner at any point loses none. Only the newest fire at a time waits: an
// app that opens shows one alert, not one for each fire (as the runs, spec 5.5).
import { automationUrl } from "../../shared/automations/push"
import { reminderPush } from "../../shared/automations/reminder"
import { PUSH_MAX_AGE_MS } from "../../shared/notify/thread-push"
import { threadUrl, type AutomationNews, type Work } from "./work"

import type { AutomationRunRow } from "../store/automation-runs"
import type { ClockStore } from "./work"

/**
 * What a listener of the clock did with its news. Nothing: it took it.
 * `nobody`: nobody saw it yet, and it comes again. `again`: somebody saw it,
 * and it comes again for a device that missed it.
 */
export type Taken = void | "nobody" | "again"

/** The end of a reminder that reached nobody. It must not say "sent". */
const UNSEEN = {
  outcome: "failed",
  reason: "push_not_set_up",
  detail: "No open app and no phone showed it, so nobody saw the reminder.",
} as const

/**
 * The news of a reminder that nobody took yet, or null. The words are those of
 * the due time, and the late mark is that of now. Its 24h start when it fired:
 * a reminder of a computer that was off for days still comes once.
 */
export function reminderNews(
  store: ClockStore,
  {
    automationId,
    dueAt,
    eventWords,
    id,
    startedAt,
    tells,
    ...row
  }: AutomationRunRow,
  now: Date,
): AutomationNews | null {
  if (tells === null) return null
  const thread =
    row.thread !== null && store.thread(row.thread) !== null ? row.thread : null
  const at = startedAt ?? dueAt
  const words = {
    ...tells,
    events: eventWords === null ? undefined : { words: eventWords },
    dueAt,
    url: thread === null ? automationUrl(automationId) : threadUrl(thread),
  }
  return {
    kind: "reminder",
    automation: automationId,
    run: id,
    thread,
    over:
      now.getTime() - at.getTime() >= PUSH_MAX_AGE_MS ||
      store.automationRuns.hasNewer({ id, automationId, events: row.events }),
    push: reminderPush({ ...words, now }),
    bodyAtFire: reminderPush({ ...words, now: at }).body,
  }
}

/**
 * Writes what became of a reminder. One that somebody saw comes again only for
 * a device that missed it. One that nobody saw fails in the history, and stays
 * in its row for its 24h: an app that opens later, or a phone that pairs,
 * still gets it, and the history then says so.
 *
 * The end of one that nobody saw waits for its line, so the history names the
 * thread only when the line is there.
 */
export function takeReminder(
  work: Work,
  id: string,
  taken: Taken,
  over: boolean,
): void {
  const { automationRuns } = work.store
  const row = automationRuns.get(id)
  if (row === null) return
  const unseen = row.reason === UNSEEN.reason
  if (taken === "nobody" && row.sends !== null) return
  // It can have fired again while the listener had this one.
  if (taken === undefined || over || automationRuns.hasNewer(row)) {
    automationRuns.set(id, { tells: null })
  }
  if (unseen === (taken === "nobody")) return
  automationRuns.set(
    id,
    unseen ? { outcome: "ran", reason: null, detail: null } : UNSEEN,
  )
  work.changed.push(row.automationId)
}

/** A reminder that fired, for a push of it that waits (`Clock.reminded`). */
export type Reminded = { at: Date; line: number | null }

export function reminded(store: ClockStore, run: string): Reminded | null {
  const row = store.automationRuns.get(run)
  const automation = row && store.automations.get(row.automationId)
  if (row === null || automation === null) return null
  const at = row.startedAt ?? row.dueAt
  if (
    automation.deletedAt !== null ||
    automation.updatedAt > at ||
    store.automationRuns.hasNewer(row) ||
    // The owner deleted the thread since: a fire names one that is there.
    (row.thread !== null && store.thread(row.thread) === null)
  ) {
    return null
  }
  const receipt = row.thread === null ? null : store.receipt(row.thread, run)
  const line = receipt?.state === "accepted" ? receipt.seq : undefined
  return { at, line: line ?? null }
}

/** The owner deleted the automation, so its reminder goes to nobody. */
export function dropReminder({ store }: Work, id: string): void {
  store.automationRuns.set(id, { tells: null })
}
