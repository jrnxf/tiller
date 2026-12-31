// The background tasks of the agent (thread screens issue 13): a thread
// with two live tasks, a thread whose last turn a task started, a thread
// with each end of a task, and a thread with an option change that waits for
// the next message.
import {
  ago,
  block,
  call,
  message,
  result,
  run,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const LIVE_TASKS_ID = "d6f1b9c4-3a82-4e57-b0d9-6c4e2f8a1b54"
export const TASK_TURN_ID = "e7a2c0d5-4b93-4f68-81ea-7d5f3a9b2c65"
export const TASK_ENDS_ID = "a9c4e2f7-6db5-418a-83ac-9f7b5c1d4e87"
export const PENDING_ID = "f8b3d1e6-5ca4-4079-92fb-8e6a4b0c3d76"

export const liveTasks: FakeFixture = {
  id: LIVE_TASKS_ID,
  start: {
    title: "Watch the start list while the review runs",
    place: { repository: "example/race-timer", branch: "feat/start-list" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("l1", ago(12), "Start the dev server and review the column."),
    runStart("l1", ago(12)),
    ...run("l1", 1, "bun run dev --port 5173", ago(11, 50), ago(11, 45)),
    ...block(
      "l1",
      2,
      "text",
      "Both run in the background.",
      ago(11, 40),
      ago(11, 39),
    ),
    result("l1", ago(11, 39)),
  ],
  gaps: (now) => ({
    tasks: [
      {
        id: "task-dev",
        kind: "shell",
        description: "bun run dev --port 5173",
        startedAt: now - ago(11, 45),
      },
      {
        id: "task-review",
        kind: "agent",
        description: "Review the cutoff column for phone widths",
        startedAt: now - ago(3, 10),
      },
    ],
  }),
}

export const taskTurn: FakeFixture = {
  id: TASK_TURN_ID,
  start: {
    title: "Run the long import in the background",
    place: { repository: "example/race-timer", branch: "feat/import" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message(
      "t1",
      ago(30),
      "Run the import in the background and tell me when it ends.",
    ),
    runStart("t1", ago(30)),
    ...run("t1", 1, "bun run import --all", ago(29, 50), ago(29, 45)),
    ...block(
      "t1",
      2,
      "text",
      "The import runs in the background.",
      ago(29, 40),
      ago(29, 39),
    ),
    result("t1", ago(29, 39)),
    // The task ended, so the runner started a turn with no message.
    {
      ...runStart("t2", ago(4)),
      event: { ...runStart("t2", ago(4)).event, origin: "task" },
    },
    ...block(
      "t2",
      1,
      "text",
      "The import ended: 1,204 rows, no errors.",
      ago(3, 50),
      ago(3, 48),
    ),
    result("t2", ago(3, 48)),
  ],
}

const importCall = {
  command: "bun run import --all",
  description: "Run the full import",
}

// Each end of a task, as the runner writes it from `task.ended` on.
export const taskEnds: FakeFixture = {
  id: TASK_ENDS_ID,
  start: {
    title: "Import the results and test the start list",
    place: { repository: "example/race-timer", branch: "feat/import-all" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message(
      "e1",
      ago(60),
      "Run the import in the background and tell me when it ends.",
    ),
    runStart("e1", ago(60)),
    ...call(
      "e1",
      1,
      "Bash",
      {
        command: "bun test start-list",
        description: "Run the start list tests",
      },
      ago(59, 58),
      ago(59, 56),
      "42 pass\n 0 fail",
    ),
    ...call(
      "e1",
      2,
      "Bash",
      importCall,
      ago(59, 50),
      ago(59, 49),
      "Command running in background with ID: task-import.",
    ),
    ...block(
      "e1",
      3,
      "text",
      "The import runs in the background.",
      ago(59, 40),
      ago(59, 39),
    ),
    result("e1", ago(59, 39)),
    {
      ago: ago(34),
      event: {
        type: "task.ended",
        task: "task-import",
        kind: "shell",
        status: "completed",
        ...importCall,
        exitCode: 0,
        durationMs: 1_540_000,
        output:
          "reading results/2026-*.csv\n  412 rows  results/2026-spring.csv\n  792 rows  results/2026-autumn.csv\n1,204 rows imported, 0 errors\n",
      },
    },
    {
      ...runStart("e2", ago(34)),
      event: { ...runStart("e2", ago(34)).event, origin: "task" },
    },
    ...block(
      "e2",
      1,
      "text",
      "The import ended: 1,204 rows, no errors.",
      ago(33, 50),
      ago(33, 48),
    ),
    result("e2", ago(33, 48)),
    // Two tasks end together, so one turn tells of both.
    {
      ago: ago(20),
      event: {
        type: "task.ended",
        task: "task-tests",
        kind: "shell",
        status: "failed",
        description: "Run the test suite",
        command: "bun test --watch=false",
        exitCode: 1,
        durationMs: 48_000,
        output:
          "✓ sorts by bib number\n✗ keeps a tie in entry order\n 41 pass\n 1 fail\n",
        outputCut: true,
      },
    },
    {
      ago: ago(20),
      event: {
        type: "task.ended",
        task: "task-review",
        kind: "agent",
        status: "completed",
        description: "Review the cutoff column for phone widths",
        exitCode: null,
        durationMs: 131_000,
        output: "The column fits at 360px. No change is needed.",
      },
    },
    {
      ...runStart("e3", ago(20)),
      event: { ...runStart("e3", ago(20)).event, origin: "task" },
    },
    ...block(
      "e3",
      1,
      "text",
      "One test fails: a tie does not keep its entry order.",
      ago(19, 50),
      ago(19, 48),
    ),
    result("e3", ago(19, 48)),
    {
      ago: ago(9),
      event: {
        type: "task.stopped",
        task: "task-dev",
        description: "Start the dev server",
        command: "bun run dev --port 5173",
        durationMs: 7_440_000,
        output: null,
      },
    },
  ],
}

export const pendingOption: FakeFixture = {
  id: PENDING_ID,
  start: {
    title: "Profile the results page",
    place: { repository: "example/race-timer", branch: "perf/results" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("p1", ago(20), "Watch the build and profile the page."),
    runStart("p1", ago(20)),
    ...run("p1", 1, "bun run build --watch", ago(19, 50), ago(19, 45)),
    result("p1", ago(19, 40)),
    message("p2", ago(9), "Now try the other model."),
    runStart("p2", ago(9)),
    // The model change of the turn before needed a new process.
    {
      ago: ago(9),
      event: {
        type: "tasks.ended",
        reason: "option",
        options: ["model"],
        tasks: [
          {
            id: "task-old",
            kind: "shell",
            description: "bun run build --watch",
          },
        ],
      },
    },
    ...block(
      "p2",
      1,
      "text",
      "The new model profiled the page.",
      ago(8, 50),
      ago(8, 40),
    ),
    result("p2", ago(8, 40)),
  ],
  gaps: (now) => ({
    tasks: [
      {
        id: "task-watch",
        kind: "shell",
        description: "bun run build --watch",
        startedAt: now - ago(8, 30),
      },
    ],
    pending: ["mode"],
  }),
}

export const taskThreads = [liveTasks, taskTurn, taskEnds, pendingOption]
