// The tests of the restart rule (runner issue 04). Each test reads a log as
// the runner finds it after a restart, and checks what the rule does.
import { resultEventSchema, turnFailed } from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"

import { readLog } from "./read-log"
import { RESTART_SUBTYPE, restartRule } from "./rule"

import type { Entry } from "@jrnxf/tiller/chat/protocol"

import type { RestartInput, RestartPlan } from "./rule"

// The subtype of the result that the plan writes for a turn.
function subtypeOf(plan: RestartPlan, turn: string) {
  const end = plan.writes.find((write) => write.turn === turn)
  return resultEventSchema.parse(end?.events.at(-1)).subtype
}

// A log of one thread. Each helper adds one entry, with the next seq.
function log() {
  const entries: Entry[] = []
  const add = (turn: string | undefined, event: Entry["event"]) => {
    entries.push({ seq: entries.length + 1, at: entries.length, turn, event })
  }
  const api = {
    entries,
    message: (turn: string) => {
      add(turn, { type: "user.message", id: `m-${turn}`, text: "hi" })
      return api
    },
    runStart: (turn: string) => {
      add(turn, {
        type: "run.start",
        model: "a-model",
        tools: [],
        sessionId: "s-1",
        resumed: false,
      })
      return api
    },
    result: (turn: string) => {
      add(turn, { type: "result", status: "success" })
      return api
    },
    cancel: (turn: string) => {
      add(turn, { type: "run.cancel", from: "running", step: null })
      return api
    },
    approval: (turn: string, id: string) => {
      add(turn, {
        type: "approval",
        id,
        step: null,
        toolName: "demo.save_note",
        toolUseId: `u-${id}`,
        input: {},
        reason: null,
        question: "Save the note?",
        effect: "It saves a note.",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
      })
      return api
    },
    answer: (turn: string, id: string) => {
      add(turn, { type: "approval.update", id, state: "approved", note: null })
      return api
    },
    question: (turn: string, id: string) => {
      add(turn, {
        type: "question",
        id,
        step: null,
        toolUseId: `u-${id}`,
        questions: [
          {
            question: "Which library?",
            header: "Library",
            options: [
              { label: "date-fns", description: "Small." },
              { label: "Temporal", description: "Built in." },
            ],
            multiSelect: false,
          },
        ],
        state: "pending",
      })
      return api
    },
    secret: (turn: string, id: string) => {
      add(turn, {
        type: "secret.request",
        id,
        step: null,
        toolUseId: `u-${id}`,
        label: "GitHub token",
        reason: "For gh api.",
        fields: [
          { name: "token", label: "Token", secret: true, optional: false },
        ],
        key: "a-public-key",
        state: "pending",
      })
      return api
    },
    decline: (turn: string, id: string) => {
      add(turn, { type: "secret.update", id, state: "declined", given: [] })
      return api
    },
    skip: (turn: string, id: string) => {
      add(turn, {
        type: "question.update",
        id,
        state: "skipped",
        answers: null,
      })
      return api
    },
  }
  return api
}

// The input after a restart in which the thread can resume: the setting is
// on, the driver saved its data, and no recovery came before this one.
function input(
  entries: Entry[],
  over: Partial<Omit<RestartInput, "cut" | "hasRunStart">> = {},
): RestartInput {
  return {
    ...readLog(entries),
    recoveries: 0,
    resumeCutTurn: true,
    hasDriverData: true,
    ...over,
  }
}

describe("the restart rule", () => {
  test("a turn that the owner cancelled starts again after a restart", () => {
    // The cancel of t1 started t2 from the queue. The runner stopped before
    // the driver ended t1, and while t2 ran.
    const entries = log()
      .message("t1")
      .runStart("t1")
      .cancel("t1")
      .message("t2")
      .runStart("t2").entries

    const plan = restartRule(input(entries))

    expect(plan.end).toEqual(["t1"])
    expect(plan.ran).toEqual({ kind: "resume", turn: "t2" })
  })

  test("a cancelled turn with no result keeps no result after a restart", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1")
      .cancel("t1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({ kind: "none" })
    expect(plan.writes).toHaveLength(1)
    const [end] = plan.writes
    expect(end?.turn).toBe("t1")
    expect(end?.events.slice(0, -1)).toEqual([
      { type: "approval.update", id: "a1", state: "cancelled", note: null },
    ])
    const result = resultEventSchema.parse(end?.events.at(-1))
    expect(result).toMatchObject({
      status: "error",
      terminalReason: "runner_restart",
      subtype: RESTART_SUBTYPE.cancel,
    })
  })

  test("a thread that waits for an approval answers it by itself after a restart", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.approval,
    })
    // The approval closes before the result, so no answer can reach a dead
    // turn, and the result stays the last event of the turn.
    expect(plan.writes[0]?.events.slice(0, -1)).toEqual([
      { type: "approval.update", id: "a1", state: "cancelled", note: null },
    ])
    expect(subtypeOf(plan, "t1")).toBe(RESTART_SUBTYPE.approval)

    // An approval entry of an older shape, with only its id, still waits.
    const old = log().message("t2").runStart("t2").entries
    old.push({
      seq: old.length + 1,
      at: old.length,
      turn: "t2",
      event: { type: "approval", id: "a2", state: "pending" } as Entry["event"],
    })
    expect(restartRule(input(old)).ran).toMatchObject({ kind: "wait" })
  })

  // Bug: after a restart the agent goes on alone past a question that only
  // the owner can answer, or the card stays open with no turn to take the
  // answer.
  test("a thread that waits for a question closes it and waits after a restart", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .question("t1", "q1")
      .question("t1", "q2")
      .skip("t1", "q2").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.approval,
    })
    expect(plan.writes[0]?.events.slice(0, -1)).toEqual([
      { type: "question.update", id: "q1", state: "cancelled", answers: null },
    ])
  })

  // Bug: after a restart the agent goes on alone past a secret card, or the
  // card stays open, and its key died with the process, so no answer opens.
  test("a thread that waits for a secret card closes it and waits after a restart", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .secret("t1", "s1")
      .decline("t1", "s1")
      .secret("t1", "s2").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.approval,
    })
    expect(plan.writes[0]?.events.slice(0, -1)).toEqual([
      { type: "secret.update", id: "s2", state: "cancelled", given: [] },
    ])
  })

  test("an approval that got its answer counts as open", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1")
      .answer("t1", "a1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({ kind: "resume", turn: "t1" })
    expect(subtypeOf(plan, "t1")).toBe(RESTART_SUBTYPE.resume)
  })

  test("an approval left open by a cancelled turn makes a later cut turn wait", () => {
    // t1 ended with its result, but its approval stayed pending in the log.
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1")
      .cancel("t1")
      .result("t1")
      .message("t2")
      .runStart("t2").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({ kind: "resume", turn: "t2" })
  })

  test("a thread that crashes at each start resumes for ever", () => {
    const entries = log().message("t1").runStart("t1").entries

    expect(restartRule(input(entries, { recoveries: 2 })).ran).toEqual({
      kind: "resume",
      turn: "t1",
    })
    const plan = restartRule(input(entries, { recoveries: 3 }))
    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.limit,
    })
    expect(subtypeOf(plan, "t1")).toBe(RESTART_SUBTYPE.limit)
  })

  test("a turn cut with the setting off resumes by itself", () => {
    const entries = log().message("t1").runStart("t1").entries

    const plan = restartRule(input(entries, { resumeCutTurn: false }))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.setting,
    })
  })

  test("a turn that ended with its result counts as cut", () => {
    const entries = log().message("t1").runStart("t1").result("t1").entries

    const plan = restartRule(input(entries))

    expect(plan).toEqual({ end: [], ran: { kind: "none" }, writes: [] })
  })

  test("a crash after the user message and before run.start leaves the thread stuck", () => {
    const entries = log().message("t1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.noSession,
    })
  })

  test("a first turn cut before its session was saved resumes with no session", () => {
    const entries = log().message("t1").runStart("t1").entries

    const plan = restartRule(input(entries, { hasDriverData: false }))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.noSession,
    })
    // With no session, the setting is not why it waits: no setting resumes it.
    const off = restartRule(
      input(entries, { hasDriverData: false, resumeCutTurn: false }),
    )
    expect(subtypeOf(off, "t1")).toBe(RESTART_SUBTYPE.noSession)
  })
})

// The restart subtypes live in this rule, in the rule of a failed turn and
// in the owner label. The record names each subtype, so a new one fails
// the typecheck until it says whether its turn failed.
test("the rule of a failed turn classifies each restart subtype", () => {
  const failed: Record<keyof typeof RESTART_SUBTYPE, boolean> = {
    cancel: false,
    resume: false,
    approval: false,
    limit: false,
    setting: false,
    noSession: true,
  }
  for (const [key, subtype] of Object.entries(RESTART_SUBTYPE)) {
    const end = {
      status: "error" as const,
      subtype,
      cancelled: false,
      denied: false,
      limited: false,
    }
    expect({ key, failed: turnFailed(end) }).toEqual({
      key,
      failed: failed[key as keyof typeof RESTART_SUBTYPE],
    })
  }
})
