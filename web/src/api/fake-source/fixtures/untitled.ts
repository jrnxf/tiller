// A thread that the app made: the runner wrote no title, so the top bar
// shows the first line of the first message.
import {
  ago,
  block,
  edit,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const UNTITLED_ID = "9a2d7c41-3e5b-4f68-b7d0-1c4e8a2f6d32"

export const untitled: FakeFixture = {
  id: UNTITLED_ID,
  start: {
    place: { repository: "example/race-timer", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message(
      "u1",
      ago(300),
      "Rename cutoff to time limit in the UI only.\nKeep the name cutoff in the code.",
    ),
    runStart("u1", ago(300)),
    ...edit("u1", 1, "src/routes/start-list.tsx", ago(299, 50), ago(299, 40)),
    ...block(
      "u1",
      2,
      "text",
      "Done in 6 files.\n\nThe code keeps the name cutoff, so the database does not change.",
      ago(298),
      ago(297, 50),
    ),
    result("u1", ago(297, 50)),
  ],
  // Its pull request merged with green checks.
  gaps: (now) => ({
    stateSince: now - ago(297, 50),
    pullRequests: [
      {
        number: 209,
        title: "Rename cutoff to time limit in the UI",
        state: "merged",
        checks: [
          {
            name: "test",
            state: "passed",
            startedAt: now - ago(290),
            endedAt: now - ago(287),
          },
        ],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
    ],
    uncommitted: null,
    toPush: null,
    gitWork: {
      state: "known",
      uncommitted: 0,
      unpushed: 0,
      pushed: 0,
      plan: true,
    },
  }),
}
