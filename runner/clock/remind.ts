// The push of a reminder on its way to a listener. The row of the reminder
// holds it (`tells`) until a listener took it, so a stop of the runner at any
// point loses none.
import { automationUrl } from "../../shared/automations/push"
import { reminderPush } from "../../shared/automations/reminder"
import { PUSH_MAX_AGE_MS } from "../../shared/notify/thread-push"
import { threadUrl, type AutomationNews, type Work } from "./work"

import type { AutomationRunRow } from "../store/automation-runs"
import type { ClockStore } from "./work"

/**
 * What a listener of the clock did with its news. Nothing: it took it.
 * `nobody`: it took it, and no device gets a push.
 */
export type Taken = void | "nobody"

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
  return {
    kind: "reminder",
    automation: automationId,
    run: id,
    thread,
    over: now.getTime() - (startedAt ?? dueAt).getTime() >= PUSH_MAX_AGE_MS,
    push: reminderPush({
      ...tells,
      events: eventWords === null ? undefined : { words: eventWords },
      dueAt,
      now,
      url: thread === null ? automationUrl(automationId) : threadUrl(thread),
    }),
  }
}

/**
 * A listener took the push of a reminder, so it comes no more. When no device
 * gets it, the end of the reminder waits for its line: the push comes again
 * once the line landed or was refused.
 */
export function takeReminder(work: Work, id: string, taken: Taken): void {
  const { automationRuns } = work.store
  const row = automationRuns.get(id)
  if (row === null) return
  if (taken === "nobody" && row.sends !== null) return
  automationRuns.set(id, { tells: null })
  if (taken !== "nobody" || row.thread !== null) return
  // It reached nobody, so the history must not say that it was sent.
  automationRuns.set(id, {
    outcome: "failed",
    reason: "push_not_set_up",
    detail:
      "No device got a push from this computer, so nobody saw the reminder.",
  })
  work.changed.push(row.automationId)
}
