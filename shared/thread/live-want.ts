// What the live row of a thread turn wants to show, from the view model of
// the turn, for the hold rule of `live-hold.ts`. No React, so `bun test`
// covers the model, this step and the hold together.
import type { LiveRow, ThreadTurn } from "@jrnxf/tiller/chat/client"

import type { LiveHold, LiveWant } from "./live-hold"

/**
 * What the live row of the turn wants to show now: the call that runs or
 * "Thinking" while a thought streams, no row while a text streams in its
 * place, a quiet gap while no step streams, or the end once the turn ended,
 * a card waits or the main agent waits for a subagent. A call that waits for
 * its input counts its reveal from its open, and the quiet gap stands for it.
 */
export function liveWant(turn: ThreadTurn): LiveWant<LiveRow | null> {
  if (!turn.running || turn.waiting) {
    return { key: "end", value: null, kind: "end" }
  }
  if (turn.liveIdle) return { key: "idle", value: null, kind: "end" }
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

/** Whether two rows say the same words of one step: its clock aside. */
export function sameWords(a: LiveRow | null, b: LiveRow | null): boolean {
  return a === null || b === null
    ? a === b
    : a.step === b.step && a.verb === b.verb && a.argument === b.argument
}

/** What the live row draws: a label, its empty slot, or no row. */
export type LiveDraw = {
  /**
   * `live` draws the label. `slot` keeps the 22px of a label that faded
   * out, as no step streams. `none` is no row: a text took its place, or
   * the turn is quiet with no label before. `end` is no row once the turn
   * ended, a card waits or the main agent waits for a subagent.
   */
  mode: "live" | "slot" | "none" | "end"
  /** The label of `live`, else null. */
  row: LiveRow | null
}

/**
 * What the row draws from the state of the hold. The value of a label that
 * holds as the next state waits keeps the ms of its first show, as
 * `sameWords` leaves out the clock: `drawnRow` keeps the last time it drew.
 */
export function liveDraw(
  state: LiveHold<LiveRow | null>,
  want: LiveWant<LiveRow | null>,
): LiveDraw {
  const { key, value, kind, slot } = state.shown
  if (kind === "end") return { mode: "end", row: null }
  if (kind === "quiet") return { mode: slot ? "slot" : "none", row: null }
  if (kind !== "label" || value === null) return { mode: "none", row: null }
  return { mode: "live", row: key === want.key ? want.value : value }
}

/**
 * The row that the live step draws: the newest label, never with less time
 * than it drew before for the same step. With no label (the faded slot, or
 * the row that closes) it is the last label, with the ms of its last live
 * frame. A label that holds after its step ended keeps that time too. A
 * clock frame that comes late sets the clock of the page back
 * (`clockOffsetMs`). Returns `last` itself when nothing it draws changed.
 */
export function drawnRow(
  last: LiveRow | null,
  row: LiveRow | null,
): LiveRow | null {
  if (row === null) return last
  const ms = last?.step === row.step ? Math.max(row.ms, last.ms) : row.ms
  return last !== null &&
    last.step === row.step &&
    last.verb === row.verb &&
    last.argument === row.argument &&
    last.ms === ms
    ? last
    : { ...row, ms }
}
