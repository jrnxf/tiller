// Threads that wait on a card (thread screens spec 5.4, issue 03): a
// `pr.open` card of the host shape, with its pull request and the size of
// its changes, and a runner approval of a Claude tool with options, an empty
// effect and no fields. A third thread waits on the card of a finished plan.
import {
  ago,
  block,
  call,
  edit,
  message,
  run,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const PR_CARD_ID = "e3b4c2d1-7a8f-4e6d-9c5b-2f1a0e9d8c7b"
export const OPTIONS_CARD_ID = "4f7a1b2c-8d9e-4a3b-8c6d-5e0f1a2b3c4d"

export const PLAN_CARD_ID = "6c1d8e2f-3a4b-4c5d-9e6f-7a8b9c0d1e2f"

const prCard: FakeFixture = {
  id: PR_CARD_ID,
  start: {
    title: "Push feat/ticket-export and open a pull request",
    place: { repository: "example/tickets", branch: "feat/ticket-export" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "waiting",
  lines: [
    message(
      "p1",
      ago(23),
      "Export the tickets as CSV, then open a pull request.",
    ),
    runStart("p1", ago(23)),
    ...edit("p1", 1, "src/export/csv.ts", ago(22, 50), ago(22, 40)),
    ...run("p1", 2, "bun test export", ago(22, 30), ago(22, 20)),
    ...block(
      "p1",
      3,
      "text",
      "The export works, and its tests pass.\n\nI ask before I push and open the pull request.",
      ago(22, 10),
      ago(22, 5),
    ),
    ...call(
      "p1",
      4,
      "pr.open",
      { title: "Export the tickets as CSV" },
      ago(22),
    ),
    {
      turn: "p1",
      ago: ago(22),
      event: {
        type: "approval",
        id: "approval-p1",
        step: 4,
        toolName: "pr.open",
        toolUseId: "toolu_p1_4",
        input: { title: "Export the tickets as CSV" },
        reason: null,
        question:
          "Push feat/ticket-export to example/tickets and open a pull request: “Export the tickets as CSV”.",
        effect: "Pushes 2 commits and opens a pull request on GitHub.",
        fields: [{ label: "Commits", value: "2 new" }],
        body: null,
        pullRequest: {
          repository: "example/tickets",
          title: "Export the tickets as CSV",
          body: "Adds a CSV export of the tickets.",
          head: "feat/ticket-export",
          base: "main",
          number: null,
        },
        changes: { files: 3, added: 120, removed: 14 },
        calls: 1,
        state: "pending",
      },
    },
  ],
}

const optionsCard: FakeFixture = {
  id: OPTIONS_CARD_ID,
  start: {
    title: "Push the scores page",
    place: { repository: "example/games", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "waiting",
  lines: [
    message("o1", ago(5), "Push the scores page."),
    runStart("o1", ago(5)),
    ...run("o1", 1, "git push origin feat/scores", ago(4, 50)),
    {
      turn: "o1",
      ago: ago(4, 50),
      event: {
        type: "approval",
        id: "approval-o1",
        step: 1,
        toolName: "Bash",
        toolUseId: "toolu_o1_1",
        input: { command: "git push origin feat/scores" },
        reason: null,
        question: "Claude wants to use Bash.",
        effect: "Push the scores branch to origin",
        fields: [{ label: "Command", value: "git push origin feat/scores" }],
        body: null,
        calls: 1,
        state: "pending",
        options: [
          { id: "allow", label: "Approve", kind: "allow_once" },
          {
            id: "allow-always",
            label: "Always allow `git push` here",
            kind: "allow_always",
          },
          { id: "reject", label: "Deny", kind: "reject_once" },
        ],
        grant: {
          ends: "Always allow ends with this thread, or when the runner restarts.",
          folder: "~/dev/games-site",
        },
      },
    },
  ],
}

const PLAN = `Add a \`--since\` option to the weekly report, in two commits.

## 1. Split the report

- Move the date math of \`src/report.ts\` into \`src/range.ts\`. No behavior changes.
- \`report()\` takes a range with a start and an end, not a count of weeks.

## 2. Add \`--since\`

- \`report --since 2026-11-01\` starts at that day, and ends today.
- A date in the future ends with an error that names the date.
- \`--since\` and \`--weeks\` together end with an error.

## Tests

Five tests in \`src/report.test.ts\`: a day in the past, today, a day in the future, a text that is no date, and both options at once.

## Not in this change

The time zone stays the zone of the machine.`

const planCard: FakeFixture = {
  id: PLAN_CARD_ID,
  start: {
    title: "Add a --since option to the weekly report",
    place: { repository: "example/reports", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "plan",
  },
  state: "waiting",
  lines: [
    message("b1", ago(4), "Plan a --since option for the weekly report."),
    runStart("b1", ago(4)),
    ...run("b1", 1, "rg -n weeks src", ago(3, 50), ago(3, 49)),
    ...block(
      "b1",
      2,
      "text",
      "I read the report and its tests. The plan is below.",
      ago(3, 10),
      ago(3, 5),
    ),
    ...call("b1", 3, "ExitPlanMode", { plan: PLAN }, ago(3)),
    {
      turn: "b1",
      ago: ago(3),
      event: {
        type: "approval",
        id: "approval-b1",
        step: 3,
        toolName: "ExitPlanMode",
        toolUseId: "toolu_b1_3",
        input: { plan: PLAN },
        reason: null,
        question: "Build the plan?",
        effect: "",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
        options: [
          ["acceptEdits", "Accept edits"],
          ["default", "Ask"],
          ["auto", "Auto"],
        ]
          .map(([mode, name]): Record<string, unknown> => ({
            id: `build-${mode}`,
            label: `Build it (${name})`,
            kind: "allow_once",
            mode,
          }))
          .concat({
            id: "keep-planning",
            label: "Keep planning",
            kind: "reject_once",
          }),
      },
    },
  ],
}

export const cards: FakeFixture[] = [prCard, optionsCard, planCard]
