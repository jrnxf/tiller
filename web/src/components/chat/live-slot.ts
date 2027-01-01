// The states of a tool row on the live run page (spec "a live run page that
// does not flicker or jump", 4.3): hidden, visible, lingering, then folded
// or kept. All times are on the runner clock. No React and no DOM, so
// `bun test` covers it.
import { callPhase, type OutlineCall } from "@jrnxf/tiller/chat/client"
import {
  FLIP_BACK_HOLD_MS,
  MIN_DISPLAY_MS,
  REVEAL_MS,
} from "@jrnxf/tiller/chat/client"

/**
 * The first time the row of a call can show: `REVEAL_MS` after its step
 * opened, and for a Bash call not before its command has text. A call with
 * no open time, or one that waited for the owner, can show at once.
 */
export function revealAt(call: OutlineCall): number {
  const { step } = call
  // A call that waited for the owner showed as its card. Its row takes the
  // place of the card in the frame of the answer, with the header and the
  // composer. A wait for its reveal left a gap for the frames up to the
  // result, when the owner answered soon after the call opened.
  // A pending one still shows as its card, so it keeps the wait: the caller
  // need not filter it out.
  if (step.approval !== null && step.approval.state !== "pending") {
    return -Infinity
  }
  const opened = step.openedAt ?? step.startedAt
  // A Bash call shows once its command has text (`writesUnseen`): from the
  // first text of the command, or from its whole input. The first is the
  // time a delta came, so a late delta can put it after the input. The
  // input ends that wait in any case.
  const text =
    step.toolName === "Bash"
      ? Math.min(step.commandShownAt ?? Infinity, step.inputAt ?? Infinity)
      : Infinity
  // With neither time, the reveal counts from the open alone.
  const shown = Number.isFinite(text) ? text : -Infinity
  return opened === null ? -Infinity : Math.max(opened + REVEAL_MS, shown)
}

/**
 * What the live slot shows: a call by its step, thinking, or nothing. A
 * reply shows nothing in the slot: a line of the model that turns out to be
 * work keeps the empty slot until it showed long enough.
 */
export type SlotPick =
  | { kind: "call"; step: number; at: number }
  | { kind: "thinking"; since: number | null; at: number }
  | { kind: "reply"; at: number }
  | null

/** What the slot showed, and since when each row shows. */
export type SlotState = {
  /** `at` is when the pick took the slot. */
  pick: SlotPick
  /**
   * When the row of each live call first showed, in the slot or above it. A
   * call that never showed is not here.
   */
  shown: ReadonlyMap<number, number>
  /**
   * When the page first saw the end of each call whose row showed: its final
   * state draws from then. A result that comes late is after its end.
   */
  ended: ReadonlyMap<number, number>
}

export const emptySlot: SlotState = {
  pick: null,
  shown: new Map(),
  ended: new Map(),
}

/** The same thing in the slot: a call with the same step, or thinking. */
export function sameSlot(a: SlotPick, b: SlotPick): boolean {
  if (a === null || b === null) return a === b
  if (a.kind === "call") return b.kind === "call" && a.step === b.step
  return a.kind === b.kind
}

/**
 * The state of the slot while a line of the model is the reply: the slot
 * is empty, and keeps the time the reply took it and the rows it showed.
 * A line that turns out to be work, as a call comes after it, then holds
 * the empty slot for `MIN_DISPLAY_MS` from its start, so "Thinking" does
 * not leave for one frame and come back.
 */
export function replySlot(prev: SlotState, now: number): SlotState {
  if (prev.pick?.kind === "reply") return prev
  return { ...prev, pick: { kind: "reply", at: now } }
}

/** The same state: one pick from the same time, and the same rows shown. */
export function sameState(a: SlotState, b: SlotState): boolean {
  const pick =
    a.pick === null || b.pick === null
      ? a.pick === b.pick
      : sameSlot(a.pick, b.pick) &&
        a.pick.at === b.pick.at &&
        (a.pick.kind !== "thinking" ||
          (b.pick.kind === "thinking" && a.pick.since === b.pick.since))
  return pick && sameTimes(a.shown, b.shown) && sameTimes(a.ended, b.ended)
}

function sameTimes(
  a: ReadonlyMap<number, number>,
  b: ReadonlyMap<number, number>,
): boolean {
  return a.size === b.size && [...a].every(([step, at]) => b.get(step) === at)
}

/**
 * What the live slot and the rows above it show at `now`, and the next time
 * that can change with no new event. Each state shows for at least
 * `MIN_DISPLAY_MS`:
 *
 * - A row shows `REVEAL_MS` after its call starts. A call that ends sooner
 *   never draws: its count goes into the fold line at once. A call that
 *   waited for the owner can show at once (`revealAt`).
 * - What took the slot, a call or thinking, keeps it for `MIN_DISPLAY_MS`. A
 *   call that is ready in that time waits, hidden, and never draws if it ends
 *   first.
 * - A call that showed keeps its final state for `MIN_DISPLAY_MS` after the
 *   page sees its end, in the slot or in its place above it, also when a
 *   newer section took the slot.
 * - Then the newest running call takes the slot. An older running call shows
 *   above it, in the place it keeps when the slot moves on.
 * - Else thinking shows, once the model thought for `FLIP_BACK_HOLD_MS`,
 *   and a call that ended held the slot that long after its minimum
 *   display. In a section with no call, or when nothing showed yet, thinking
 *   shows at once.
 * - Else the slot keeps what it showed while a hidden call runs, or until
 *   `FLIP_BACK_HOLD_MS` after the last start or end of a call, so a fast
 *   call between two thoughts does not empty the slot for a frame.
 *
 * Only the slot can empty with no wait: the caller ends it when the reply
 * starts (`replySlot`), so the reply text is never late and nothing above
 * it jumps. When the reply goes back into the work, the empty slot holds
 * like any other pick.
 *
 * `calls` are the calls of the newest section that the slot can show, in
 * order. `others` are the calls of the older sections: a running one shows
 * in its place once it reveals, and one that showed lingers there. `prev` is
 * the state of the last call.
 */
export function pickSlot(input: {
  calls: readonly OutlineCall[]
  others?: readonly OutlineCall[]
  thinking: { since: number | null } | null
  prev: SlotState
  now: number
}): { state: SlotState; pinned: ReadonlySet<number>; wakeAt: number | null } {
  const { calls, others = [], thinking, prev, now } = input
  const edges: number[] = []
  const row = (call: OutlineCall, slot: boolean) => {
    const step = call.step.step
    const end =
      callPhase(call.step) === "finished"
        ? (call.step.resultAt ?? -Infinity)
        : null
    const shownAt = prev.shown.get(step)
    const reveal = revealAt(call)
    if (end === null) edges.push(reveal)
    // A row that showed keeps its final state from the time the page saw
    // the end. A row that first showed after the runner end (the result
    // came late) still gets its final state.
    const endedAt =
      end === null || shownAt === undefined
        ? undefined
        : (prev.ended.get(step) ?? Math.max(end, now))
    const lingerUntil =
      endedAt === undefined ? -Infinity : endedAt + MIN_DISPLAY_MS
    edges.push(lingerUntil)
    return {
      step,
      slot,
      shownAt,
      end,
      endedAt,
      lingerUntil,
      lingers: now < lingerUntil,
      ready: end === null && reveal <= now,
    }
  }
  const own = calls.map((call) => row(call, true))
  const rows = [...others.map((call) => row(call, false)), ...own]
  const last = prev.pick
  const held =
    last?.kind === "call" ? own.find((r) => r.step === last.step) : undefined
  // A call of an older section: the slot moved on, and cannot keep it.
  const moved = prev.pick?.kind === "call" && held === undefined
  const kept = moved ? null : prev.pick
  // What holds the slot keeps it until it showed long enough.
  const holdUntil = kept === null ? -Infinity : kept.at + MIN_DISPLAY_MS
  edges.push(holdUntil)

  const want = ((): SlotPick => {
    // A call that ended keeps the slot until its final state showed long
    // enough.
    if (held?.lingers === true) return kept
    const fresh = own.findLast((r) => r.ready)
    if (fresh !== undefined) return { kind: "call", step: fresh.step, at: now }
    if (thinking !== null) {
      // A call that ended holds the slot from the end of its minimum
      // display, so a reply that starts soon after replaces its final state,
      // with no "Thinking" between them.
      const flipFrom =
        held?.end === null || held === undefined
          ? -Infinity
          : Math.max(holdUntil, held.lingerUntil)
      // The reply mounts again when its first turn comes, with nothing
      // shown and no older section, so "Thinking" goes on with no empty
      // frame.
      const blank =
        prev.pick === null && prev.shown.size === 0 && others.length === 0
      const ready =
        prev.pick?.kind === "thinking" ||
        thinking.since === null ||
        moved ||
        blank ||
        own.length === 0
          ? -Infinity
          : Math.max(thinking.since, flipFrom) + FLIP_BACK_HOLD_MS
      edges.push(ready)
      return now < ready
        ? kept
        : { kind: "thinking", since: thinking.since, at: now }
    }
    // A running call that has not revealed yet. One that ended unseen is
    // done, and does not keep the slot.
    const pending = own.some(
      (r) => r.end === null && r.shownAt === undefined && !r.ready,
    )
    const lastEdge = Math.max(
      ...calls.flatMap(({ step }) => [
        step.openedAt ?? -Infinity,
        step.resultAt ?? -Infinity,
      ]),
    )
    const quietAt = lastEdge + FLIP_BACK_HOLD_MS
    edges.push(quietAt)
    return pending || now < quietAt ? kept : null
  })()

  const hold = want !== null && !sameSlot(want, kept) && now < holdUntil
  const next = hold ? kept : want
  // The same pick keeps the time it took the slot, and thinking takes the
  // newest start of the thought.
  const pick: SlotPick =
    next === null || kept === null || !sameSlot(next, kept)
      ? next
      : next.kind === "thinking"
        ? { ...next, at: kept.at }
        : kept
  const slotStep = pick?.kind === "call" ? pick.step : null
  // An older running call shows above the call of the slot, and a row that
  // showed keeps its final state in its place. A call newer than the slot
  // waits for it, hidden. A running call of an older section shows once it
  // reveals.
  const pinned = new Set(
    rows
      .filter(
        (r) =>
          r.step !== slotStep &&
          (r.lingers ||
            (r.ready && (!r.slot || (slotStep !== null && r.step < slotStep)))),
      )
      .map((r) => r.step),
  )
  const shown = new Map<number, number>()
  const ended = new Map<number, number>()
  for (const r of rows) {
    const visible = r.step === slotStep || pinned.has(r.step)
    const at = r.shownAt ?? (visible ? now : undefined)
    if (at !== undefined) shown.set(r.step, at)
    if (r.endedAt !== undefined) ended.set(r.step, r.endedAt)
  }
  return {
    state: { pick, shown, ended },
    pinned,
    wakeAt: nextEdge(edges, now),
  }
}

/** The first time after `now` in `edges`, or null for none. */
export function nextEdge(edges: readonly number[], now: number): number | null {
  const ahead = edges.filter((at) => at > now && Number.isFinite(at))
  return ahead.length === 0 ? null : Math.min(...ahead)
}
