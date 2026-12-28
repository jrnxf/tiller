// What the live row of a thread turn wants to show, from the view model of
// the turn, for the hold rule of `live-hold.ts`. No React, so `bun test`
// covers the model, this step and the hold together.
import type { LiveRow, ThreadTurn } from "@jrnxf/tiller/chat/client"

import type { LiveHold, LiveWant } from "./live-hold"

/**
 * What the live row of the turn wants to show now: the call that runs or
 * "Thinking" while a thought streams, no row while a text streams in its
 * place, a quiet gap while no step streams, or the end once the turn ended
 * or a card waits. A call that waits for its input counts its reveal from
 * its open, and the quiet gap stands for it.
 */
export function liveWant(turn: ThreadTurn): LiveWant<LiveRow | null> {
  if (!turn.running || turn.waiting) {
    return { key: "end", value: null, kind: "end" }
  }
  const row = turn.liveStep
  const want: LiveWant<LiveRow | null> =
    row !== null
      ? { key: row.key, value: row, kind: "label" }
      : turn.liveText
        ? { key: "text", value: null, kind: "text" }
        : { key: "quiet", value: null, kind: "quiet" }
  if (turn.liveOpening === null) return want
  return {
    ...want,
    opening: turn.liveOpening,
    ...(want.kind === "quiet" ? { stands: true } : {}),
  }
}

/** Whether two rows say the same words: the clock of the turn aside. */
export function sameWords(a: LiveRow | null, b: LiveRow | null): boolean {
  return a === null || b === null
    ? a === b
    : a.verb === b.verb && a.argument === b.argument
}

/** What the live row draws: a label, its empty slot, or no row. */
export type LiveDraw = {
  /**
   * `live` draws the label. `slot` keeps the 22px of a label that faded
   * out, as no step streams. `none` is no row: a text took its place, or
   * the turn is quiet with no label before. `end` is no row once the turn
   * ended or a card waits.
   */
  mode: "live" | "slot" | "none" | "end"
  /** The label of `live`, else null. */
  row: LiveRow | null
}

/**
 * What the row draws from the state of the hold. A label shows the work time
 * of the turn (`workMs`), also while it holds as the next state waits. The
 * value of the held label keeps the ms of its first show, as `sameWords`
 * leaves out the clock, so the clock went back by as long as the label had
 * been up.
 */
export function liveDraw(
  state: LiveHold<LiveRow | null>,
  want: LiveWant<LiveRow | null>,
  workMs: number,
): LiveDraw {
  const { key, value, kind, slot } = state.shown
  if (kind === "end") return { mode: "end", row: null }
  if (kind === "quiet") return { mode: slot ? "slot" : "none", row: null }
  if (kind !== "label" || value === null) return { mode: "none", row: null }
  if (key === want.key) return { mode: "live", row: want.value }
  return { mode: "live", row: { ...value, ms: workMs } }
}

/**
 * The row that the live step draws: the newest label, never with less time
 * than the row drew before in the turn. With no label (the faded slot, or
 * the row that closes) it is the last label, with the ms of its last live
 * frame. After the end the work time comes from the runner, and it can be
 * under the last live count (`shownWorkMs`). A clock frame that comes late
 * sets the clock of the page back (`clockOffsetMs`). Returns `last` itself
 * when nothing it draws changed.
 */
export function drawnRow(
  last: LiveRow | null,
  row: LiveRow | null,
): LiveRow | null {
  if (row === null) return last
  const ms = Math.max(row.ms, last?.ms ?? 0)
  return last !== null &&
    last.key === row.key &&
    last.verb === row.verb &&
    last.argument === row.argument &&
    last.ms === ms
    ? last
    : { ...row, ms }
}
