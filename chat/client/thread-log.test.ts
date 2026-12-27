import { expect, test } from "bun:test"

import { initialThreadLog, reduceThreadLog } from "./thread-log"

import type { SessionFrame, SessionInfo, SlashCommand } from "../protocol"

const idle: SessionInfo = {
  state: "idle",
  can: { send: false, cancel: false, approvals: false, attachments: false },
  options: [],
  queued: [],
}

const review: SlashCommand[] = [
  { name: "review", description: "Review the diff.", source: "agent" },
]

// Runner issue 55: a runner sends the slash command list only when it
// changes, and marks a frame with no list. A reader that took such a frame
// as "no commands" would empty the slash menu at the end of each turn.
test("a session frame marked kept keeps the slash commands, and a frame with no mark clears them", () => {
  let log = reduceThreadLog(initialThreadLog(), {
    type: "frame",
    frame: { type: "session", ...idle, commands: review },
  })
  log = reduceThreadLog(log, {
    type: "frame",
    frame: { type: "session", ...idle, state: "running", commandsKept: true },
  })
  expect(log.state?.state).toBe("running")
  expect(log.state?.commands).toEqual(review)

  // The hub, and a runner of an older version, mark nothing.
  log = reduceThreadLog(log, {
    type: "frame",
    frame: { type: "session", ...idle },
  })
  expect(log.state?.commands).toBeUndefined()
})

// The hub sends a live frame at once, and the `step.start` only after its copy
// holds it. The bug: a phone that follows a live thread shows a reply with no
// first words until the step ends.
test("words that come before the start of their step show once it starts, and never twice", () => {
  const entry = (seq: number, event: Record<string, unknown>) =>
    ({
      type: "event",
      cursor: `log:${seq}`,
      event: { ...event, seq, loggedAt: seq, turnId: "turn-1" },
    }) as unknown as SessionFrame
  const words = (text: string): SessionFrame => ({
    type: "delta",
    kind: "text",
    step: 1,
    text,
  })
  const start = entry(1, { type: "step.start", step: 1, kind: "text" })
  const play = (...frames: SessionFrame[]) => {
    const log = reduceThreadLog(initialThreadLog(), {
      type: "frames",
      frames: frames.map((frame) => ({ frame, at: 1 })),
    })
    expect(log.early).toEqual([])
    return log.turns.get("turn-1")?.steps.map((step) => step.text)
  }
  expect(play(words("The "), words("login "), start, words("form"))).toEqual([
    "The login form",
  ])

  // The step ends before its start arrives, and a late word comes after it.
  const end = entry(2, {
    type: "step.end",
    step: 1,
    kind: "text",
    status: "done",
    durationMs: 1,
    text: "The login form.",
  })
  expect(play(words("The "), start, end, words("login "))).toEqual([
    "The login form.",
  ])

  // The stream ends and opens again: its snapshot holds the words of before.
  const open: SessionFrame = {
    type: "snapshot",
    open: {
      block: { step: 1, kind: "text", text: "The login " },
      toolOutputs: [],
    },
  }
  const clock: SessionFrame = { type: "clock", now: 1 }
  expect(play(words("The "), clock, open, start, words("form"))).toEqual([
    "The login form",
  ])
  expect(play(words("The "), clock, start, words("form"))).toEqual(["form"])
})
