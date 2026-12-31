// The hold rule of the live row of a thread turn: the timing of the run page
// (spec "a live run page that does not flicker or jump", 4.1 and 4.3), for
// the one row that says what the agent does now. A fast agent ends a step
// and then its turn a few ms apart, and the row showed each label for
// 3-200ms. No React and no DOM, so `bun test` covers it.
import { MIN_DISPLAY_MS, REVEAL_MS } from "@jrnxf/tiller/chat/client"

/**
 * How long a state that stands for a call (`LiveWant.stands`) holds before
 * that call takes its place: one eye fixation, the 200ms of `fixationMs` of
 * the live run guards. The one exception to `MIN_DISPLAY_MS`. With the full
 * 600ms, a call whose input came under "Thinking" and that ran for less
 * than the rest of the hold never showed.
 */
export const GIVE_WAY_MS = 200

/**
 * What the row wants to show. `key` names the state. `kind` is:
 *
 * - `label`: a word in the row, "Thinking" or a call.
 * - `text`: no row, as a text streams in its place.
 * - `quiet`: no word while the turn runs, as no step streams. After a label
 *   the row keeps its empty slot (`LiveHold.shown.slot`), so the next word,
 *   call or thought takes it with no move. Else no row.
 * - `end`: no row, as the turn ended or a card waits.
 */
export type LiveWant<T> = {
  key: string
  value: T
  kind: "label" | "text" | "quiet" | "end"
  /**
   * The key of a call that opened and waits for the words it shows, as a
   * call waits for its input. Its reveal counts from when the row first saw
   * it here, not from when it becomes the state the row wants.
   */
  opening?: string
  /**
   * True when this state stands for the call of `opening` until its words
   * come: a quiet gap while the call writes its input. A label that still
   * shows in that gap stands for the call too. Not a call that runs in
   * parallel.
   */
  stands?: boolean
}

/** What the row shows, and what waits to replace it. */
export type LiveHold<T> = {
  /**
   * `since` is when the state first drew. `value` is its newest value.
   * `stands` is the key of the call that the state stands for. `slot` is
   * true for a quiet state that keeps the empty slot of a label.
   */
  shown: {
    key: string
    value: T
    since: number
    kind: LiveWant<T>["kind"]
    stands: string | null
    slot: boolean
  }
  /**
   * The newest state that waits, since when the row wants to leave the shown
   * state, and its value. `owedAt` is set for a call that ended while it
   * waited, but still draws at that time.
   */
  next: { key: string; since: number; value: T; owedAt: number | null } | null
  /** The call of `LiveWant.opening`, and since when the row saw it. */
  opened: { key: string; since: number } | null
}

/**
 * The state of the row at `now`, and the next time it can change with no
 * new data:
 *
 * - The first state shows at once, and so does a state after the end: a
 *   turn that starts, or goes on after a card, shows its row in the first
 *   frame.
 * - A label or a quiet gap shows once the row wanted to leave the shown
 *   state for `REVEAL_MS`, so a call that ends sooner, with the row back on
 *   the shown state, never draws, and a gap under 300ms keeps the row. The
 *   wait counts from the first want, not from the newest: in a burst of
 *   calls that each end sooner, the newest call shows once the wait is
 *   over. Else the row kept a call that ended, with a stopped clock, for as
 *   long as the burst ran.
 * - A call that opened before it could show (`LiveWant.opening`) counts
 *   its reveal from when the row first saw it open. A call that lasts the
 *   reveal from its open shows as its words come, and a fast call after a
 *   slow input still shows.
 * - A label that showed stays for `MIN_DISPLAY_MS`, then the newest state
 *   that is ready takes its place. A state that stands for a call gives way
 *   to that call after `GIVE_WAY_MS`. A call that lasted its reveal but
 *   ended in that time still draws when it is over, unless the turn ends or
 *   a text streams first.
 * - A text takes the place of the row at once, with no hold: the row and
 *   the first word swap in one frame. Else the text grew above a label that
 *   held, and then the label left, and the turn moved by a line two times.
 * - The end needs no reveal and no minimum of its own, so it comes at most
 *   `MIN_DISPLAY_MS` after the last label first drew, and never later.
 *
 * A state keeps its key while its value changes: the new value shows at
 * once, with no wait, and a hold keeps it. `same` tells which values
 * differ, so a value that changes in no way the row draws (a clock) leaves
 * the state as it was.
 */
export function holdLive<T>(
  prev: LiveHold<T> | null,
  want: LiveWant<T>,
  now: number,
  same: (a: T, b: T) => boolean = Object.is,
): { state: LiveHold<T>; wakeAt: number | null } {
  // The open call stays while the row wants that call itself, so its hold
  // can still give way to it.
  const opened =
    want.opening === undefined
      ? prev?.opened?.key === want.key
        ? prev.opened
        : null
      : prev?.opened?.key === want.opening
        ? prev.opened
        : { key: want.opening, since: now }
  const stands = want.stands === true ? (want.opening ?? null) : null
  const show = (key: string, value: T, kind: LiveWant<T>["kind"]) => ({
    state: {
      shown: {
        key,
        value,
        since: now,
        kind,
        stands: key === want.key ? stands : null,
        slot:
          kind === "quiet" &&
          (prev?.shown.kind === "label" ||
            (prev?.shown.kind === "quiet" && prev.shown.slot)),
      },
      next: null,
      opened,
    },
    wakeAt: null,
  })
  if (prev === null) return show(want.key, want.value, want.kind)
  // An owed call draws, then holds as any label does before the state the
  // row wants now takes its place.
  const owe = (key: string, value: T) => {
    const drawn = show(key, value, "label")
    return key === want.key ? drawn : holdLive(drawn.state, want, now, same)
  }
  // A call that is owed its draw waits for its time, unless the turn ends or
  // a text streams. Else the call first drew under the text.
  const owedAt = prev.next?.owedAt ?? null
  const gone = want.kind === "end" || want.kind === "text"
  if (prev.next !== null && owedAt !== null && !gone) {
    if (now >= owedAt) return owe(prev.next.key, prev.next.value)
    return {
      state: opened === prev.opened ? prev : { ...prev, opened },
      wakeAt: owedAt,
    }
  }
  // The call that the shown state stood for came and ended before the state
  // gave way to it, and the row went back to the shown state or to a quiet
  // gap. It lasted its reveal, so it still draws.
  const left = prev.next
  if (
    left !== null &&
    left.key !== want.key &&
    (want.key === prev.shown.key || want.kind === "quiet") &&
    prev.shown.stands === left.key &&
    prev.opened?.key === left.key &&
    now >= prev.opened.since + REVEAL_MS
  ) {
    const owedAt = prev.shown.since + GIVE_WAY_MS
    if (now >= owedAt) return owe(left.key, left.value)
    return {
      state: { shown: prev.shown, next: { ...left, owedAt }, opened },
      wakeAt: owedAt,
    }
  }
  if (prev.shown.key === want.key) {
    const kept = same(prev.shown.value, want.value)
    return {
      state:
        kept &&
        prev.next === null &&
        prev.opened === opened &&
        prev.shown.stands === stands
          ? prev
          : {
              shown: {
                ...prev.shown,
                ...(kept ? {} : { value: want.value }),
                stands,
              },
              next: null,
              opened,
            },
      wakeAt: null,
    }
  }
  // A label that still shows while the row waits to go quiet for a call
  // that writes its input stands for that call: the call gives way to it
  // after `GIVE_WAY_MS`.
  const shown =
    stands !== null &&
    want.kind === "quiet" &&
    prev.shown.kind === "label" &&
    prev.shown.stands !== stands
      ? { ...prev.shown, stands }
      : prev.shown
  const from = prev.opened?.key === want.key ? prev.opened.since : now
  const next =
    prev.next?.key === want.key
      ? prev.next
      : {
          key: want.key,
          since: Math.min(prev.next?.since ?? now, from),
          value: want.value,
          owedAt: null,
        }
  const hold = shown.stands === want.key ? GIVE_WAY_MS : MIN_DISPLAY_MS
  const revealed = want.kind === "label" || want.kind === "quiet"
  const readyAt =
    shown.kind === "end" || want.kind === "text"
      ? -Infinity
      : Math.max(
          revealed ? next.since + REVEAL_MS : -Infinity,
          shown.kind === "label" ? shown.since + hold : -Infinity,
        )
  if (now >= readyAt) return show(want.key, want.value, want.kind)
  return {
    state:
      next === prev.next && opened === prev.opened && shown === prev.shown
        ? prev
        : { shown, next, opened },
    wakeAt: readyAt,
  }
}
