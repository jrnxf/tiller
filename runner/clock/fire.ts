// The fire of an automation (automations spec 5.3 and 5.5). One transaction
// holds the whole fire: the next due time, the checks, the row of the run and
// the command that starts it. So a due time fires once, also when the runner
// stops at any point.
//
// Due times that pass while the machine sleeps or the runner is off fold: the
// newest one can start a run, and the others are one missed row.
import { CATCH_UP_MS, LATE_AFTER_MS } from "../../shared/automations/late"
import { capSince, isCapReached } from "../../shared/automations/limits"
import { missedPush } from "../../shared/automations/push"
import { detailOf } from "../../shared/automations/text"
import { dueTimesUntil, nextDueTimes } from "../../shared/automations/trigger"
import { missedWords, tellFailed, trackRun } from "./track"
import { tell, type Work } from "./work"

import type { AutomationRecord } from "../../shared/automations/record"
import type {
  AutomationPassReason,
  AutomationRunBy,
  RunState,
} from "../../shared/automations/run"
import type { DueSlot } from "../store/automation-runs"
import type { Act, Fire } from "./act"

/** Fires an automation whose due time has come. */
export function fireDue(
  work: Work,
  automation: AutomationRecord,
  act: Act,
): void {
  fire(work, automation, "trigger", takeSlots(work, automation), act)
}

/**
 * Records a fire that threw, such as on a row that no rule expects. The
 * history says so, and the next due time stands, so the error of one due time
 * does not come back each minute.
 */
export function failDue(
  work: Work,
  automation: AutomationRecord,
  error: unknown,
): void {
  const slot = takeSlots(work, automation).at(-1)
  if (slot === undefined) return
  const run = crypto.randomUUID()
  work.store.automationRuns.add({
    id: run,
    automationId: automation.id,
    by: "trigger",
    slotKey: slot.key,
    dueAt: slot.at,
    outcome: "failed",
    reason: "fire_failed",
    detail: detailOf(error instanceof Error ? error.message : String(error)),
    endedAt: work.now,
  })
  tellFailed(work, automation, { run, thread: null, turn: false })
}

/** Sets the next due time, and gives the ones up to now that did not fire. */
function takeSlots(work: Work, automation: AutomationRecord): DueSlot[] {
  const { store, now } = work
  const { id, nextAt, trigger } = automation
  if (nextAt === null || nextAt > now) return []
  const [next] = nextDueTimes(trigger, now, 1)
  store.automations.set(
    id,
    next === undefined
      ? { state: "ended", nextAt: null }
      : { nextAt: new Date(next.at) },
  )
  work.changed.push(id)
  const slots = dueTimesUntil(trigger, nextAt, now).map(({ at, key }) => ({
    at: new Date(at),
    key,
  }))
  // The clock of the machine can go back over a due time that fired.
  return store.automationRuns.unfired(id, slots)
}

/**
 * The clock of the machine went back, so it was ahead before. Due times that
 * it passed then with no run are to come again. One that started a run
 * stays fired. `last` is the time of the last tick, which was ahead.
 *
 * A save or a resume from then moves back as far as the clock did. Else its
 * automation takes no event of GitHub until the clock comes to that time, and
 * a reminder of it that waits for the owner looks changed after its fire.
 */
export function stepBack(work: Work, last: Date): void {
  const { store, now, changed } = work
  const { automations, automationRuns } = store
  changed.push(...automations.moveBack(now, last.getTime() - now.getTime()))
  for (const row of automationRuns.passedAfter(now)) {
    const { id, automationId, dueAt } = row
    const automation = automations.get(automationId)
    changed.push(automationId)
    if (dueAt > now) {
      automationRuns.remove(id)
    } else {
      // The part of the row up to now did pass.
      const past =
        automation === null
          ? []
          : dueTimesUntil(automation.trigger, dueAt, now).filter(
              ({ at }) => at > dueAt.getTime(),
            )
      const last = past.at(-1)
      automationRuns.set(id, {
        dueTo: last === undefined ? null : new Date(last.at),
        count: Math.min(row.count, past.length + 1),
      })
    }
    // Its only due time passed then, and is to come now.
    if (automation?.state === "ended" && automation.deletedAt === null) {
      const [next] = nextDueTimes(automation.trigger, now, 1)
      if (next !== undefined) {
        const nextAt = new Date(next.at)
        automations.set(automationId, { state: "active", nextAt })
      }
    }
  }
  // A due time can be nearer than the stored one.
  for (const { id, nextAt, trigger } of automations.later(now)) {
    const [first] = nextDueTimes(trigger, now, 1)
    if (first === undefined || nextAt === null) continue
    const at = new Date(first.at)
    if (at >= nextAt) continue
    automations.set(id, { nextAt: at })
    changed.push(id)
  }
}

/**
 * Starts a run that the owner asked for now. The schedule stays as it is, so
 * a paused or an ended automation runs too.
 */
export function fireNow(
  work: Work,
  automation: AutomationRecord,
  act: Act,
): void {
  work.changed.push(automation.id)
  fire(work, automation, "owner", [{ at: work.now, key: null }], act)
}

function fire(
  work: Work,
  automation: AutomationRecord,
  by: AutomationRunBy,
  slots: readonly DueSlot[],
  act: Act,
): void {
  const newest = slots.at(-1)
  if (newest === undefined) return
  const { automationRuns } = work.store
  const automationId = automation.id
  const stop =
    automation.kind === "run" ? stopOf(work, automation, newest) : null
  if (stop?.outcome === "missed") {
    automationRuns.pass({ automationId, by, ...stop }, slots)
    return
  }
  // Each due time before the newest one is missed, whatever that one does.
  automationRuns.pass(
    { automationId, by, outcome: "missed", reason: "runner_away" },
    slots.slice(0, -1),
  )
  if (stop !== null) {
    automationRuns.pass({ automationId, by, ...stop }, [newest])
    return
  }
  startRun(
    work,
    automationId,
    { by, dueAt: newest.at, slotKey: newest.key },
    act,
  )
}

/** Why a due time starts no run. The first check that holds decides. */
function stopOf(
  work: Work,
  automation: AutomationRecord,
  { at }: DueSlot,
): { outcome: "skipped" | "missed"; reason: AutomationPassReason } | null {
  const state = openRun(work, automation.id)
  if (state === "waits") return { outcome: "skipped", reason: "waits_on_you" }
  if (state === "works") return { outcome: "skipped", reason: "still_working" }
  const late = work.now.getTime() - at.getTime()
  if (late >= CATCH_UP_MS) {
    tell(work, automation, {
      kind: "missed",
      automation: automation.id,
      push: missedPush(automation, missedWords(late)),
    })
    return { outcome: "missed", reason: "runner_away" }
  }
  return isCapped(work, automation, at)
    ? { outcome: "skipped", reason: "daily_cap" }
    : null
}

/** Where the open run of an automation is now, or null with none. */
export function openRun(work: Work, automation: string): RunState | null {
  const open = work.store.automationRuns.open(automation)
  return open === null ? null : trackRun(work, open.id)
}

/** Whether the runs of the day reached the limit at a due time. */
export function isCapped(
  { store, now }: Work,
  automation: AutomationRecord,
  dueAt: Date,
): boolean {
  // Up to now, not to the due time: a late one counts the runs since. A run
  // after now is from a clock that was ahead.
  const times = store.automationRuns.times(automation.id, capSince(dueAt), now)
  const { limits } = store.automations.settings()
  return isCapReached(automation, times, dueAt, limits)
}

/** Writes the row of a run with the command that starts it. */
export function startRun(
  work: Work,
  automationId: string,
  {
    by,
    slotKey,
    catchUp = false,
    ...due
  }: Pick<Fire, "dueAt" | "events"> & {
    by: AutomationRunBy
    slotKey: string | null
    catchUp?: boolean
  },
  act: Act,
): string {
  const { store, now } = work
  // The check of the last run can end it, and keep its note for this one.
  const automation = store.automations.get(automationId)
  if (automation === null) {
    throw new Error(`The automation ${automationId} has no row.`)
  }
  const run = crypto.randomUUID()
  const acted = act(work, { automation, run, ...due })
  const row = {
    id: run,
    automationId,
    by,
    slotKey,
    dueAt: due.dueAt,
    events: due.events?.list.length ?? null,
    eventWords: due.events?.words ?? null,
    catchUp,
  }
  if (acted.kind === "sends") {
    const { command } = acted
    store.automationRuns.add({ ...row, thread: command.thread, sends: command })
    return run
  }
  if (acted.kind === "reminds") {
    const { line, tells } = acted
    const late = now.getTime() - due.dueAt.getTime()
    store.automationRuns.add({
      ...row,
      outcome: "ran",
      startedAt: now,
      endedAt: now,
      lateMs: late > LATE_AFTER_MS ? late : null,
      thread: line?.thread ?? null,
      sends: line,
      tells,
    })
    // The ones that still wait hear that this one takes their place.
    const older = store.automationRuns
      .untold(automationId)
      .filter((one) => store.automationRuns.hasNewer(one))
    work.reminders.push(run, ...older.map(({ id }) => id))
    return run
  }
  store.automationRuns.add({
    ...row,
    outcome: "failed",
    reason: acted.code,
    detail: detailOf(acted.message),
    endedAt: now,
  })
  tellFailed(work, automation, { run, thread: null, turn: false })
  return run
}
