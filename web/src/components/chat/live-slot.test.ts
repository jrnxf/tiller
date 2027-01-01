import {
  buildOutline,
  buildTurns,
  type OutlineSection,
  type StepApproval,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"
import { FLIP_BACK_HOLD_MS, MIN_DISPLAY_MS } from "@jrnxf/tiller/chat/client"
import { describe, expect, test } from "bun:test"

import {
  emptySlot,
  pickSlot,
  replySlot,
  type SlotPick,
  type SlotState,
} from "./live-slot"

/**
 * A call as it stands at time `t`: running until `end`, then done. Its input
 * comes at `input` (else at `open`), and its command first shows text at
 * `shown` (else never by a delta). Its result reaches the page at `seen`
 * (else at `end`).
 */
type Call = {
  step: number
  open: number
  end: number
  input?: number
  shown?: number
  seen?: number
}

function callAt(call: Call, t: number): StreamStep {
  const done = t >= (call.seen ?? call.end)
  return {
    step: call.step,
    kind: "tool",
    status: done ? "done" : "running",
    toolName: "Bash",
    toolUseId: `tool-${call.step}`,
    parentToolUseId: null,
    text: "",
    input: { command: "ls" },
    partialCommand: null,
    commandShownAt: call.shown ?? null,
    output: done ? "ok" : null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: call.open,
    turn: call.step,
    openedAt: call.open,
    inputAt: call.input ?? call.open,
    callStartedAt: call.open,
    resultAt: done ? call.end : null,
    usageAt: null,
    durationMs: done ? call.end - call.open : null,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
  }
}

/**
 * The newest section of a live run at `t`, with the calls opened by then.
 * Undefined before the first call.
 */
function sectionAt(
  calls: readonly Call[],
  t: number,
): OutlineSection | undefined {
  const steps = calls.filter((c) => c.open <= t).map((c) => callAt(c, t))
  const turns = buildTurns({
    view: { steps, startedAt: 0, endedAt: null, waits: [] },
    live: true,
    now: t,
    finished: null,
  })
  const outline = buildOutline({
    turns: turns.map((turn) => ({ turn, failedStep: null })),
    waits: [],
    now: t,
    live: true,
  })
  return outline.sections.at(-1)
}

/**
 * What the slot shows in each 16ms frame from 0 to `until`. `thinking`
 * gives the start of the thought at `t`, or null when the model does not
 * think then.
 */
function play(
  calls: readonly Call[],
  thinking: (t: number) => number | null,
  until: number,
) {
  const frames: {
    t: number
    pick: SlotPick
    pinned: ReadonlySet<number>
    counted: number
  }[] = []
  let prev: SlotState = emptySlot
  for (let t = 0; t <= until; t += 16) {
    const section = sectionAt(calls, t)
    const since = thinking(t)
    const { state, pinned } = pickSlot({
      calls: (section?.entries ?? []).flatMap((e) =>
        e.kind === "call" ? [e.call] : [],
      ),
      thinking: since === null ? null : { since },
      prev,
      now: t,
    })
    frames.push({
      t,
      pick: state.pick,
      pinned,
      counted: section?.calls.length ?? 0,
    })
    prev = state
  }
  return frames
}

const showsCall = (pick: SlotPick, step: number) =>
  pick?.kind === "call" && pick.step === step

/** The frames in which the row of `step` shows, in the slot or above it. */
const rowFrames = (frames: ReturnType<typeof play>, step: number) =>
  frames.filter((f) => showsCall(f.pick, step) || f.pinned.has(step))

describe("the live slot", () => {
  test("a call that ends in one frame never shows a row", () => {
    // The model thinks, runs a 50ms call, and thinks again.
    const call = { step: 1, open: 1000, end: 1050 }
    const frames = play(
      [call],
      (t) => (t < call.open ? 0 : t >= call.end ? call.end : null),
      2000,
    )
    expect(frames.some((f) => showsCall(f.pick, 1))).toBe(false)
    // Once "Thinking" shows, the slot keeps it through the call.
    const thought = frames.filter((f) => f.t >= FLIP_BACK_HOLD_MS)
    expect(thought.every((f) => f.pick?.kind === "thinking")).toBe(true)
    // The count goes up in the first frame after the call ended.
    const end = frames.find((f) => f.t >= call.end)
    expect(end?.counted).toBe(1)
  })

  test("a finished call stays at least the minimum display, and the count rises at once", () => {
    const call = { step: 1, open: 0, end: 400 }
    const frames = play([call], (t) => (t >= call.end ? call.end : null), 2000)
    const shown = frames.filter((f) => showsCall(f.pick, 1))
    const first = shown[0]?.t ?? 0
    const last = shown.at(-1)?.t ?? 0
    // The row stays for the minimum display time, within one frame.
    expect(last + 16 - first).toBeGreaterThanOrEqual(MIN_DISPLAY_MS)
    // Yet the call counts from the frame it ended, while its row lingers.
    const end = frames.find((f) => f.t >= call.end)
    expect(end?.counted).toBe(1)
    expect(showsCall(end?.pick ?? null, 1)).toBe(true)
  })

  test("a Bash row shows from its input when the first delta comes late", () => {
    // The browser got the first delta after the whole input: the stamp on
    // the delta must not hold the row back.
    const call = { step: 1, open: 0, input: 400, shown: 2000, end: 5000 }
    const frames = play([call], () => null, 3000)
    const first = frames.find((f) => showsCall(f.pick, 1))
    expect(first?.t).toBe(400)
  })

  test("a model line that turns out to be work does not drop Thinking for a frame", () => {
    // A call ran. The model thinks, writes a 4ms line, which is the reply
    // for that time, then starts a new call and thinks again. Before, the
    // slot forgot what it showed, and "Thinking" left for one frame and came
    // back.
    const a = { step: 1, open: 0, end: 400 }
    const b = { step: 2, open: 2010, end: 5000 }
    const line = { from: 2000, to: 2004 }
    let prev: SlotState = emptySlot
    const picks: { t: number; pick: SlotPick }[] = []
    for (let t = 0; t <= 4000; t += 4) {
      if (t >= line.from && t < line.to) {
        prev = replySlot(prev, t)
      } else {
        const section = sectionAt(t < b.open ? [a] : [a, b], t)
        prev = pickSlot({
          calls: (section?.entries ?? []).flatMap((e) =>
            e.kind === "call" ? [e.call] : [],
          ),
          thinking: t < b.open + 300 ? { since: a.end } : null,
          prev,
          now: t,
        }).state
      }
      picks.push({ t, pick: prev.pick })
    }
    expect(picks.find((p) => p.t === line.from - 4)?.pick?.kind).toBe(
      "thinking",
    )
    // The empty slot of the line holds for the minimum display, then the
    // slot goes on.
    const empty = picks.filter((p) => p.pick?.kind === "reply")
    expect(empty[0]?.t).toBe(line.from)
    expect((empty.at(-1)?.t ?? 0) + 4 - line.from).toBe(MIN_DISPLAY_MS)
    expect(picks.at(-1)?.pick).toMatchObject({ kind: "call", step: 2 })
  })

  test("a short thought between two calls does not flash Thinking", () => {
    // A ends at 400, the model thinks for 50ms, then B runs.
    const a = { step: 1, open: 0, end: 400 }
    const b = { step: 2, open: 450, end: 3000 }
    const frames = play(
      [a, b],
      (t) => (t >= a.end && t < b.open ? a.end : null),
      2000,
    )
    const shown = frames.filter((f) => f.t >= 300)
    expect(shown.some((f) => f.pick?.kind === "thinking")).toBe(false)
    expect(shown.every((f) => f.pick !== null)).toBe(true)
    expect(showsCall(frames.at(-1)?.pick ?? null, 2)).toBe(true)
  })
  test("parallel calls: each row shows for the minimum display, and a call that waits for the slot can skip it", () => {
    // A runs. B starts while A shows, and C ends while B holds the slot.
    const a = { step: 1, open: 0, end: 2000 }
    const b = { step: 2, open: 500, end: 3000 }
    const c = { step: 3, open: 1000, end: 1400 }
    const frames = play([a, b, c], () => null, 4000)
    const visible = (step: number) =>
      frames.filter((f) => showsCall(f.pick, step) || f.pinned.has(step))
    // C ended before the slot was free: it never draws.
    expect(visible(3)).toEqual([])
    for (const step of [1, 2]) {
      const shown = visible(step)
      const first = shown[0]?.t ?? 0
      const last = shown.at(-1)?.t ?? 0
      // One run of frames, with no gap, of at least the minimum display.
      expect(shown.length).toBe((last - first) / 16 + 1)
      expect(last + 16 - first).toBeGreaterThanOrEqual(MIN_DISPLAY_MS)
    }
    // B takes the slot only once A showed there for the minimum display.
    const aFirst = frames.find((f) => showsCall(f.pick, 1))?.t ?? 0
    const bFirst = frames.find((f) => showsCall(f.pick, 2))?.t ?? 0
    expect(bFirst - aFirst).toBeGreaterThanOrEqual(MIN_DISPLAY_MS)
    // A stays above B, and keeps its final state there after it ends.
    const ended = frames.find((f) => f.t >= a.end + MIN_DISPLAY_MS - 16)
    expect(ended?.pinned.has(1)).toBe(true)
  })

  test("a row whose result comes late still shows its final state for the minimum display", () => {
    // A ends at 290 on the runner, just before its row reveals, and the
    // page sees the result at 340. B then takes the slot, and A stays above.
    const a = { step: 1, open: 0, end: 290, seen: 340 }
    const b = { step: 2, open: 100, end: 3000 }
    const frames = play([a, b], () => null, 2000)
    const final = rowFrames(frames, 1).filter((f) => f.t >= a.seen)
    expect(final.length * 16).toBeGreaterThanOrEqual(MIN_DISPLAY_MS - 16)
  })

  test("a call that ended unseen does not keep the slot when the model stops", () => {
    // The model thinks, makes a 50ms call, then waits for an answer.
    const call = { step: 1, open: 1000, end: 1050 }
    const frames = play([call], (t) => (t < call.open ? 0 : null), 3000)
    expect(rowFrames(frames, 1)).toEqual([])
    const quiet = call.end + FLIP_BACK_HOLD_MS + 16
    expect(
      frames.filter((f) => f.t >= quiet).every((f) => f.pick === null),
    ).toBe(true)
  })

  test("a call keeps its final state in its place when a new section takes the slot", () => {
    // A ends at 500. At 700 the model starts a new line of text.
    const a = { step: 1, open: 0, end: 500 }
    const call = (t: number) =>
      sectionAt([a], t)?.entries.flatMap((e) =>
        e.kind === "call" ? [e.call] : [],
      ) ?? []
    let prev: SlotState = emptySlot
    const shown: number[] = []
    for (let t = 0; t <= 2000; t += 16) {
      const moved = t >= 700
      const { state, pinned } = pickSlot({
        calls: moved ? [] : call(t),
        others: moved ? call(t) : [],
        thinking: null,
        prev,
        now: t,
      })
      if (showsCall(state.pick, 1) || pinned.has(1)) shown.push(t)
      prev = state
    }
    expect(shown.at(-1)).toBeGreaterThanOrEqual(a.end + MIN_DISPLAY_MS - 16)
    expect(shown.length).toBe(((shown.at(-1) ?? 0) - (shown[0] ?? 0)) / 16 + 1)
  })

  test("a call that waited for the owner shows its row in the frame of the answer", () => {
    // The owner approved 150ms after the call opened, before its reveal, and
    // the call runs 50ms more. The card goes in the frame of the answer, so
    // the row takes its place then. Before, it waited for the result, and
    // the call showed nowhere for 17-50ms (the fast approve of
    // e2e/waiting-state.spec.ts on a loaded machine).
    const call = { step: 1, open: 0, end: 200 }
    const answer = 150
    const calls =
      sectionAt([call], answer)?.entries.flatMap((e) =>
        e.kind === "call"
          ? [{ ...e.call, step: { ...e.call.step, approval: approved } }]
          : [],
      ) ?? []
    const { state } = pickSlot({
      calls,
      thinking: null,
      prev: emptySlot,
      now: answer,
    })
    expect(showsCall(state.pick, 1)).toBe(true)
  })
})

const approved: StepApproval = {
  id: "approval-1",
  toolName: "demo.save_note",
  toolUseId: "tool-1",
  input: {},
  state: "approved",
  question: "Save the note?",
  effect: "",
  fields: [],
  body: null,
  reason: null,
  note: null,
  calls: 1,
  pullRequest: null,
  changes: null,
}
