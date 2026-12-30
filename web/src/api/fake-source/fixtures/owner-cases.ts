// The cases of the owner label (thread screens spec 5.8) that no other
// fixture gives, so part 3 of a row shows each case of `ownerOf` in the
// fake source (desktop shell issue 07, item 5): a wait with no card, a
// limit, a failed turn with a failed check, a failed turn that the owner
// saw, a denied card, a pull request that is ready, and one whose checks
// run. The store reads the last result, the limit and the card answer from
// the log; the pull requests and the seen mark ride on the gaps.
import {
  ago,
  block,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

import type { PullRequestCheck } from "@jrnxf/tiller/chat/client"

const PLACE = { repository: "example/race-timer" }

function start(title: string, branch: string): FakeFixture["start"] {
  return {
    title,
    place: { ...PLACE, branch },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  }
}

/** One turn: a message, its start and a line of text, from `at` ago. */
function turn(id: string, at: number, text: string, said: string): Line[] {
  return [
    message(id, ago(at), text),
    runStart(id, ago(at)),
    ...block(id, 1, "text", said, ago(at - 1, 50), ago(at - 1, 40)),
  ]
}

/** A check of a pull request, from `now`. */
function check(
  now: number,
  name: string,
  state: PullRequestCheck["state"],
): PullRequestCheck {
  return {
    name,
    state,
    startedAt: now - ago(4),
    endedAt: state === "running" ? null : now - ago(2),
  }
}

/** The next 6:00 PM in the local time zone, in Unix seconds. */
function nextSix(): number {
  const at = new Date()
  at.setHours(18, 0, 0, 0)
  if (at.getTime() < Date.now()) at.setDate(at.getDate() + 1)
  return Math.floor(at.getTime() / 1000)
}

const waitsLines = turn(
  "w1",
  16,
  "Rename the heat column.",
  "The column has a new name. Which label do you want on a phone?",
)

/** The session waits, with no open card: "Waits for you". */
export const waitsNoCard: FakeFixture = {
  id: "0d6a3e91-7c25-4b8f-9e14-2a5c8d7f1b30",
  start: start("Rename the heat column", "feat/heat-label"),
  state: "waiting",
  lines: waitsLines,
}

/** A 5h limit stopped the turn: "5h limit · resets 6:00 PM". */
export const limitStop: FakeFixture = {
  id: "5e2b9c40-1d83-4a6f-b7e5-8c3f0a9d2e61",
  start: start("Group the results by club", "feat/club-groups"),
  state: "idle",
  lines: [
    ...turn("l1", 55, "Group the results by club.", "Grouping the rows."),
    {
      turn: "l1",
      ago: ago(53, 30),
      event: {
        type: "rate_limit.sample",
        window: "five_hour",
        utilization: 1,
        resetsAt: nextSix(),
        status: "rejected",
      },
    },
    result("l1", ago(53, 30), "error"),
  ],
}

/** The turn failed, unseen, and no agent fixes the failed check of #231. */
export const failedCheckUnseen: FakeFixture = {
  id: "a71c4f28-6b09-4e3d-8a52-f1d7e3b0c946",
  start: start("Cache the race list offline", "feat/offline-races"),
  state: "idle",
  lines: [
    ...turn("c1", 72, "Cache the race list offline.", "The test still fails."),
    result("c1", ago(70), "error"),
  ],
  gaps: (now) => ({
    pullRequests: [
      {
        number: 231,
        title: "Cache the race list offline",
        state: "open",
        checks: [check(now, "e2e", "failed"), check(now, "lint", "passed")],
        fixer: null,
        tries: 3,
        triesLimit: 3,
      },
    ],
  }),
}

const seenLines = [
  ...turn("s1", 90, "Trim the export file name.", "The test still fails."),
  result("s1", ago(88), "error"),
]

/** The turn failed, and the owner saw it: "Failed" with "Retry". */
export const failedSeen: FakeFixture = {
  id: "c48e1b73-2f6a-4d05-9b81-7e3a5c0d9f12",
  start: start("Trim the export file name", "fix/export-name"),
  state: "idle",
  lines: seenLines,
  // The start entry, then each line: the seen mark is at the last one.
  gaps: () => ({ seenSeq: seenLines.length + 1 }),
}

/** The owner denied the card, and the turn ended with an error: "Stopped". */
export const deniedStop: FakeFixture = {
  id: "e93f2a06-8c17-4b4d-a6e0-3d9b1f7c5a28",
  start: start("Open the pull request of the heat sheet", "feat/heat-sheet"),
  state: "idle",
  lines: [
    ...turn("d1", 34, "Open the pull request.", "Asking to open it."),
    {
      turn: "d1",
      ago: ago(33, 20),
      event: {
        type: "approval",
        id: "approval-d1",
        step: 2,
        toolName: "pr.open",
        toolUseId: "toolu_d1_2",
        input: {},
        reason: null,
        question: "Open a pull request for feat/heat-sheet?",
        effect: "Opens a pull request on example/race-timer.",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
      },
    },
    {
      turn: "d1",
      ago: ago(33),
      event: {
        type: "approval.update",
        id: "approval-d1",
        state: "denied",
        note: null,
      },
    },
    result("d1", ago(32, 50), "error"),
  ],
}

/** A pull request whose checks pass: "Ready for you" with "Merge #233". */
export const readyToMerge: FakeFixture = {
  id: "1b7d5e30-9a42-4c68-8f13-6e0c2a4b7d95",
  start: start("Show the lap count on the board", "feat/lap-count"),
  state: "idle",
  lines: [
    ...turn("r1", 120, "Show the lap count.", "The board shows the count."),
    result("r1", ago(118)),
  ],
  gaps: (now) => ({
    pullRequests: [
      {
        number: 233,
        title: "Show the lap count on the board",
        state: "open",
        checks: [check(now, "test", "passed"), check(now, "lint", "passed")],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
    ],
  }),
}

/** A pull request whose checks run: "Waiting for CI". */
export const waitsForCi: FakeFixture = {
  id: "7f0c3a85-4e16-4d92-b5a7-2c8e9d1f6b43",
  start: start("Bump the chart library", "chore/chart-bump"),
  state: "idle",
  lines: [
    ...turn("i1", 26, "Bump the chart library.", "Pushed the bump."),
    result("i1", ago(24)),
  ],
  gaps: (now) => ({
    pullRequests: [
      {
        number: 234,
        title: "Bump the chart library",
        state: "open",
        checks: [check(now, "lint", "passed"), check(now, "e2e", "running")],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
    ],
  }),
}

export const ownerCases: FakeFixture[] = [
  waitsNoCard,
  limitStop,
  failedCheckUnseen,
  failedSeen,
  deniedStop,
  readyToMerge,
  waitsForCi,
]
