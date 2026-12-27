// The list of the Automations page as plain data (automations spec 5.15):
// the order of the rows, and what each one says of its state.
import { shortAge } from "@jrnxf/tiller/chat/client"

import { nextTimes, waitOf, whenWords, zoneOf } from "./receipt-view"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

const MINUTE = 60_000

/** What the right side of a row says. */
export type RowState =
  /** A run waits on the owner. `thread` holds the question. */
  | { kind: "waits"; age: string; thread: string | null }
  | { kind: "running" }
  /** The next due time: "in 2d". */
  | { kind: "next"; text: string }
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

/** An age from one minute on: a wait of 12s reads "1m", as in a receipt. */
const age = (ms: number) => shortAge(Math.max(MINUTE, ms))

function stateOf(automation: Automation, now: number): RowState {
  const wait = waitOf(automation)
  if (wait !== null) {
    return { kind: "waits", age: age(now - wait.since), thread: wait.thread }
  }
  const run = automation.lastRun
  if (
    run !== null &&
    run.outcome === null &&
    run.startedAt !== null &&
    run.endedAt === null
  ) {
    return { kind: "running" }
  }
  if (automation.state !== "active") return { kind: automation.state }
  const next = nextTimes(automation.next, zoneOf(automation), now)
  return { kind: "next", text: next?.until ?? "Now" }
}

export function rowOf(
  automation: Automation,
  now: number,
  deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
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
      run !== null && run.outcome === "failed" && state.kind !== "running"
        ? age(now - (run.endedAt ?? run.dueAt))
        : null,
  }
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
