// The agent's plan (thread screens spec 5.5, issue 08): a running thread
// whose plan came from two `TodoWrite` calls, the second of which changed
// the list; a thread whose plan came from `TaskCreate` and `TaskUpdate`
// calls, stopped before the last task; and a thread whose plan is all done
// and whose turn ended, so the plan line hides; and a thread whose plan came
// as `plan` events (Codex and ACP), the second of which replaced the first,
// with a cancelled item and a note.
import {
  ago,
  block,
  call,
  edit,
  message,
  read,
  result,
  run,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

export const PLAN_TODO_ID = "7d2b9e41-6c3a-4f85-b0d7-2e8a1c5f9b62"
export const PLAN_TASKS_ID = "a4e6c1f8-3b9d-4e72-8a15-6f0d2c7b3e94"
export const PLAN_DONE_ID = "e9f1a3c5-7d2b-4c86-9e40-1b5a8d6f2c37"
export const PLAN_EVENT_ID = "3c8e5a17-9b4d-4f62-a1e0-7d6b2f9c4e85"

type Status = "pending" | "in_progress" | "completed"

function todoWrite(
  turn: string,
  step: number,
  todos: [string, Status][],
  from: number,
): Line[] {
  return call(
    turn,
    step,
    "TodoWrite",
    {
      todos: todos.map(([content, status]) => ({
        content,
        status,
        activeForm: content,
      })),
    },
    from,
    from - 200,
    "Todos have been modified successfully.",
  )
}

const place = {
  repository: "example/race-timer",
  branch: "feat/lap-export",
  folder: "/home/user/race-timer",
}

export const planTodo: FakeFixture = {
  id: PLAN_TODO_ID,
  start: {
    title: "Export the laps of a race as CSV",
    place,
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "running",
  lines: [
    message(
      "p1",
      ago(6),
      "Add a CSV export of the laps of a race, with one row per lap.",
    ),
    runStart("p1", ago(6)),
    ...todoWrite(
      "p1",
      1,
      [
        ["Read the lap store", "in_progress"],
        ["Write the CSV export", "pending"],
        ["Add a test", "pending"],
      ],
      ago(5, 58),
    ),
    ...read(
      "p1",
      2,
      "/home/user/race-timer/src/laps.ts",
      ago(5, 50),
      ago(5, 46),
    ),
    // The agent saw more work and wrote the list again.
    ...todoWrite(
      "p1",
      3,
      [
        ["Read the lap store", "completed"],
        ["Add the lap time to each row", "completed"],
        ["Write the CSV export", "completed"],
        ["Escape the rider names", "in_progress"],
        ["Add a test of the export", "pending"],
        ["Add the export button to the race page", "pending"],
        ["Run the tests", "pending"],
      ],
      ago(2, 10),
    ),
    ...edit(
      "p1",
      4,
      "/home/user/race-timer/src/export.ts",
      ago(1, 30),
      ago(1, 20),
    ),
    ...run("p1", 5, "bun test export", ago(0, 6)),
  ],
}

export const planTasks: FakeFixture = {
  id: PLAN_TASKS_ID,
  start: {
    title: "Show the rider number on the finish screen",
    place,
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("q1", ago(30), "Show the rider number on the finish screen."),
    runStart("q1", ago(30)),
    ...call(
      "q1",
      1,
      "TaskCreate",
      { subject: "Find the finish screen" },
      ago(29, 58),
      ago(29, 57),
      "Task #1 created successfully: Find the finish screen",
    ),
    ...call(
      "q1",
      2,
      "TaskCreate",
      { subject: "Add the rider number" },
      ago(29, 56),
      ago(29, 55),
      "Task #2 created successfully: Add the rider number",
    ),
    ...call(
      "q1",
      3,
      "TaskCreate",
      { subject: "Check the phone width" },
      ago(29, 54),
      ago(29, 53),
      "Task #3 created successfully: Check the phone width",
    ),
    ...call(
      "q1",
      4,
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      ago(29, 20),
      ago(29, 19),
      "Updated task #1 status",
    ),
    ...call(
      "q1",
      5,
      "TaskUpdate",
      { taskId: "2", status: "in_progress" },
      ago(29, 18),
      ago(29, 17),
      "Updated task #2 status",
    ),
    ...block(
      "q1",
      6,
      "text",
      "The finish screen is `src/finish.tsx`.\n\nI stopped before the edit: which field holds the rider number?",
      ago(29, 10),
      ago(29),
    ),
    result("q1", ago(29)),
  ],
}

export const planDone: FakeFixture = {
  id: PLAN_DONE_ID,
  start: {
    title: "Rename the start list column",
    place,
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("r1", ago(15), "Rename the column Bib to Number."),
    runStart("r1", ago(15)),
    ...todoWrite(
      "r1",
      1,
      [
        ["Rename the column", "in_progress"],
        ["Run the tests", "pending"],
      ],
      ago(14, 58),
    ),
    ...todoWrite(
      "r1",
      2,
      [
        ["Rename the column", "completed"],
        ["Run the tests", "completed"],
      ],
      ago(14, 20),
    ),
    ...block(
      "r1",
      3,
      "text",
      "The column says Number now.",
      ago(14, 10),
      ago(14),
    ),
    result("r1", ago(14)),
  ],
  gaps: () => ({
    gitWork: { state: "known", uncommitted: 0, unpushed: 0, pushed: 2 },
  }),
}

export const planEvent: FakeFixture = {
  id: PLAN_EVENT_ID,
  start: {
    title: "Add the split times to the results page",
    place,
    provider: "codex",
    model: "gpt-5.5",
    permissionMode: "default",
  },
  state: "running",
  lines: [
    message("s1", ago(8), "Add the split times to the results page."),
    runStart("s1", ago(8)),
    {
      turn: "s1",
      ago: ago(7, 50),
      event: {
        type: "plan",
        items: [
          { text: "Read the results page", state: "in_progress" },
          { text: "Add a split column", state: "pending" },
        ],
      },
    },
    ...read(
      "s1",
      1,
      "/home/user/race-timer/src/results.tsx",
      ago(7, 40),
      ago(7, 36),
    ),
    // The agent saw the data layer has the splits, and wrote the plan again.
    {
      turn: "s1",
      ago: ago(3, 20),
      event: {
        type: "plan",
        note: "The split times are in the lap store, so the page needs no new query.",
        items: [
          { text: "Read the results page", state: "completed" },
          { text: "Add a query for the split times", state: "cancelled" },
          { text: "Add a split column", state: "in_progress" },
          { text: "Run the tests", state: "pending" },
        ],
      },
    },
    ...edit(
      "s1",
      2,
      "/home/user/race-timer/src/results.tsx",
      ago(1, 30),
      ago(1, 20),
    ),
  ],
}

export const plans: FakeFixture[] = [planTodo, planTasks, planDone, planEvent]
