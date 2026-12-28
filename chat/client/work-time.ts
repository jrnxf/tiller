import { activeMs, type ReplyTurn } from "./turns"

/**
 * How far the live work count may lead the final one and still hold at the
 * end. The page sets its clock to the runner clock at each frame, so a
 * constant delivery time cancels out. The live count leads the final one by
 * the change in delivery time from the last frame to the end event. 2s is
 * well above that on a working stream. A laptop sleep, a frozen hidden tab
 * or a dropped stream lets the count run minutes or hours past the end,
 * which is far above it. No measure of the delivery jitter of the live
 * runner exists, so this value is a bound, not a fit.
 */
export const LATE_END_MARGIN_MS = 2000

/**
 * The work time of the reply: the sum of its turns, waits for the owner left
 * out. While the reply is live (a step runs, or the model works on its next
 * turn), its last turn counts to `now`, on the clock of the page, so the
 * count ticks between two events. That covers the gap after a tool result,
 * when no step runs. An earlier turn ends where the next one starts, so it
 * keeps the time that the runner gave it. An earlier reply of a live run
 * is not live, so it does not tick. The live count and the final one are
 * this one sum: the Claude Code timer leaves out the time at a permission
 * prompt too (spec 2.3, research.md).
 */
export function workedMs(
  turns: readonly ReplyTurn[],
  now: number,
  live: boolean,
): number {
  let sum = 0
  for (const [index, { turn }] of turns.entries()) {
    const ticks = live && index === turns.length - 1
    sum +=
      ticks && turn.startedAt !== null
        ? activeMs(turn.startedAt, now, turn.waits)
        : (turn.durationMs ?? 0)
  }
  return sum
}

/**
 * The work time that the header shows, from the count `ms` and the highest
 * value `high` that the live header showed. The end event comes a little
 * after the end, so the last live count can pass the final one. Within
 * `LATE_END_MARGIN_MS`, the count does not go down: the live one keeps its
 * high mark, and the final one is at least the whole seconds of it. Past
 * the margin, the high mark is wrong (the clock ran on while no event came),
 * and the count from the runner wins.
 */
export function shownWorkMs(
  ms: number,
  high: number,
  running: boolean,
): number {
  if (high - ms > LATE_END_MARGIN_MS) return ms
  return running ? Math.max(ms, high) : Math.max(ms, wholeSeconds(high))
}

function wholeSeconds(ms: number): number {
  return Math.floor(ms / 1000) * 1000
}
