import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import {
  needsYouOf,
  threadSummarySchema,
  turnFailed,
  type Entry,
  type SessionState,
} from "../protocol"
import { openCardOf } from "./open-card"
import {
  countsAsNeedsYou,
  ownerFactsOf,
  ownerOf,
  type OwnerInput,
  type OwnerLabel,
} from "./owner-label"
import {
  failedRun,
  OWNER_FALLBACK_CASES,
  OWNER_TABLE_CASES,
  pr,
  SIX_PM,
  type Shown,
} from "./owner-label.fixtures"
import { ownerInputOf } from "./threads/needs-you"
import { fixtureThreads, NOW } from "./threads/summaries.fixtures"

// The texts and the actions of the owner label are a contract: the table of
// thread screens spec 5.8 fixes them. The case inputs of the two tables
// live in owner-label.fixtures.ts, which the band model test reads too.

function shown(input: OwnerInput): Shown {
  const owner = ownerOf({ timeZone: "UTC", ...input })
  return {
    who: owner.who,
    label: owner.label,
    text: owner.text,
    actions: owner.actions.map((action) => action.label),
  }
}

test("each row of the owner label table gives its label, text and actions, in its order", () => {
  for (const [name, input, want] of OWNER_TABLE_CASES) {
    expect({ name, ...shown(input) }).toEqual({ name, ...want })
  }
})

test("each row of the fallback table for a row with no stream gives its label", () => {
  for (const [name, input, want] of OWNER_FALLBACK_CASES) {
    expect({ name, ...shown(input) }).toEqual({ name, ...want })
  }
})

/** The cases of a failed turn. A failed check of a pull request is not one. */
const FAILED_TURN = new Set(["failed", "failed-unseen", "failed-check-unseen"])

/**
 * The state that the runner gives a row of the table: `failed` by the rule
 * of a failed turn, from the facts of its last turn (runner/thread/host.ts).
 */
function runnerState(input: OwnerInput): SessionState {
  const result = input.lastResult ?? null
  if (input.state !== "idle" || result === null) return input.state
  const failed = turnFailed({
    status: result.status,
    subtype: result.subtype,
    cancelled: result.cancelled === true,
    denied: input.lastCardAnswer?.answer === "deny",
    limited: input.limit != null,
  })
  return failed ? "failed" : "idle"
}

// The runner sets `failed` by the rule that the owner label derives it with,
// so the row of the list (the summary alone) and the thread view (the log)
// agree on a failed turn, and the thread view says what it said before the
// runner set the state.
test("a row from the summary alone agrees with the row from the log on a failed turn", () => {
  for (const [name, input] of OWNER_TABLE_CASES) {
    const state = runnerState(input)
    const before = ownerOf(input)
    const log = ownerOf({ ...input, state })
    const summary = ownerOf({
      state,
      ...(input.lastSeq === undefined ? {} : { lastSeq: input.lastSeq }),
      ...(input.seenSeq === undefined ? {} : { seenSeq: input.seenSeq }),
    })
    expect({ name, log: log.case }).toEqual({ name, log: before.case })
    expect({ name, failed: FAILED_TURN.has(summary.case) }).toEqual({
      name,
      failed: FAILED_TURN.has(log.case),
    })
    if (FAILED_TURN.has(log.case)) {
      expect({ name, who: summary.who }).toEqual({ name, who: log.who })
    }
  }
})

// --- From the entries of a thread -------------------------------------------

let seq = 0
function entry(turn: string | undefined, event: Entry["event"]): Entry {
  seq += 1
  return { seq, at: seq * 1000, ...(turn === undefined ? {} : { turn }), event }
}

function approval(turn: string, id: string, toolName = "pr.open"): Entry {
  return entry(turn, {
    type: "approval",
    id,
    step: 1,
    toolName,
    toolUseId: `use-${id}`,
    input: {},
    reason: null,
    question: `Wants to run ${toolName}`,
    effect: "",
    fields: [],
    body: null,
    calls: 1,
    state: "pending",
  })
}

function answered(turn: string, id: string, state: string): Entry {
  return entry(turn, { type: "approval.update", id, state, note: null })
}

function result(turn: string, status: string, subtype: string): Entry {
  return entry(turn, {
    type: "result",
    status,
    subtype,
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {},
    text: null,
    structuredOutput: null,
    errors: [],
  })
}

function message(turn: string): Entry {
  return entry(turn, { type: "user.message", text: "Go on." })
}

function fromStream(
  state: SessionState,
  entries: Entry[],
  more: Partial<OwnerInput> = {},
): OwnerLabel {
  const facts = ownerFactsOf(entries)
  return ownerOf({ state, seenSeq: facts.lastSeq, ...facts, ...more })
}

// Bug: the cards and the rows showed Approve and Deny on a card that the end
// of its turn had cancelled, and the runner refused the answer.
test("a cancelled approval keeps its buttons", () => {
  const entries = [
    message("t1"),
    approval("t1", "a1"),
    answered("t1", "a1", "cancelled"),
  ]
  expect(openCardOf(entries)).toBeNull()

  const open = [message("t2"), approval("t2", "a2"), approval("t2", "a3")]
  expect(openCardOf(open)?.id).toBe("a3")
})

test("a deny gives Stopped only when the result after it is an error", () => {
  const deny = [
    message("t1"),
    approval("t1", "a1"),
    answered("t1", "a1", "denied"),
  ]

  const stopped = fromStream("idle", [
    ...deny,
    result("t1", "error", "error_during_execution"),
  ])
  expect([stopped.who, stopped.label, stopped.text]).toEqual([
    "none",
    "Stopped",
    "You denied pr.open",
  ])

  // The agent found another way after the deny.
  const clean = fromStream("idle", [
    ...deny,
    result("t1", "success", "success"),
  ])
  expect(clean.label).toBe("Done")

  // The turn of the deny has no result yet.
  const open = fromStream("running", [
    message("t0"),
    result("t0", "success", "success"),
    ...deny,
  ])
  expect(open.label).toBe("Agent working")

  // A deny in an earlier turn, then a failed turn with no card.
  const later = fromStream(
    "idle",
    [
      ...deny,
      result("t1", "success", "success"),
      message("t2"),
      result("t2", "error", "error_during_execution"),
    ],
    { seenSeq: 0 },
  )
  expect([later.label, later.text]).toEqual(["Needs you", "The run failed"])
})

// Bug: a stop of the owner, which ends the turn with an error, showed as a
// failed run with Retry, and later as "Done", as if the work was complete.
test("a turn the owner stopped shows as failed or as done", () => {
  const owner = fromStream(
    "idle",
    [
      message("t1"),
      entry("t1", { type: "run.cancel", from: "running", step: 2 }),
      result("t1", "error", "driver_stopped"),
    ],
    { seenSeq: 0 },
  )
  expect([owner.who, owner.label]).toEqual(["none", "Stopped"])

  // Bug: a stop of the last turn hid a later stop of the host (state failed).
  const host = fromStream(
    "failed",
    [
      message("t1"),
      entry("t1", { type: "run.cancel", from: "running", step: 2 }),
      result("t1", "error", "driver_stopped"),
    ],
    { seenSeq: 0 },
  )
  expect([host.who, host.label]).toEqual(["you", "Needs you"])
})

// Bug: the runner ends a failed turn as idle, so the label read it as done.
test("a failed runner turn in the state idle shows Done", () => {
  const entries = [
    message("t1"),
    result("t1", "error", "error_during_execution"),
  ]
  const unseen = fromStream("idle", entries, { seenSeq: 0 })
  expect([unseen.who, unseen.label]).toEqual(["you", "Needs you"])
  const seen = fromStream("idle", entries)
  expect([seen.who, seen.label]).toEqual(["none", "Failed"])

  // A cut turn with no session counts as failed: it gets Retry.
  const cut = fromStream("idle", [
    message("t2"),
    result("t2", "error", "runner_restart_no_session"),
  ])
  expect(cut.actions.map((action) => action.command)).toEqual([
    { type: "turn.retry" },
  ])
})

// Bug: a failed run dropped out of the "needs you" count before the owner
// opened it, or stayed in it after.
test("a failed run that the owner saw still counts as needs you", () => {
  const unseen = ownerOf({ state: "failed", lastSeq: 20, seenSeq: 11 })
  expect(countsAsNeedsYou(unseen, false)).toBe(true)
  expect(countsAsNeedsYou(unseen, true)).toBe(false)

  const seen = ownerOf({ state: "failed", lastSeq: 20, seenSeq: 20 })
  expect(countsAsNeedsYou(seen, false)).toBe(false)
})

test("a cut turn that waits never gives The run failed or Retry, also in the state failed", () => {
  for (const subtype of ["runner_restart_limit", "runner_restart_approval"]) {
    const owner = ownerOf({
      state: "failed",
      lastSeq: 9,
      seenSeq: 2,
      lastResult: { status: "error", subtype },
    })
    expect(owner.label).toBe("Needs you")
    expect(owner.text).not.toBe("The run failed")
    expect(owner.actions.map((action) => action.kind)).toEqual(["open"])
  }
})

test("a limit stop reads the rejected sample of the turn of the last result", () => {
  const owner = fromStream(
    "idle",
    [
      message("t1"),
      entry("t1", {
        type: "rate_limit.sample",
        window: "seven_day_opus",
        utilization: 1,
        resetsAt: SIX_PM,
        status: "rejected",
      }),
      result("t1", "error", "error_during_execution"),
    ],
    { timeZone: "UTC" },
  )
  expect([owner.label, owner.text]).toEqual([
    "Needs you",
    "Weekly limit · resets 6:00 PM",
  ])
  expect(owner.actions.map((action) => action.kind)).toEqual(["open"])
})

// Bug: the owner saw "Needs you" on a check that an agent already fixes.
test("a failed check that the agent fixes shows as Needs you", () => {
  const owner = ownerOf({
    state: "running",
    pullRequests: [
      pr(214, [["e2e", "failed"]], { fixer: "agent", tries: 2, triesLimit: 3 }),
      pr(216, [["test", "passed"]]),
    ],
  })
  expect([owner.who, owner.label]).toEqual(["agent", "Agent fixing"])
  expect(owner.actions.map((action) => action.label)).toEqual(["Merge #216"])
})

// Bug: a stuck pull request took the label while the agent still worked on
// the thread.
test("a stuck pull request hides behind a running turn of another task", () => {
  const stuck = [pr(33, [["test", "failed"]])]
  expect(ownerOf({ state: "running", pullRequests: stuck }).label).toBe(
    "Agent working",
  )
  expect(ownerOf({ state: "idle", pullRequests: stuck }).label).toBe(
    "Needs you",
  )
})

test("only a failed check on a pull request gives Ask to fix, and a failed turn with none gives Retry", () => {
  const saw = {
    state: "idle",
    lastResult: failedRun,
    lastSeq: 5,
    seenSeq: 5,
  } as const

  const withCheck = ownerOf({
    ...saw,
    pullRequests: [pr(33, [["test", "failed"]])],
  })
  expect([withCheck.who, withCheck.label, withCheck.text]).toEqual([
    "you",
    "Needs you",
    "test failed on #33",
  ])
  expect(
    withCheck.actions.map((action) => [action.label, action.command]),
  ).toEqual([
    [
      "Ask to fix #33",
      { type: "message.send", text: "Fix the failed test check on #33." },
    ],
  ])

  const without = ownerOf(saw)
  expect(
    without.actions.map((action) => [action.label, action.command]),
  ).toEqual([["Retry", { type: "turn.retry" }]])
})

test("a choice of a one-question card answers it in place, and a card of more questions opens the thread", () => {
  const card = OWNER_TABLE_CASES.find(
    ([name]) => name === "a question card is open",
  )?.[1].openCard
  if (card?.kind !== "question") throw new Error("No question case.")
  const one = ownerOf({ state: "waiting", openCard: card })
  expect(one.actions.map((action) => action.command)).toEqual([
    {
      type: "question.answer",
      question: "q1",
      answer: { answers: [{ labels: ["Run it now"] }] },
    },
    {
      type: "question.answer",
      question: "q1",
      answer: { answers: [{ labels: ["Wait for tonight"] }] },
    },
  ])
  // The button shows a plain text. The answer keeps the label of the agent,
  // because the runner knows only that one.
  const coded = ownerOf({
    state: "waiting",
    openCard: { ...card, choices: ["Run `migrate` now"] },
  })
  expect(coded.actions).toMatchObject([
    {
      label: "Run migrate now",
      command: { answer: { answers: [{ labels: ["Run `migrate` now"] }] } },
    },
  ])
  const [first] = card.questions
  if (first === undefined) throw new Error("No question.")
  const two = ownerOf({
    state: "waiting",
    openCard: {
      ...card,
      questions: [first, { ...first, question: "And where?" }],
    },
  })
  expect(two.actions.map((action) => action.command)).toEqual([null, null])
})

/** Each summary of the protocol fixtures, by its file and line. */
function protocolSummaries() {
  const dir = join(import.meta.dir, "../../tests/fixtures/protocol")
  return readdirSync(dir)
    .filter((file) => /^summaries\.(.*\.)?valid\.jsonl$/.test(file))
    .flatMap((file) =>
      readFileSync(join(dir, file), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line, index) => ({
          name: `${file}:${index + 1}`,
          file,
          summary: threadSummarySchema.parse(JSON.parse(line)),
        })),
    )
}

// Bug: the needs-you mark of the wire and the row label differ, so the push
// of the runner counts a thread that the row of the app
// does not, or misses one that it does (protocol spec 5.18 and 5.24, item 6).
test("the needs-you mark of the wire and the row label differ", () => {
  const rows: { name: string; mark: boolean; you: boolean }[] = []
  for (const [name, input] of [...OWNER_TABLE_CASES, ...OWNER_FALLBACK_CASES]) {
    if (input.openCard != null) continue
    const seen = {
      seenSeq: input.seenSeq ?? 0,
      ...(input.now === undefined ? {} : { now: input.now }),
    }
    const mark = needsYouOf({ ...input, seq: input.lastSeq ?? 0 }, seen)
    rows.push({ name, mark, you: ownerOf(input).who === "you" })
  }
  for (const row of fixtureThreads()) {
    const seen = { seenSeq: row.seenSeq ?? 0, now: NOW }
    const you = ownerOf(ownerInputOf(row, seen)).who === "you"
    rows.push({ name: row.title ?? row.id, mark: needsYouOf(row, seen), you })
  }
  for (const { name, file, summary } of protocolSummaries()) {
    const you =
      ownerOf(ownerInputOf(summary, { seenSeq: summary.seenSeq ?? 0 })).who ===
      "you"
    const mark = needsYouOf(summary)
    rows.push({ name, mark, you })
    // The needs-you file holds the mark that a runner sends.
    if (file.includes("needs-you")) {
      rows.push({ name: `${name} on the wire`, mark: summary.needsYou, you })
    }
  }
  expect(rows.length).toBeGreaterThan(40)
  expect(rows.filter((row) => row.mark !== row.you)).toEqual([])
})
