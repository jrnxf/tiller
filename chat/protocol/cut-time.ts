// The time of a turn that a restart of the runner cut (thread screens spec
// 5.9). The runner writes nothing after it stops, and it writes the end of
// such a turn at its next start. So the time of that end holds the time that
// the runner was off, and no reader may use it as the end of the work. Pure:
// the runner and the pages share it.
import type { ResultEvent } from "./events"

/** The terminal reason of the `result` of a turn that a restart cut. */
export const CUT_TERMINAL_REASON = "runner_restart"

/** One entry of a log, as far as its time goes. */
type TimedEntry = {
  event: { type: string }
  turn?: string | null
}

/**
 * An entry that can end the time of its turn. An entry with no turn cannot,
 * and an `automation.link` can come after the end of its turn.
 */
export function isTimedWork({ event, turn }: TimedEntry): boolean {
  return turn !== null && turn !== undefined && event.type !== "automation.link"
}

/**
 * An entry that shows that a cut turn still worked. The runner writes the
 * others at its next start: it drops the open steers, cancels the open cards
 * and gives the `result`. The entries of a subagent have the turn too.
 */
export function isCutWork(entry: TimedEntry): boolean {
  const { event } = entry
  if (!isTimedWork(entry)) return false
  if (event.type === "result" || event.type === "steer.drop") return false
  const isCard =
    event.type === "approval.update" || event.type === "question.update"
  return !(isCard && "state" in event && event.state === "cancelled")
}

/**
 * When a cut turn ended: the time of the stop that its `result` holds, or
 * else the time of its last work. Undefined for any other event: a `result`
 * of a turn that no restart cut has a time of its own.
 */
export function cutEndOf(
  event: { type: string },
  lastWork: number | null,
): number | null | undefined {
  if (event.type !== "result") return undefined
  const result = event as Partial<ResultEvent>
  if (result.terminalReason !== CUT_TERMINAL_REASON) return undefined
  return typeof result.stoppedAt === "number" ? result.stoppedAt : lastWork
}
