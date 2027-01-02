// The thread panel (thread screens issue 05): a thread with five pull
// requests (two merged, one whose failed check the agent fixes, one whose
// checks run, one ready), two `cost` entries and a context use of 412k, and
// two child threads. The wire carries no pull request yet, so they ride on the
// summary as a gap field (desktop shell spec 5.24).
import {
  ago,
  block,
  message,
  result,
  run,
  runStart,
  MODEL,
  type Body,
  type FakeFixture,
  type Line,
} from "./lines"

import type { PullRequestCheck } from "@jrnxf/tiller/chat/client"

export const PULL_REQUESTS_ID = "6d1f4b27-8a3c-4e95-b0d2-7c5a9e1f3b84"
export const PANEL_CHILD_ID = "3b8e2c61-4f07-4d9a-a5e1-9d2c7b4f0a56"
export const RUNNING_CHILD_ID = "8c4a1e95-2d7b-4f36-9a0e-5b3f6d2c8e17"

const REPOSITORY = "example/race-day"

function usage(
  turn: string,
  at: number,
  step: number,
  more: Partial<Body>,
): Line {
  return {
    turn,
    ago: at,
    event: {
      type: "step.usage",
      step,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
      ...more,
    },
  }
}

function cost(
  turn: string,
  at: number,
  queryCostUsd: number,
  totalCostUsd: number,
): Line {
  return {
    turn,
    ago: at,
    event: {
      type: "cost",
      queryCostUsd,
      totalCostUsd,
      steps: [],
      estimate: true,
    },
  }
}

/** A check that ended `secs` seconds after it started, a while ago. */
function check(
  name: string,
  state: PullRequestCheck["state"],
  secs: number,
): PullRequestCheck {
  const startedAt = Date.now() - ago(6)
  return {
    name,
    state,
    startedAt,
    endedAt: state === "running" ? null : startedAt + secs * 1000,
  }
}

export const pullRequests: FakeFixture = {
  id: PULL_REQUESTS_ID,
  start: {
    title: "Show the start list in each rider's time zone",
    place: {
      repository: REPOSITORY,
      branch: "feat/start-list-zones",
      folder: "/home/user/worktrees/race-day/start-list-zones",
      worktree: { main: "/home/user/race-day", base: "main" },
    },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "running",
  // Two files on the branch, one of them not committed yet.
  changes: {
    current: "feat/start-list-zones",
    uncommitted: {
      files: [{ path: "src/routes/start-list.tsx", added: 6, removed: 2 }],
      more: 0,
    },
    branch: {
      base: "main",
      files: [
        {
          path: "src/routes/start-list.test.ts",
          added: 6,
          removed: 2,
          new: true,
        },
        {
          path: "src/routes/start-list.tsx",
          added: 18,
          removed: 4,
          uncommitted: true,
        },
      ],
      more: 0,
    },
  },
  gaps: () => ({
    pullRequests: [
      {
        number: 209,
        title: "Store each rider's time zone",
        state: "merged",
        checks: [],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
      {
        number: 211,
        title: "Format the start times by time zone",
        state: "merged",
        checks: [],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
      {
        number: 214,
        title: "Show the start list in each rider's time zone",
        state: "open",
        repository: REPOSITORY,
        head: "a".repeat(40),
        checks: [
          check("lint", "passed", 19),
          check("typecheck", "passed", 38),
          check("test", "passed", 58),
          check("e2e", "failed", 184),
        ],
        fixer: "agent",
        tries: 2,
        triesLimit: 3,
        autoFix: true,
      },
      {
        number: 215,
        title: "Add the time zone to the start list export",
        state: "open",
        repository: REPOSITORY,
        head: "a".repeat(40),
        checks: [
          check("lint", "passed", 20),
          check("typecheck", "passed", 40),
          check("test", "running", 0),
          check("e2e", "running", 0),
        ],
        fixer: null,
        tries: 0,
        triesLimit: null,
        autoFix: false,
      },
      {
        number: 216,
        title: "Show the zone name in the date header",
        state: "open",
        repository: REPOSITORY,
        head: "a".repeat(40),
        checks: [
          check("lint", "passed", 18),
          check("typecheck", "passed", 37),
          check("test", "passed", 55),
          check("e2e", "passed", 171),
        ],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
    ],
  }),
  lines: [
    message(
      "p1",
      ago(48),
      "Ticket race-day#52: show the start list in each rider's time zone.",
    ),
    runStart("p1", ago(48)),
    ...run("p1", 1, "bun test start-list", ago(47, 50), ago(47, 20)),
    usage("p1", ago(47, 20), 1, {
      inputTokens: 8000,
      cacheReadTokens: 120_000,
      outputTokens: 900,
    }),
    ...block(
      "p1",
      2,
      "text",
      "Done. The start list shows each start in the rider's own time zone, in 5 pull requests.",
      ago(46),
      ago(45, 40),
    ),
    usage("p1", ago(45, 40), 2, {
      inputTokens: 1200,
      cacheReadTokens: 180_000,
      outputTokens: 2400,
    }),
    cost("p1", ago(45, 40), 0.62, 0.62),
    result("p1", ago(45, 40)),

    // The fix notice of the watch starts the fix turn of #214.
    {
      turn: "p2",
      ago: ago(3, 20),
      event: {
        type: "user.message",
        text: "The check e2e failed on #214. Read its log with `pr.check_log`, fix it, and push.",
        from: { kind: "watch", repository: REPOSITORY, number: 214 },
      },
    },
    runStart("p2", ago(3, 20)),
    ...run("p2", 3, "bun run e2e start-list", ago(3, 10), ago(2, 30)),
    usage("p2", ago(2, 30), 3, {
      inputTokens: 4000,
      cacheReadTokens: 396_000,
      cacheCreationTokens: 12_000,
      outputTokens: 1800,
    }),
    cost("p2", ago(2, 30), 0.78, 1.4),
    ...run("p2", 4, "bun run e2e start-list --project=safari", ago(0, 20)),
  ],
}

/** A child thread of the thread above, for the panel's child rows. */
export const panelChild: FakeFixture = {
  id: PANEL_CHILD_ID,
  start: {
    title: "Check the other date headers for a wrap at phone width",
    place: { repository: REPOSITORY, branch: "fix/date-header-wrap" },
    provider: "claude",
    model: "claude-sonnet-5-5",
    permissionMode: "default",
    parent: PULL_REQUESTS_ID,
  },
  state: "idle",
  lines: [
    message(
      "c1",
      ago(2, 40),
      "Check the other date headers for a wrap at phone width.",
    ),
    runStart("c1", ago(2, 40)),
    ...block(
      "c1",
      1,
      "text",
      "No other header wraps at 390px.",
      ago(2, 10),
      ago(1, 50),
    ),
    result("c1", ago(1, 50)),
  ],
}

/**
 * A second child of the thread above, started after the first and still
 * running: the sidebar shows two children under their parent, in start
 * order (thread tools issue 09).
 */
export const runningChild: FakeFixture = {
  id: RUNNING_CHILD_ID,
  start: {
    title: "Run the e2e start list on Safari",
    place: { repository: REPOSITORY, branch: "fix/date-header-wrap" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
    parent: PULL_REQUESTS_ID,
  },
  state: "running",
  lines: [
    message("r1", ago(1, 30), "Run the e2e start list on Safari."),
    runStart("r1", ago(1, 30)),
    ...run("r1", 1, "bun run e2e start-list --project=safari", ago(1, 10)),
  ],
}
