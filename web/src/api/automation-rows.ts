// The list of the Automations page as plain data (automations spec 5.15):
// the order of the rows, and what each one says of its state.
import { openRun, waitingRun } from "./automation-view"
import {
  ageWords,
  hasTimes,
  nextTimes,
  ownZone,
  whenWords,
  zoneOf,
} from "./receipt-view"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

/** What the right side of a row says. */
export type RowState =
  /** A run waits on the owner. `thread` holds the question. */
  | { kind: "waits"; age: string; thread: string | null }
  | { kind: "starting" }
  | { kind: "working" }
  /** The next due time: "in 2d". */
  | { kind: "next"; text: string }
  /** It has no next time: a GitHub event starts it. */
  | { kind: "event" }
  | { kind: "paused" }
  | { kind: "ended" }

export type AutomationRow = {
  automation: Automation
  state: RowState
  /** The rule in words. It names its zone when that is not the device's. */
  when: string
  /** The question of the run that waits, in words. */
  ask: string | null
  /** "16h", when the last run failed. */
  failedAge: string | null
}

function stateOf(automation: Automation, now: number): RowState {
  const wait = waitingRun(automation)
  if (wait !== null) {
    return {
      kind: "waits",
      age: ageWords(now - (wait.waitsSince ?? now)),
      thread: wait.thread,
    }
  }
  const run = openRun(automation)
  if (run !== null && run.startedAt !== null) return { kind: "working" }
  // A Mac that is offline can hold a run for hours. A pause must show then.
  if (run !== null && automation.state === "active") return { kind: "starting" }
  if (automation.state !== "active") return { kind: automation.state }
  if (!hasTimes(automation)) return { kind: "event" }
  const next = nextTimes(automation.next, zoneOf(automation), now)
  return { kind: "next", text: next?.until ?? "Now" }
}

export function rowOf(
  automation: Automation,
  now: number,
  deviceZone = ownZone(),
): AutomationRow {
  const run = automation.lastRun
  const state = stateOf(automation, now)
  return {
    automation,
    state,
    when:
      zoneOf(automation) === deviceZone
        ? whenWords(automation)
        : automation.words,
    ask:
      state.kind === "waits"
        ? (run?.detail ?? "It has a question for you.")
        : null,
    failedAge:
      run !== null && run.outcome === "failed"
        ? ageWords(now - (run.endedAt ?? run.dueAt))
        : null,
  }
}

/** The label of the act that starts one now. A reminder sends an alert. */
export const runLabel = ({ kind }: Automation): string =>
  kind === "reminder" ? "Send now" : "Run now"

/** Why that act starts nothing now, or null when it works. */
export function runOff(automation: Automation): string | null {
  if (waitingRun(automation) !== null) {
    return "No new run starts while one waits on you."
  }
  const run = openRun(automation)
  if (run === null) return null
  if (run.startedAt !== null) return "A run works now."
  return automation.kind === "reminder"
    ? "An alert is on its way."
    : "A run is on its way to its machine."
}

/** The place of a row in the list: the smaller one is higher. */
function rankOf({ automation, state, failedAge }: AutomationRow): number {
  if (state.kind === "waits") return 0
  if (automation.state === "ended") return 5
  if (automation.state === "paused") return 4
  if (failedAge !== null) return 1
  return automation.kind === "run" ? 2 : 3
}

/**
 * The rows, with each one that waits on the owner first, and the oldest wait
 * on top. Inside a group the newest automation leads. The order does not
 * follow the next time, so no row moves while the owner reads.
 */
export function automationRows(
  automations: readonly Automation[],
  now: number,
): AutomationRow[] {
  const waitSince = ({ automation }: AutomationRow) =>
    automation.lastRun?.waitsSince ?? 0
  return automations
    .map((automation) => rowOf(automation, now))
    .toSorted((a, b) => {
      const rank = rankOf(a)
      if (rank !== rankOf(b)) return rank - rankOf(b)
      return rank === 0
        ? waitSince(a) - waitSince(b)
        : b.automation.createdAt - a.automation.createdAt
    })
}

/** The automations that count against the limit. A reminder has no cap. */
export const activeCount = (automations: readonly Automation[]): number =>
  automations.filter(({ kind, state }) => kind === "run" && state === "active")
    .length
