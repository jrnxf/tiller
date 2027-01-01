import { expect, test } from "bun:test"

import {
  threadPushOf,
  type ThreadPush,
  type ThreadPushInput,
} from "./thread-push"

import type { Entry, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

const HOUR = 60 * 60 * 1000

// --- A log and its summary --------------------------------------------------

type Event = Entry["event"]

const approval = (id: string, toolName: string): Event => ({
  type: "approval",
  id,
  step: 1,
  toolName,
  toolUseId: `use-${id}`,
  input: {},
  reason: null,
  question: `Run ${toolName}?`,
  effect: "",
  fields: [],
  body: null,
})
const answered = (id: string): Event => ({
  type: "approval.update",
  id,
  state: "approved",
  note: null,
})
const result = (status: "success" | "error"): Event => ({
  type: "result",
  status,
  subtype: status,
})

// --- The rule ---------------------------------------------------------------

// Bug: the payload of a push changes, so the phone shows the wrong line, or
// the lock screen shows a secret from the input of a tool.
test("the push texts of a runner thread", () => {
  const now = 10 * 24 * HOUR
  const base = (
    events: readonly Event[],
    summary: Partial<ThreadSummary>,
    more: Partial<ThreadPushInput> = {},
  ): ThreadPushInput => {
    const entries = events.map((event, index) => ({
      seq: index + 2,
      at: now - HOUR,
      turn: "turn-1",
      event,
    }))
    return {
      summary: {
        id: crypto.randomUUID(),
        runner: "mac",
        title: "Fix the login",
        state: "idle",
        needsYou: false,
        place: {},
        provider: "claude",
        model: "model",
        firstAt: null,
        lastAt: null,
        seq: entries.length + 1,
        archived: false,
        ...summary,
      },
      logId: "log-1",
      seq: entries.length + 1,
      stopSeq: more.seq ?? entries.length + 1,
      entries,
      now,
      seenSeq: 0,
      threadEndSince: null,
      childRuns: false,
      ...more,
    }
  }
  const secret = {
    ...approval("a1", "Bash"),
    input: { command: "curl -H 'Authorization: Bearer sk-secret' example.com" },
    question: "Run curl -H 'Authorization: Bearer sk-secret' example.com?",
  }
  const question: Event = {
    type: "question",
    id: "q1",
    step: 1,
    toolUseId: "use-q1",
    questions: [
      {
        question: "Which branch?",
        header: "Branch",
        options: [],
        multiSelect: false,
      },
    ],
    state: "pending",
  }
  const waiting = { state: "waiting", needsYou: true } as const
  const good = {
    turn: "turn-1",
    status: "success",
    subtype: "success",
    at: now - HOUR,
  } as const
  const task = { id: "b1", description: "bun dev", startedAt: now - HOUR }
  const ended = (
    summary: Partial<ThreadSummary> = {},
    threadEndSince: number | null = now - 2 * HOUR,
  ) =>
    base(
      [result("success")],
      { lastResult: good, ...summary },
      { threadEndSince },
    )
  /** The card of a sub-agent came after the end, in a turn of its own. */
  const thenCard = (input: ThreadPushInput): ThreadPushInput => {
    const events = [approval("c1", "Bash"), answered("c1"), result("success")]
    const later = events.map((event, index) => ({
      seq: input.seq + 1 + index,
      at: now - HOUR / 2,
      turn: "turn-2",
      event,
    }))
    const seq = input.seq + later.length
    return {
      ...input,
      summary: { ...input.summary, seq },
      seq,
      stopSeq: seq,
      entries: [...input.entries, ...later],
    }
  }
  const cases: [string, ThreadPushInput, ThreadPush | null][] = [
    [
      "an approval: the tool name only",
      base([secret], waiting),
      {
        key: "entry:log-1:2",
        title: "Fix the login",
        body: "Wants to run Bash",
      },
    ],
    [
      "an approval named by its title",
      base(
        [
          approval(
            "a1",
            "curl -H 'Authorization: Bearer sk-secret' example.com",
          ),
        ],
        waiting,
      ),
      { key: "entry:log-1:2", title: "Fix the login", body: "Wants approval" },
    ],
    [
      "a question",
      base([question], waiting),
      { key: "entry:log-1:2", title: "Fix the login", body: "Asks a question" },
    ],
    [
      "a failed turn",
      base([result("error")], { state: "failed", needsYou: true }),
      { key: "entry:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      "an approval after an old result, on a failed thread",
      base([result("error"), approval("a1", "Bash")], {
        state: "failed",
        needsYou: true,
      }),
      {
        key: "entry:log-1:3",
        title: "Fix the login",
        body: "Wants to run Bash",
      },
    ],
    [
      "an approval left open before a failed turn",
      base([approval("a1", "Bash"), result("error")], {
        state: "failed",
        needsYou: true,
      }),
      { key: "entry:log-1:3", title: "Fix the login", body: "Failed" },
    ],
    [
      "a host stop with no result",
      base([approval("a1", "Bash"), answered("a1")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
      }),
      {
        key: `stop:log-1:3:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      "a host stop after a good turn",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "success",
          subtype: "success",
          at: now - HOUR,
        },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A rename on a host with no provider writes an entry, but no new fact.
      "a rename after a host stop",
      base(
        [result("success"), { type: "thread.update", title: "Fix the login" }],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - HOUR,
          },
        },
        { stopSeq: 2 },
      ),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // The entry of a failed restart check is the fact, also after a
      // rename: a later failed start writes no new one, so no new push.
      "a failed restart check, then a rename",
      base(
        [
          result("success"),
          { type: "restart.failed" },
          { type: "thread.update", title: "Fix the login" },
        ],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - HOUR,
          },
        },
        { stopSeq: 3 },
      ),
      { key: "entry:log-1:3", title: "Fix the login", body: "Failed" },
    ],
    [
      // A start fault fails the restart check of each thread. One that was
      // idle for days gets the entry, and no push.
      "a failed restart check on a thread idle for 10 days",
      base(
        [result("success"), { type: "restart.failed" }],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - 10 * 24 * HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - 10 * 24 * HOUR,
          },
        },
        { stopSeq: 3 },
      ),
      null,
    ],
    [
      // The first stop pushed its key. A new stop with only a rename since
      // has a new state time, so it is a new fact.
      "a second stop after only a rename",
      base(
        [result("success"), { type: "thread.update", title: "Fix the login" }],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR / 2,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - HOUR,
          },
        },
        { stopSeq: 2 },
      ),
      {
        key: `stop:log-1:2:${now - HOUR / 2}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A source that sends no state time keeps the key of the stop seq.
      "a host stop from a source with no state time",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        lastAt: now - HOUR,
      }),
      { key: "stop:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      // The first stop pushed stop:log-1:2. The new turn has no result, so
      // the facts give no last result.
      "a second stop after a new turn",
      base(
        [result("success")],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: null,
          seq: 5,
        },
        { seq: 5 },
      ),
      {
        key: `stop:log-1:5:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A runner start with no provider marks each thread failed, now.
      "a provider gone on an old thread",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        stateSince: now,
        lastAt: now - 25 * HOUR,
      }),
      null,
    ],
    [
      // The runner names why the thread cannot run: its provider is gone. No
      // turn failed, so the phone gets no push.
      "a provider gone on a recent thread",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        reason: 'This runner does not know the provider "codex".',
        stateSince: now,
        lastAt: now - HOUR,
      }),
      null,
    ],
    [
      "a failed turn, by the facts",
      base(
        [result("error")],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "error",
            subtype: "error",
            at: now - HOUR,
          },
          seq: 5,
        },
        { seq: 5 },
      ),
      { key: "entry:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      "a host stop from 2 days ago",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        stateSince: now - 48 * HOUR,
        lastAt: now - HOUR,
      }),
      null,
    ],
    [
      "a host stop with an open card and no result",
      base([approval("a1", "Bash")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
      }),
      {
        key: "entry:log-1:2",
        title: "Fix the login",
        body: "Wants to run Bash",
      },
    ],
    [
      // The owner stopped the turn: it did not fail, so the stop made the state.
      "a cancelled turn, then a host stop",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "error",
          at: now - HOUR,
          cancelled: true,
        },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // The owner denied a card, so the turn did not fail: the stop made the
      // state, and its age is from the stop.
      "a denied turn, then a host stop",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "error",
          at: now - HOUR,
        },
        lastCardAnswer: { answer: "deny", toolName: "Bash" },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A limit stopped the turn, so it did not fail: the stop made the state.
      "a limit stop, then a host stop",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "error",
          at: now - HOUR,
        },
        limit: { window: "five_hour", resetsAt: null },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      "a thread with no title",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        title: undefined,
      }),
      { key: "entry:log-1:2", title: "New thread", body: "Failed" },
    ],
    ["a done turn with the switch off", ended({}, null), null],
    [
      "a done turn with the switch on",
      ended(),
      { key: "entry:log-1:2", title: "Fix the login", body: "Done" },
    ],
    // Bug: the owner turns the switch on, then renames an old thread, and the
    // phone says that it is done.
    [
      "a turn that ended before the switch was on",
      ended({}, now - HOUR / 2),
      null,
    ],
    // Bug: a watch that runs each hour and finds nothing buzzes the phone.
    ["a quiet run", ended({ lastResult: { ...good, quiet: true } }), null],
    // Bug: after the card of a sub-agent, the phone says "Failed" again for
    // the same failure, and a "Done" that it did not get yet never comes.
    [
      "a failed turn, then the card of a sub-agent",
      thenCard(
        base([result("error")], {
          state: "failed",
          needsYou: true,
          stateSince: now,
          lastAt: now,
          lastResult: { ...good, status: "error", subtype: "error" },
        }),
      ),
      { key: "entry:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      "a done turn, then the card of a sub-agent",
      thenCard(ended()),
      { key: "entry:log-1:2", title: "Fix the login", body: "Done" },
    ],
    // Bug: one task with five children buzzes the phone six times.
    ["a child thread", ended({ parent: crypto.randomUUID() }), null],
    // Bug: the subagent ends, the agent wakes a moment later, and the phone
    // buzzes for the old end and again for the new one.
    [
      "a subagent still runs in the background",
      ended({ tasks: [{ ...task, kind: "agent" }] }),
      {
        key: "entry:log-1:2",
        title: "Fix the login",
        body: "Done",
        silent: true,
      },
    ],
    // Bug: a dev server in the background holds back each "Done".
    [
      "a shell still runs in the background",
      ended({ tasks: [{ ...task, kind: "shell" }] }),
      { key: "entry:log-1:2", title: "Fix the login", body: "Done" },
    ],
    // Bug: the owner stops a turn that had its result, and gets "Done".
    [
      "a stopped turn",
      ended({ lastResult: { ...good, cancelled: true } }),
      null,
    ],
    // Bug: a new turn stops with no result, and the old one says "Done".
    ["a new turn with no result", ended({ lastResult: null }), null],
    // Bug: a Mac that was away connects, and the phone buzzes for each
    // thread that the owner read on it.
    ["an end that the owner saw", { ...ended(), seenSeq: 2 }, null],
    // Bug: a thread leaves the archive, and its old end buzzes the phone.
    [
      "an archived thread",
      ended({ archived: true }),
      {
        key: "entry:log-1:2",
        title: "Fix the login",
        body: "Done",
        silent: true,
      },
    ],
    [
      "a copy behind its summary",
      base([approval("a1", "Bash")], { ...waiting, seq: 3 }),
      null,
    ],
  ]
  for (const [name, input, expected] of cases) {
    const push = threadPushOf(input)
    // The card goes to an encrypted alert only (apple-push.test.ts).
    if (push !== null) delete push.card
    expect([name, push]).toEqual([name, expected])
  }
})
