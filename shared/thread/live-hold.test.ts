import { MIN_DISPLAY_MS, REVEAL_MS } from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import {
  GIVE_WAY_MS,
  holdLive,
  type LiveHold,
  type LiveWant,
} from "./live-hold"

// The bug: a fast agent ends a step and then its turn a few ms apart, and
// the live row of the thread showed each label for 3-200ms, too short to
// read, before the end replaces it. This plays such a turn through the hold
// rule and checks what the row shows over time.

const call = (n: number): LiveWant<string> => ({
  key: `call:${n}`,
  value: `call ${n}`,
  kind: "label",
})
const thinking: LiveWant<string> = {
  key: "thinking",
  value: "Thinking",
  kind: "label",
}
// A text streams in the place of the row.
const text: LiveWant<string> = { key: "text", value: "text", kind: "text" }
// No step streams.
const quiet: LiveWant<string> = { key: "quiet", value: "quiet", kind: "quiet" }
// No step streams while call 7 writes its input.
const waits: LiveWant<string> = { ...quiet, opening: "call:7", stands: true }
const end: LiveWant<string> = { key: "end", value: "end", kind: "end" }

/**
 * Plays the wants at their times and wakes at each `wakeAt`, as the hook
 * does. Returns each state with the time it first showed. A quiet state
 * that keeps the slot of a label reads "slot".
 */
function play(events: [number, LiveWant<string>][], until: number) {
  const shown: [number, string][] = []
  let prev: LiveHold<string> | null = null
  let want = events[0]?.[1] ?? thinking
  let wake: number | null = null
  const times = new Set(events.map(([at]) => at))
  for (let now = 0; now <= until; now++) {
    const event = events.find(([at]) => at === now)
    if (event !== undefined) want = event[1]
    if (!times.has(now) && wake !== now) continue
    const result: { state: LiveHold<string>; wakeAt: number | null } = holdLive(
      prev,
      want,
      now,
    )
    const { value, kind, slot } = result.state.shown
    const label = kind === "quiet" && slot ? "slot" : value
    if (shown.at(-1)?.[1] !== label) shown.push([now, label])
    prev = result.state
    wake = result.wakeAt
  }
  return shown
}

// Value: a unit test of the pure rule, the lowest level that proves it. The
// row redraws on each event of the stream, so a change to the thread view
// model can bring the flicker back with no other test failing.
test("the live row shows no label for less than the minimum display, and ends within it", () => {
  // A fast turn: Thinking, a text of 200ms, a call of 55ms, a text of
  // 42ms, and the end of the turn 4ms after the last text ends.
  const fast = play(
    [
      [0, thinking],
      [700, text],
      [905, call(1)],
      [960, quiet],
      [968, text],
      [1014, end],
    ],
    3000,
  )
  // The call did not last the reveal delay, so it never drew, and nothing
  // held the end.
  expect(fast).toEqual([
    [0, "Thinking"],
    [700, "text"],
    [1014, "end"],
  ])

  // Calls that last past the reveal, then the end 40ms after the last one.
  const slow = play(
    [
      [0, thinking],
      [700, call(1)],
      [1300, call(2)],
      [1800, quiet],
      [1840, end],
    ],
    4000,
  )
  expect(slow).toEqual([
    [0, "Thinking"],
    [700 + REVEAL_MS, "call 1"],
    [1000 + MIN_DISPLAY_MS, "call 2"],
    [1600 + MIN_DISPLAY_MS, "end"],
  ])
  for (const [i, [at]] of slow.entries()) {
    const next = slow[i + 1]
    if (next !== undefined) {
      expect(next[0] - at).toBeGreaterThanOrEqual(MIN_DISPLAY_MS)
    }
  }

  // A call of 1.4s, then a burst of twelve calls of 180ms, with a quiet gap
  // after each. No call of the burst lasts the reveal, but the row must not
  // keep the first call, which ended: the newest call shows once the row
  // wanted to leave it for the reveal delay.
  const burst = play(
    [
      [0, call(1)],
      ...Array.from({ length: 12 }, (_, i): [number, LiveWant<string>][] => [
        [1400 + i * 185, call(i + 2)],
        [1580 + i * 185, quiet],
      ]).flat(),
      [3620, end],
    ],
    6000,
  )
  expect(burst).toEqual([
    [0, "call 1"],
    [1400 + REVEAL_MS, "call 3"],
    [1700 + MIN_DISPLAY_MS, "call 6"],
    [2300 + MIN_DISPLAY_MS, "call 10"],
    [2900 + MIN_DISPLAY_MS, "call 13"],
    [3500 + MIN_DISPLAY_MS, "end"],
  ])

  // A state whose words change keeps its key: the new words show at once,
  // and the hold keeps them to the end.
  const bare: LiveWant<string> = {
    key: "call:5",
    value: "Run ls",
    kind: "label",
  }
  const full: LiveWant<string> = { ...bare, value: "Run ls -la" }
  const late = play(
    [
      [0, text],
      [100, bare],
      [500, full],
      [700, end],
    ],
    2000,
  )
  expect(late).toEqual([
    [0, "text"],
    [100 + REVEAL_MS, "Run ls"],
    [500, "Run ls -la"],
    [400 + MIN_DISPLAY_MS, "end"],
  ])

  // Right after a text, the call opens in a quiet gap and its input comes
  // 400ms later: a Write with a slow input that ends 50ms after it. The
  // reveal counts from the open, so the call shows with its input. If the
  // gap lost its `opening`, the call would wait 300ms from its input and
  // never show.
  const afterText = play(
    [
      [0, thinking],
      [500, text],
      [1000, waits],
      [1400, call(7)],
      [1450, quiet],
      [3000, end],
    ],
    4000,
  )
  expect(afterText).toEqual([
    [0, "Thinking"],
    [500, "text"],
    [1000 + REVEAL_MS, "quiet"],
    [1400, "call 7"],
    [1400 + MIN_DISPLAY_MS, "slot"],
    [3000, "end"],
  ])

  // "Thinking" still shows when the thought ends and a call opens with no
  // input. It stands for the call, so the call takes its place after 200ms,
  // not 600ms.
  const givesWay = play(
    [
      [0, quiet],
      [1000, thinking],
      [1350, waits],
      [1500, call(7)],
      [1700, quiet],
      [4000, end],
    ],
    5000,
  )
  expect(givesWay).toEqual([
    [0, "quiet"],
    [1000 + REVEAL_MS, "Thinking"],
    [1350 + REVEAL_MS, "call 7"],
    [1650 + MIN_DISPLAY_MS, "slot"],
    [4000, "end"],
  ])
  expect(givesWay[2]?.[0]).toBeLessThan(1300 + MIN_DISPLAY_MS)
  expect((givesWay[2]?.[0] ?? 0) - 1300).toBeGreaterThanOrEqual(GIVE_WAY_MS)

  // The end draws no row to hold: a turn that goes on after a card (or a
  // new turn, which mounts one frame before it runs) shows its row at once.
  const resumed = play(
    [
      [0, end],
      [10, call(4)],
    ],
    1000,
  )
  expect(resumed).toEqual([
    [0, "end"],
    [10, "call 4"],
  ])
})

// The bug: the first word of a text came while "Thinking" held its 600ms,
// so the text grew above the row and then the row left: the turn moved
// +30px, then -30px 510-593ms later (two runs on a dev build).
test("a text takes the place of the row at once, with no hold", () => {
  const handOff = play(
    [
      [0, quiet],
      [1000, thinking],
      [1500, text],
      [3000, end],
    ],
    4000,
  )
  expect(handOff).toEqual([
    [0, "quiet"],
    [1000 + REVEAL_MS, "Thinking"],
    [1500, "text"],
    [3000, "end"],
  ])
})

// The bug: a gap after a call, with no step that streams, removed the row
// and the next label brought it back, so the turn moved by a line each way.
// A gap keeps the empty slot of a label, and a gap under 300ms keeps the
// label. A gap after a text, or before the first step, has no row.
test("a quiet gap keeps the slot of a label, and only of a label", () => {
  const gaps = play(
    [
      [0, quiet],
      [100, call(1)],
      [1000, quiet],
      [1200, call(2)],
      [2000, quiet],
      [2500, thinking],
      [3000, text],
      [3500, quiet],
      [4000, end],
    ],
    5000,
  )
  expect(gaps).toEqual([
    [0, "quiet"],
    [100 + REVEAL_MS, "call 1"],
    [1000 + REVEAL_MS, "call 2"],
    [2000 + REVEAL_MS, "slot"],
    [2500 + REVEAL_MS, "Thinking"],
    [3000, "text"],
    [3500 + REVEAL_MS, "quiet"],
    [4000, "end"],
  ])
})
