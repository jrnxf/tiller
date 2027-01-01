// The case inputs of the owner label table and of its fallback table
// (thread screens spec 5.8), each with the label that `ownerOf` gives. The
// table test of the owner label reads them, and the band model test of the
// shared thread list reads the same inputs, so no test copies the table.
// Test data only: no screen imports it.
import type {
  OwnerInput,
  OwnerLabel,
  PullRequestCheckState,
  PullRequestView,
} from "./owner-label"

export function pr(
  number: number,
  checks: [name: string, state: PullRequestCheckState][],
  more: Partial<PullRequestView> = {},
): PullRequestView {
  return {
    number,
    title: `Pull request ${number}`,
    state: "open",
    checks: checks.map(([name, state]) => ({
      name,
      state,
      startedAt: null,
      endedAt: null,
    })),
    fixer: null,
    tries: 0,
    triesLimit: null,
    ...more,
  }
}

export const failedRun = {
  status: "error",
  subtype: "error_during_execution",
} as const

// 18:00 UTC on 2026-12-20, in Unix seconds.
export const SIX_PM = Date.UTC(2026, 11, 20, 18) / 1000
export const NOW = Date.UTC(2026, 11, 20, 12)

/** What a row shows: the owner, the label, the text and the action labels. */
export type Shown = Pick<OwnerLabel, "who" | "label" | "text"> & {
  actions: string[]
}

export type OwnerCaseRow = [name: string, input: OwnerInput, want: Shown]

/** Each row of the owner label table, in its order. */
export const OWNER_TABLE_CASES: OwnerCaseRow[] = [
  [
    "an approval card is open",
    {
      state: "waiting",
      openCard: {
        kind: "approval",
        id: "a1",
        seq: 4,
        turn: "t1",
        toolName: "pr.open",
        question: "Approve the push and the pull request",
        effect: "",
      },
    },
    {
      who: "you",
      label: "Needs you",
      text: "Approve the push and the pull request",
      actions: ["Open"],
    },
  ],
  [
    "a question card is open",
    {
      state: "waiting",
      openCard: {
        kind: "question",
        id: "q1",
        question: "Answer: now, or tonight?",
        choices: ["Run it now", "Wait for tonight"],
        questions: [
          {
            question: "Answer: now, or tonight?",
            header: "When",
            multiSelect: false,
            options: [
              { label: "Run it now", description: "" },
              { label: "Wait for tonight", description: "" },
            ],
          },
        ],
      },
    },
    {
      who: "you",
      label: "Needs you",
      text: "Answer: now, or tonight?",
      actions: ["Run it now", "Wait for tonight"],
    },
  ],
  [
    "the session waits, with no open card",
    { state: "waiting" },
    {
      who: "you",
      label: "Needs you",
      text: "Waits for you",
      actions: ["Open"],
    },
  ],
  [
    "a cut turn waits",
    {
      state: "idle",
      lastResult: { status: "error", subtype: "runner_restart_approval" },
    },
    {
      who: "you",
      label: "Needs you",
      text: "The runner restarted while this turn waited for you.",
      actions: ["Open"],
    },
  ],
  // The bug: "the thread stays in Needs you after its PR merged". The
  // restart cut the merge card, then the merge landed the work.
  [
    "a cut turn whose work landed",
    {
      state: "idle",
      lastResult: {
        status: "error",
        subtype: "runner_restart_approval",
        at: 9,
        cutAt: 5,
      },
      gitWork: { state: "known", uncommitted: 0, unpushed: 0, pushed: 1 },
      pullRequests: [pr(1317, [], { state: "merged", endedAt: 7 })],
    },
    {
      who: "none",
      label: "Landed",
      text: "#1317 merged",
      actions: [],
    },
  ],
  // The cut card asks to merge the pushed commits, so the push is no answer.
  [
    "a cut turn whose pull request is still open",
    {
      state: "idle",
      lastResult: {
        status: "error",
        subtype: "runner_restart_approval",
        at: 9,
        cutAt: 5,
      },
      gitWork: { state: "known", uncommitted: 0, unpushed: 0, pushed: 1 },
      pullRequests: [pr(1317, [])],
    },
    {
      who: "you",
      label: "Needs you",
      text: "The runner restarted while this turn waited for you.",
      actions: ["Open"],
    },
  ],
  // The card came after the merge, so the merge is no answer to it.
  [
    "a cut turn whose pull request merged before the cut",
    {
      state: "idle",
      lastResult: {
        status: "error",
        subtype: "runner_restart_approval",
        at: 9,
        cutAt: 5,
      },
      gitWork: { state: "known", uncommitted: 0, unpushed: 0, pushed: 1 },
      pullRequests: [pr(1317, [], { state: "merged", endedAt: 3 })],
    },
    {
      who: "you",
      label: "Needs you",
      text: "The runner restarted while this turn waited for you.",
      actions: ["Open"],
    },
  ],
  [
    "a limit stopped the turn",
    {
      state: "idle",
      lastResult: failedRun,
      limit: { window: "five_hour", resetsAt: SIX_PM },
    },
    {
      who: "you",
      label: "Needs you",
      text: "5h limit · resets 6:00 PM",
      actions: ["Open"],
    },
  ],
  [
    "the turn failed, unseen, with a failed check that no agent fixes",
    {
      state: "idle",
      lastResult: failedRun,
      lastSeq: 12,
      seenSeq: 8,
      pullRequests: [pr(33, [["test", "failed"]], { tries: 3, triesLimit: 3 })],
    },
    {
      who: "you",
      label: "Needs you",
      text: "The agent gave up on #33 after 3 tries",
      actions: ["Ask to fix #33", "Open"],
    },
  ],
  [
    "the turn failed, unseen",
    { state: "idle", lastResult: failedRun, lastSeq: 12, seenSeq: 8 },
    {
      who: "you",
      label: "Needs you",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "the turn failed, and the owner saw it",
    { state: "idle", lastResult: failedRun, lastSeq: 12, seenSeq: 12 },
    {
      who: "none",
      label: "Failed",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "a turn runs, and the agent fixes a failed check",
    {
      state: "running",
      pullRequests: [
        pr(
          214,
          [
            ["lint", "passed"],
            ["e2e", "failed"],
          ],
          {
            fixer: "agent",
            tries: 2,
            triesLimit: 3,
          },
        ),
      ],
    },
    {
      who: "agent",
      label: "Agent fixing",
      text: "e2e on #214 · try 2 of 3",
      actions: [],
    },
  ],
  [
    "a turn runs",
    { state: "running" },
    {
      who: "agent",
      label: "Agent working",
      text: "Nothing for you yet",
      actions: [],
    },
  ],
  [
    "the last turn ended with an error after the owner denied its card",
    {
      state: "idle",
      lastResult: failedRun,
      lastCardAnswer: { answer: "deny", toolName: "pr.open" },
    },
    {
      who: "none",
      label: "Stopped",
      text: "You denied pr.open",
      actions: [],
    },
  ],
  [
    "a pull request has a failed check that no agent fixes",
    {
      state: "idle",
      lastResult: { status: "success", subtype: "success" },
      pullRequests: [pr(33, [["test", "failed"]])],
    },
    {
      who: "you",
      label: "Needs you",
      text: "test failed on #33",
      actions: ["Ask to fix #33"],
    },
  ],
  [
    "a pull request is ready to merge",
    { state: "idle", pullRequests: [pr(421, [["test", "passed"]])] },
    {
      who: "ready",
      label: "Ready for you",
      text: "Checks pass",
      actions: ["Merge #421"],
    },
  ],
  [
    "a pull request has checks that run",
    {
      state: "idle",
      now: NOW,
      pullRequests: [
        {
          ...pr(218, [["lint", "passed"]]),
          checks: [
            {
              name: "e2e",
              state: "running",
              startedAt: NOW - 120_000,
              endedAt: null,
            },
          ],
        },
      ],
    },
    {
      who: "ci",
      label: "Waiting for CI",
      text: "e2e runs on #218 · 2m",
      actions: ["Merge when green"],
    },
  ],
  [
    "the work is on the remote",
    {
      state: "idle",
      gitWork: { state: "known", uncommitted: 0, unpushed: 0, pushed: 2 },
    },
    {
      who: "none",
      label: "Landed",
      text: "Pushed · 2 commits",
      actions: [],
    },
  ],
  [
    "else",
    {
      state: "idle",
      gitWork: { state: "known", uncommitted: 2, unpushed: 0, pushed: 1 },
    },
    { who: "none", label: "Done", text: "Uncommitted: 2 files", actions: [] },
  ],
]

/** Each row of the fallback table for a row with no stream, in its order. */
export const OWNER_FALLBACK_CASES: OwnerCaseRow[] = [
  [
    "the state is waiting",
    { state: "waiting", lastSeq: 9, seenSeq: 9 },
    {
      who: "you",
      label: "Needs you",
      text: "Waits for you",
      actions: ["Open"],
    },
  ],
  [
    "the summary carries a cut turn that waits",
    {
      state: "idle",
      lastSeq: 9,
      seenSeq: 9,
      lastResult: {
        status: "error",
        subtype: "runner_restart_setting",
        cancelled: false,
      },
    },
    {
      who: "you",
      label: "Needs you",
      text: "The runner restarted. 'Resume a cut turn' is off.",
      actions: ["Open"],
    },
  ],
  [
    "the turn failed, past the seen mark",
    { state: "failed", lastSeq: 9, seenSeq: 4 },
    {
      who: "you",
      label: "Needs you",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "the turn failed",
    { state: "failed", lastSeq: 9, seenSeq: 9 },
    {
      who: "none",
      label: "Failed",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "the summary carries a limit that holds",
    {
      state: "idle",
      lastSeq: 9,
      seenSeq: 9,
      now: NOW,
      lastResult: { ...failedRun, cancelled: false },
      // Two days on: the hour alone reads as today.
      limit: { window: "seven_day", resetsAt: SIX_PM + 2 * 86_400 },
    },
    {
      who: "you",
      label: "Needs you",
      text: "Weekly limit · resets Tue 6:00 PM",
      actions: ["Open"],
    },
  ],
  [
    "the summary carries a limit whose reset passed, and the owner saw the failure",
    {
      state: "idle",
      lastSeq: 9,
      seenSeq: 9,
      now: SIX_PM * 1000 + 1,
      lastResult: { ...failedRun, cancelled: false },
      limit: { window: "seven_day", resetsAt: SIX_PM },
    },
    {
      who: "none",
      label: "Failed",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "the summary carries a failed last result, past the seen mark",
    {
      state: "idle",
      lastSeq: 9,
      seenSeq: 4,
      lastResult: { ...failedRun, cancelled: false },
    },
    {
      who: "you",
      label: "Needs you",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "the summary carries a failed last result that the owner saw",
    {
      state: "idle",
      lastSeq: 9,
      seenSeq: 9,
      lastResult: { ...failedRun, cancelled: false },
    },
    {
      who: "none",
      label: "Failed",
      text: "The run failed",
      actions: ["Retry"],
    },
  ],
  [
    "the summary carries a deny of the last card",
    {
      state: "idle",
      lastSeq: 9,
      seenSeq: 4,
      lastResult: { ...failedRun, cancelled: false },
      lastCardAnswer: { answer: "deny", toolName: "pr.open" },
      pullRequests: [pr(33, [["test", "failed"]])],
    },
    {
      who: "none",
      label: "Stopped",
      text: "You denied pr.open",
      actions: [],
    },
  ],
  [
    "the state is running",
    { state: "running", lastSeq: 9, seenSeq: 4 },
    {
      who: "agent",
      label: "Agent working",
      text: "Nothing for you yet",
      actions: [],
    },
  ],
  [
    "else",
    { state: "idle", lastSeq: 9, seenSeq: 4 },
    { who: "none", label: "Done", text: "Changes not known", actions: [] },
  ],
]
