// What becomes of the GitHub events of an automation (event triggers spec 5.7
// and 5.8). An automation takes the events that its filter lets through, and
// they wait in the store until they start a run, or are too old for one. So a
// stop of the runner loses no event.
import { wantedBy } from "../../shared/automations/event-filter"
import { CATCH_UP_MS } from "../../shared/automations/late"
import { missedPush } from "../../shared/automations/push"
import {
  isCatchUp,
  isOver,
  isTooOld,
  MISSED_WORDS,
  missedReason,
} from "../../shared/automations/waiting-events"
import { eventWordsOf } from "../store/automation-runs"
import { isCapped, openRun, startRun } from "./fire"
import { part, tell, type Work } from "./work"

import type { GitHubEvent } from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "../../shared/automations/record"
import type {
  AutomationPassReason,
  RunState,
} from "../../shared/automations/run"
import type { TakenEvent } from "../store/automation-events"
import type { Act } from "./act"

/**
 * Gives events to each automation that wants them, and starts at most one run
 * of each. An error of one automation does not hold up the others: `failed`
 * has the keys that it wanted, so the caller hands them in again. The
 * automations that took them then take nothing twice.
 */
export function takeEvents(
  work: Work,
  events: readonly GitHubEvent[],
  act: Act,
): { failed: Set<string>; errors: unknown[] } {
  const { store, now } = work
  const failed = new Set<string>()
  const errors: unknown[] = []
  for (const automation of store.automations.onEvents()) {
    const wanted = wantedBy(automation, events)
    if (wanted.length === 0) continue
    try {
      part(work, () => {
        const claimed = store.automationEvents.claim(automation.id, wanted, now)
        if (claimed > 0) settleEvents(work, automation.id, act)
      })
    } catch (error) {
      errors.push(error)
      for (const { key } of wanted) failed.add(key)
    }
  }
  return { failed, errors }
}

/** Settles the events of an automation that wait. */
export function settleEvents(work: Work, id: string, act: Act): void {
  const { store, now } = work
  const automation = store.automations.get(id)
  // The events of a deleted one wait for a restore.
  if (automation === null || automation.deletedAt !== null) return
  const waiting = store.automationEvents.waiting(id)
  if (waiting.length === 0) return
  const skip = (reason: AutomationPassReason, events: TakenEvent[]) =>
    store.automationRuns.passEvents(
      { automationId: id, outcome: "skipped", reason },
      events,
    )

  const over = waiting.filter((event) => isOver(automation, event))
  skip("changed", over)
  const kept = waiting.filter((event) => !over.includes(event))

  const state = openRun(work, id)
  const old = kept.filter((event) => isTooOld(event, now))
  // With "ended", they waited behind a run that this read found to be over.
  miss(work, automation, old, state === "ended" ? "works" : (state ?? "ended"))
  if (over.length + old.length > 0) work.changed.push(id)

  const fresh = kept.filter((event) => !isTooOld(event, now))
  const [first] = fresh
  if (first === undefined) return
  if (automation.kind === "run") {
    // The end of that run, or the next tick, settles these again.
    if (state === "works" || state === "waits") return
    if (isCapped(work, automation, now)) {
      skip("daily_cap", fresh)
      work.changed.push(id)
      return
    }
  }

  const reported = fresh.map(({ reportedAt }) => reportedAt.getTime())
  const run = startRun(
    work,
    id,
    {
      by: "trigger",
      dueAt: now,
      // One more guard: an event starts one run at most.
      slotKey: first.key,
      events: {
        list: fresh.map(({ event }) => event),
        readAt: new Date(Math.max(...reported)),
        words: eventWordsOf(fresh) ?? "",
      },
      catchUp: isCatchUp(fresh),
    },
    act,
  )
  store.automationEvents.settle(id, fresh, { run, state: "sent" })
  work.changed.push(id)
}

/**
 * Moves events that are too old to missed rows, and tells the owner once.
 * Events that get too old one after the other, behind one long run, join one
 * row: only the first of them tells, and then one each 12h at most.
 */
function miss(
  work: Work,
  automation: AutomationRecord,
  old: readonly TakenEvent[],
  state: RunState,
): void {
  const { upSince, store } = work
  const automationId = automation.id
  // The shared reasons tell the clock from the runner. Here both are one.
  const reasonOf = (event: TakenEvent) => {
    const reason = missedReason(event, state, upSince)
    return reason === "hub_away" ? "runner_away" : reason
  }
  let told = false
  for (const reason of new Set(old.map(reasonOf))) {
    const events = old.filter((event) => reasonOf(event) === reason)
    if (reason === "changed") {
      store.automationRuns.passEvents(
        { automationId, outcome: "skipped", reason },
        events,
      )
      continue
    }
    const detail = MISSED_WORDS[reason]
    const before = store.automationRuns.passEvents(
      { automationId, outcome: "missed", reason, detail },
      events,
    )
    const [first] = events
    const isJoined =
      before !== null &&
      first !== undefined &&
      first.at.getTime() - before.getTime() < CATCH_UP_MS
    if (isJoined || told) continue
    told = true
    tell(work, automation, {
      kind: "missed",
      automation: automationId,
      push: missedPush(
        automation,
        `${eventWordsOf(old) ?? "An event"}. ${detail}`,
      ),
    })
  }
}
