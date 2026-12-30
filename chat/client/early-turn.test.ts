// Each test name is the bug that it guards, as docs/testing.md asks (thread
// screens issue 37).
import { describe, expect, test } from "bun:test"

import { sendCommand, type Outgoing } from "./composer"
import { turnKeys, withEarly } from "./early-turn"
import {
  initialThreadLog,
  type ThreadEntry,
  type ThreadLog,
} from "./thread-log"
import { threadTurns } from "./thread-turns"

import type { SessionEvent, SessionInfo } from "../protocol"

const thread = "11111111-1111-4111-8111-111111111111"
const sent: Outgoing = {
  command: sendCommand(thread, { id: "draft-1", text: "Hi" }, "auto"),
  state: "sending",
  reason: null,
}

function state(name: SessionInfo["state"]): SessionInfo {
  return {
    state: name,
    can: {
      send: { whileBusy: "queue", interrupt: true },
      cancel: name === "running",
      approvals: true,
      attachments: false,
    },
    options: [],
    queued: [],
  }
}

function entry(seq: number, event: Record<string, unknown>): ThreadEntry {
  return { seq, at: 1000 + seq, turn: "turn-1", event: event as SessionEvent }
}

const returned = entry(1, {
  type: "user.message",
  text: "Hi",
  draftId: "draft-1",
})

function log(name: SessionInfo["state"], entries: ThreadEntry[]): ThreadLog {
  return { ...initialThreadLog(), live: true, state: state(name), entries }
}

function shown(now: ThreadLog) {
  const view = withEarly(now, sent)
  const turns = threadTurns({ log: view.log, now: 2000 })
  return {
    done: view.done,
    turns: turns.map((turn, i) => ({
      key: turnKeys(turns)[i],
      text: turn.messages[0]?.text,
      working: turn.fold?.live === true,
    })),
  }
}

describe("a message that the owner sends", () => {
  test("a sent message jumps, or loses its Working line, as the stream returns it", () => {
    const turns = [{ key: "draft-1", text: "Hi", working: true }]
    // Before the stream returns it, then its entry with the old state, then
    // the state that runs: the view draws one turn, the same each time.
    expect(shown(log("idle", []))).toEqual({ done: false, turns })
    expect(shown(log("idle", [returned]))).toEqual({ done: false, turns })
    expect(shown(log("running", [returned]))).toEqual({ done: true, turns })
  })

  test("a turn that ended before its running state came works for good", () => {
    const end = entry(2, { type: "run.cancel", from: "running", step: null })
    const view = shown(log("idle", [returned, end]))
    expect(view.done).toBe(true)
    expect(view.turns[0]?.working).toBe(false)
  })
})
