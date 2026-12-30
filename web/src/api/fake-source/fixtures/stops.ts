// The system lines of a thread (thread screens spec 5.3): a turn that a 5h
// limit stopped, a turn that the owner stopped, a turn that "Send now" cut
// (no stop line), and a refusal of the model proxy.
import {
  ago,
  block,
  message,
  result,
  run,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const STOPS_ID = "c5e0a8b3-2f71-4d46-a9c8-5b3d1e7f0a43"

/** The next 6:00 PM in the local time zone, in Unix seconds. */
function nextSix(): number {
  const at = new Date()
  at.setHours(18, 0, 0, 0)
  if (at.getTime() < Date.now()) at.setDate(at.getDate() + 1)
  return Math.floor(at.getTime() / 1000)
}

export const stops: FakeFixture = {
  id: STOPS_ID,
  start: {
    title: "Show the cutoff on the start list",
    place: { repository: "example/race-timer", branch: "feat/cutoff-column" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("s1", ago(40), "Show the cutoff on the start list."),
    runStart("s1", ago(40)),
    ...run("s1", 1, "bun test start-list", ago(39, 50), ago(39, 30)),
    {
      turn: "s1",
      ago: ago(39, 20),
      event: {
        type: "rate_limit.sample",
        window: "five_hour",
        utilization: 1,
        resetsAt: nextSix(),
        status: "rejected",
      },
    },
    result("s1", ago(39, 20), "error"),

    message("s2", ago(20), "Go on with the column."),
    runStart("s2", ago(20)),
    ...run("s2", 2, "bun run build", ago(19, 50)),
    {
      turn: "s2",
      ago: ago(19, 30),
      event: { type: "run.cancel", from: "running", step: 2 },
    },
    result("s2", ago(19, 29), "error"),

    message("s3", ago(10), "Keep the column narrow at phone width."),
    runStart("s3", ago(10)),
    ...run("s3", 3, "bun test", ago(9, 50)),
    // "Send now": the stop, then the message of the next turn at once.
    {
      turn: "s3",
      ago: ago(9, 40),
      event: { type: "run.cancel", from: "running", step: 3 },
    },
    message("s4", ago(9, 40), "Only minutes at 390px, please."),
    result("s3", ago(9, 39), "error"),
    runStart("s4", ago(9, 39)),
    {
      turn: "s4",
      ago: ago(9, 30),
      event: {
        type: "model.refusal",
        reason: "cap",
        status: 429,
        message: "The spend cap of this run is used up.",
      },
    },
    ...block(
      "s4",
      4,
      "text",
      "At 390px the column shows only minutes.\n\nThe full time shows in a tooltip.",
      ago(9, 20),
      ago(9, 10),
    ),
    result("s4", ago(9, 10), "success"),
  ],
  // An open pull request whose test check failed, and two commits that
  // wait to be pushed.
  gaps: (now) => ({
    stateSince: now - ago(9, 10),
    pullRequests: [
      {
        number: 214,
        title: "Show the cutoff on the start list",
        state: "open",
        checks: [
          {
            name: "test",
            state: "failed",
            startedAt: now - ago(8),
            endedAt: now - ago(6, 30),
          },
          {
            name: "lint",
            state: "passed",
            startedAt: now - ago(8),
            endedAt: now - ago(7, 20),
          },
        ],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
    ],
    uncommitted: null,
    toPush: { commits: 2, branch: "feat/cutoff-column" },
  }),
}
