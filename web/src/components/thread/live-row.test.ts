import {
  initialThreadLog,
  reduceThreadLog,
  threadTurns,
  type LiveRow,
  type ThreadLog,
} from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { GIVE_WAY_MS, holdLive, type LiveHold } from "./live-hold"
import { drawnRow, liveDraw, liveWant, sameWords } from "./live-want"
import { MIN_DISPLAY_MS, REVEAL_MS } from "@/components/chat/live-timing"

// The bug: a fast call right after a text never showed in the live row. The
// row said "Thinking" when the call opened, and held it 600ms, so a call
// whose input came in that hold and that ran for less than the rest of it
// was lost: the Read after a text in a real turn of seven calls, in 3 of 3
// runs. So this plays the turn through the view model, the want of the row
// and the hold rule, at each event, clock tick and timer, as the view does,
// for each input time, run length and clock phase.

type Body = { type: string } & Record<string, unknown>
type Event = { at: number; body: Body } | { at: number; delta: string }

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

/**
 * A thought of 300ms, a text of `textMs` (none at 0), a Read that opens 3ms
 * after the step before it ends, gets its input `inputMs` after its open and
 * runs `runMs`, then a thought of 1997ms and the end of the turn.
 */
function turn(textMs: number, inputMs: number, runMs: number) {
  const said = 300 + textMs
  const open = said + 3
  const input = open + inputMs
  const end = input + runMs
  const text: Event[] = [
    { at: 300, body: { type: "step.start", step: 2, kind: "text" } },
    { at: 300, delta: "I read the file now." },
    {
      at: said,
      body: {
        type: "step.end",
        step: 2,
        kind: "text",
        status: "done",
        durationMs: textMs,
        text: "I read the file now.",
      },
    },
  ]
  const events: Event[] = [
    { at: 0, body: { type: "user.message", text: "Look at it" } },
    {
      at: 0,
      body: {
        type: "run.start",
        model: "claude-opus-5-5",
        tools: ["Read"],
        sessionId: "s",
        resumed: false,
      },
    },
    { at: 0, body: { type: "step.start", step: 1, kind: "thinking" } },
    {
      at: 300,
      body: {
        type: "step.end",
        step: 1,
        kind: "thinking",
        status: "done",
        durationMs: 300,
      },
    },
    ...(textMs === 0 ? [] : text),
    {
      at: open,
      body: {
        type: "step.start",
        step: 3,
        kind: "tool",
        toolName: "Read",
        toolUseId: "t3",
      },
    },
    {
      at: input,
      body: {
        type: "tool.input",
        step: 3,
        toolName: "Read",
        toolUseId: "t3",
        input: { file_path: "src/a.ts" },
      },
    },
    {
      at: end,
      body: {
        type: "tool.result",
        step: 3,
        toolUseId: "t3",
        isError: false,
        output: "ok",
      },
    },
    {
      at: end,
      body: {
        type: "step.end",
        step: 3,
        kind: "tool",
        status: "done",
        durationMs: runMs,
      },
    },
    { at: end + 3, body: { type: "step.start", step: 4, kind: "thinking" } },
    {
      at: end + 2000,
      body: {
        type: "step.end",
        step: 4,
        kind: "thinking",
        status: "done",
        durationMs: 1997,
      },
    },
    {
      at: end + 2030,
      body: {
        type: "result",
        status: "success",
        subtype: "success",
        stopReason: null,
        terminalReason: null,
        totalCostUsd: null,
        costIsEstimate: true,
        usage: tokens,
        text: null,
        structuredOutput: null,
        errors: [],
      },
    },
  ]
  const thinking: [number, number][] = [
    [0, 300],
    [end + 3, end + 2000],
  ]
  const opens = new Map([
    [1, 0],
    [3, open],
    [4, end + 3],
  ])
  return { events, said, thinking, opens, last: end + 2030 }
}

function apply(log: ThreadLog, event: Event, seq: number): ThreadLog {
  if ("delta" in event) {
    return reduceThreadLog(log, {
      type: "frame",
      frame: { type: "delta", kind: "text", step: 2, text: event.delta },
    })
  }
  const body: Body = { ...event.body, seq, loggedAt: event.at, turnId: "a" }
  return reduceThreadLog(log, {
    type: "frame",
    frame: { type: "event", cursor: `log:${seq}`, event: body },
  })
}

/**
 * What the row draws over time: each change, with its time. The view draws
 * again on each event, on each tick of its 1s clock (at `phase` in each
 * second), and when the timer of the hold wakes, 1ms past its edge. `times`
 * is each draw of a label, its slot or its close, with the ms it shows.
 * `over` is each draw that shows more time than its step has run.
 * `lag` sets the clock of the page back by that much at the input of the
 * call, as a clock frame that comes late does (`clockOffsetMs`).
 */
function play(
  textMs: number,
  inputMs: number,
  runMs: number,
  phase: number,
  lag = 0,
) {
  const { events, said, thinking, opens, last } = turn(textMs, inputMs, runMs)
  let log = initialThreadLog()
  let clock = 0
  let prev: LiveHold<LiveRow | null> | null = null
  let wake: number | null = null
  let index = 0
  let tick = phase
  let offset = 0
  const drawn: { at: number; label: string }[] = []
  const times: { at: number; step: number; ms: number }[] = []
  const over: string[] = []
  let lastRow: LiveRow | null = null
  for (let at = 0; at <= last + 1000;) {
    while (index < events.length && (events[index]?.at ?? Infinity) <= at) {
      const event = events[index]
      index += 1
      if (event !== undefined) log = apply(log, event, index)
      if (event !== undefined && "body" in event) {
        if (event.body.type === "tool.input") offset = -lag
      }
    }
    if (at >= tick) {
      clock = at
      tick += 1000
    }
    const view = threadTurns({ log, now: clock + offset }).at(-1)
    if (view === undefined) throw new Error("no turn")
    const want = liveWant(view)
    const {
      state,
      wakeAt,
    }: { state: LiveHold<LiveRow | null>; wakeAt: number | null } = holdLive(
      prev,
      want,
      at,
      sameWords,
    )
    prev = state
    wake = wakeAt === null ? null : wakeAt + 1
    const { shown } = state
    // The ms of the row, as the live step draws it: the label, the faded
    // slot, or the row that closes at the end.
    const draw = liveDraw(state, want)
    lastRow = drawnRow(lastRow, draw.row)
    if (draw.mode !== "none" && lastRow !== null) {
      const { step, ms } = lastRow
      if (times.at(-1)?.ms !== ms) times.push({ at, step, ms })
      const ran = at - (opens.get(step) ?? 0)
      if (ms > ran) over.push(`${at}: step ${step} ${ms} for ${ran}`)
    }
    const label =
      shown.kind === "label" && shown.value !== null
        ? `${shown.value.verb} ${shown.value.argument}`.trim()
        : shown.kind
    if (drawn.at(-1)?.label !== label) drawn.push({ at, label })
    at = Math.min(events[index]?.at ?? Infinity, tick, wake ?? Infinity)
  }
  return { drawn, said, thinking, times, over }
}

// Value: the model, the want of the row and the hold rule each have tests,
// but the call is lost only by how they meet: the clock of the model, the
// wait after a text, and the holds. One timing passed while the band of
// lost calls only moved, so this sweeps the input time and the clock phase.
// About 3.5s on an idle machine and up to 7.6s at a load of about 20, past bun's 5s default.
test("a call that lasts its reveal always shows, no label shows while a text streams, Thinking only while a thought streams, and the clock counts the step alone and never goes back", () => {
  const lost: string[] = []
  const short: string[] = []
  const overText: string[] = []
  const overThought: string[] = []
  const back: string[] = []
  const over: string[] = []
  for (const textMs of [0, 277, 2000]) {
    for (const runMs of [33, 97, 196, 354]) {
      for (let inputMs = 100; inputMs <= 3000; inputMs += 25) {
        for (let phase = 0; phase < 1000; phase += 100) {
          const run = play(textMs, inputMs, runMs, phase)
          const { drawn, said, thinking } = run
          const name = `text ${textMs}ms, input ${inputMs}ms, run ${runMs}ms, phase ${phase}ms`
          // The clock of a step never goes back: not as a label holds in a
          // gap, not in the faded slot, and not as the row closes at the end.
          // A label that held drew the ms of its first show, back by as long
          // as it had been up.
          for (const [i, { at, step, ms }] of run.times.entries()) {
            const before = run.times[i - 1]
            if (before?.step === step && ms < before.ms) {
              back.push(`${name}: ${before.ms} to ${ms} at ${at}`)
            }
          }
          // Bug: each step showed the time of the whole turn.
          over.push(...run.over.map((entry) => `${name}: ${entry}`))
          const read = drawn.some(({ label }) => label.startsWith("Read"))
          if (inputMs + runMs > REVEAL_MS && !read) lost.push(name)
          for (const [i, { at, label }] of drawn.entries()) {
            const after = drawn[i + 1]
            // No label shows for less than one fixation.
            const word = !["text", "quiet", "end"].includes(label)
            if (word && after !== undefined && after.at - at < GIVE_WAY_MS) {
              short.push(`${name}: ${label}`)
            }
            // The text takes the place of the row in its first frame, and no
            // label comes back while it streams.
            if (textMs > 0 && at >= 300 && at < said) {
              if (at !== 300 || label !== "text")
                overText.push(`${name}: ${at}`)
            }
            // "Thinking" first draws while a thought streams, and leaves at
            // most one hold after the last thought it spans ends. Two thoughts
            // with a gap under the reveal between them keep one row.
            if (label === "Thinking") {
              const until = after?.at ?? Infinity
              const start = thinking.some(([from, to]) => at >= from && at < to)
              const spans = thinking.findLast(([from]) => from < until)
              const gaps = thinking.some(
                ([, to], j) =>
                  to >= at &&
                  to < until &&
                  (thinking[j + 1]?.[0] ?? Infinity) - to > REVEAL_MS &&
                  until > to + MIN_DISPLAY_MS,
              )
              if (
                !start ||
                gaps ||
                spans === undefined ||
                until > spans[1] + MIN_DISPLAY_MS
              ) {
                overThought.push(`${name}: ${at}-${until}`)
              }
            }
          }
        }
      }
    }
  }
  expect(lost).toEqual([])
  expect(short).toEqual([])
  expect(overText).toEqual([])
  expect(overThought).toEqual([])
  expect({ back: back.slice(0, 3), over: over.slice(0, 3) }).toEqual({
    back: [],
    over: [],
  })
}, 30_000)

// Value: a clock frame that comes late sets the clock of the page back, and
// the time of the step with it. The row keeps its highest time
// (`drawnRow`), so its clock does not go back.
test("the clock of the row never goes back when a late clock frame sets the clock of the page back", () => {
  const back: string[] = []
  for (const lag of [100, 400, 900]) {
    for (const inputMs of [100, 700, 1500]) {
      for (let phase = 0; phase < 1000; phase += 100) {
        const run = play(277, inputMs, 1200, phase, lag)
        for (const [i, { at, step, ms }] of run.times.entries()) {
          const before = run.times[i - 1]
          if (before?.step === step && ms < before.ms) {
            back.push(
              `lag ${lag}ms, input ${inputMs}ms, phase ${phase}ms: ${before.ms} to ${ms} at ${at}`,
            )
          }
        }
      }
    }
  }
  expect(back.slice(0, 3)).toEqual([])
})
