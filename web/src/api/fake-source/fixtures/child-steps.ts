// The child steps of a turn (tools for threads issue 08): a parent thread
// that starts two child threads and waits for both, in the shapes of the
// recorded run `child-threads` (tool names `mcp__thread__start` and
// `mcp__thread__wait`, each result as JSON). The turn links pull request
// #421. A notice of the watch then starts the fix of #421, which the owner
// stops. The notices of the children start the last four turns, which show as
// one item: a chat with each child. The first child is done. The second one runs, so its card has a live mark and its
// panel row has "Stop".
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
  type Line,
} from "./lines"

export const CHILD_STEPS_ID = "5e2a9c71-3b4d-4f86-8a1e-6c9d2b7f4e03"
export const BUG_CHILD_ID = "9a3f1c52-7e4b-4d18-b6a2-1f8e5c3d9b70"
export const TESTS_CHILD_ID = "2c7e5b19-4a6d-4e3f-9b81-7d0a6f2e8c45"

const REPOSITORY = "example/race-day"
const PLACE = { repository: REPOSITORY, branch: "fix/login-session" }

/** A `thread.start` call, with the JSON result that the runner gives. */
function start(
  turn: string,
  step: number,
  title: string,
  child: string,
  from: number,
  end: number,
): Line[] {
  return call(
    turn,
    step,
    "mcp__thread__start",
    { title, prompt: `${title}.` },
    from,
    end,
    JSON.stringify({ thread: child, title, state: "running" }),
  )
}

/** The notice that the runner sends when a child ends a turn. */
function notice(turn: string, at: number, thread: string, text: string): Line {
  return {
    turn,
    ago: at,
    event: {
      type: "user.message",
      text,
      from: { kind: "thread", thread, toolUseId: "" },
    },
  }
}

export const childSteps: FakeFixture = {
  id: CHILD_STEPS_ID,
  start: {
    title: "Fix the login session bug",
    place: PLACE,
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  // The panel reads the pull request of the turn from the summary.
  gaps: () => ({
    pullRequests: [
      {
        number: 421,
        title: "Compare the session expiry in ms",
        state: "open",
        checks: [],
        fixer: null,
        tries: 0,
        triesLimit: null,
      },
    ],
  }),
  lines: [
    message(
      "k1",
      ago(24),
      "Find the login bug, and run the tests in a second thread while you look.",
    ),
    runStart("k1", ago(24)),
    ...start(
      "k1",
      1,
      "Find the login bug",
      BUG_CHILD_ID,
      ago(23, 58),
      ago(23, 57),
    ),
    ...start(
      "k1",
      2,
      "Run the tests",
      TESTS_CHILD_ID,
      ago(23, 57),
      ago(23, 56),
    ),
    ...call(
      "k1",
      3,
      "mcp__thread__wait",
      { threads: [BUG_CHILD_ID, TESTS_CHILD_ID] },
      ago(23, 55),
      ago(19, 10),
      JSON.stringify({
        timedOut: false,
        threads: [
          {
            thread: BUG_CHILD_ID,
            title: "Find the login bug",
            state: "idle",
            answer: "The session check compares the expiry in seconds with ms.",
          },
          {
            thread: TESTS_CHILD_ID,
            title: "Run the tests",
            state: "idle",
            answer: "All 12 tests pass.",
          },
        ],
      }),
    ),
    ...run("k1", 4, "bun test session", ago(19), ago(18, 40)),
    {
      turn: "k1",
      ago: ago(18, 30),
      event: {
        type: "pr.link",
        repository: REPOSITORY,
        number: 421,
        url: `https://github.com/${REPOSITORY}/pull/421`,
        title: "Compare the session expiry in ms",
        by: "open",
      },
    },
    ...block(
      "k1",
      5,
      "text",
      "The login bug is in the session check: it compared the expiry in seconds with a time in ms.\n\nI fixed it and opened #421. All 12 tests pass.",
      ago(18, 20),
      ago(18),
    ),
    result("k1", ago(18)),

    {
      turn: "k2",
      ago: ago(9),
      event: {
        type: "user.message",
        text: "The check e2e failed on #421. Read its log with `pr.check_log`, fix it, and push.",
        from: { kind: "watch", repository: REPOSITORY, number: 421 },
      },
    },
    runStart("k2", ago(9)),
    ...run("k2", 6, "bun run e2e login", ago(8, 50)),
    {
      turn: "k2",
      ago: ago(8),
      event: { type: "run.cancel", from: "running", step: 6 },
    },
    result("k2", ago(7, 59), "error"),

    {
      turn: "k3",
      ago: ago(3),
      event: {
        type: "user.message",
        text: 'Child thread "Find the login bug" finished: The other session checks compare the expiry in ms already.',
        from: {
          kind: "thread",
          thread: BUG_CHILD_ID,
          toolUseId: "toolu_fixture_04",
        },
      },
    },
    runStart("k3", ago(3)),
    ...block(
      "k3",
      7,
      "text",
      "Good: the fix in #421 is the only change the bug needs.",
      ago(2, 50),
      ago(2, 40),
    ),
    result("k3", ago(2, 40)),

    notice(
      "k4",
      ago(2, 20),
      BUG_CHILD_ID,
      'Child thread "Find the login bug" finished: `session.test.ts` fails on main too. Do I fix it here?',
    ),
    runStart("k4", ago(2, 20)),
    ...call(
      "k4",
      8,
      "mcp__thread__send",
      {
        thread: BUG_CHILD_ID,
        text: "Yes. Fix it in the same pull request.",
        how: "auto",
      },
      ago(2, 15),
      ago(2, 14),
      JSON.stringify({ outcome: "started" }),
    ),
    ...block(
      "k4",
      9,
      "text",
      "One more test fails on main. I asked the child to fix it in #421.",
      ago(2, 12),
      ago(2, 10),
    ),
    result("k4", ago(2, 10)),

    notice(
      "k5",
      ago(1, 40),
      TESTS_CHILD_ID,
      'Child thread "Run the tests" ended with no success (error_during_execution): The disk is full, and the install stopped halfway.',
    ),
    runStart("k5", ago(1, 40)),
    ...call(
      "k5",
      10,
      "mcp__thread__send",
      {
        thread: TESTS_CHILD_ID,
        text: "I cleared the cache. Run the e2e tests on Safari too.",
        how: "auto",
      },
      ago(1, 12),
      ago(1, 11),
      JSON.stringify({ outcome: "started" }),
    ),
    ...block(
      "k5",
      11,
      "text",
      "The test run stopped on a full disk. I started it again.",
      ago(1, 9),
      ago(1, 8),
    ),
    result("k5", ago(1, 8)),

    notice(
      "k6",
      ago(0, 40),
      BUG_CHILD_ID,
      'Child thread "Find the login bug" finished: Fixed. All 14 tests pass:\n\n- `session.test.ts` read the clock two times\n- the expiry check now reads it once',
    ),
    runStart("k6", ago(0, 40)),
    ...block(
      "k6",
      12,
      "text",
      "The login bug and the old test failure are fixed in #421. The Safari run is not done yet.",
      ago(0, 34),
      ago(0, 30),
    ),
    result("k6", ago(0, 30)),
  ],
}

/** The first child: done. */
export const bugChild: FakeFixture = {
  id: BUG_CHILD_ID,
  start: {
    title: "Find the login bug",
    place: PLACE,
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
    parent: CHILD_STEPS_ID,
  },
  state: "idle",
  lines: [
    message("b1", ago(23, 57), "Find the login bug."),
    runStart("b1", ago(23, 57)),
    ...block(
      "b1",
      1,
      "text",
      "The other session checks compare the expiry in ms already.",
      ago(3, 20),
      ago(3, 5),
    ),
    result("b1", ago(3, 5)),
  ],
}

/** The second child: the owner asked it for more, and it runs now. */
export const testsChild: FakeFixture = {
  id: TESTS_CHILD_ID,
  start: {
    title: "Run the tests",
    place: PLACE,
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
    parent: CHILD_STEPS_ID,
  },
  state: "running",
  lines: [
    message("t1", ago(23, 56), "Run the tests."),
    runStart("t1", ago(23, 56)),
    ...block("t1", 1, "text", "All 12 tests pass.", ago(19, 30), ago(19, 20)),
    result("t1", ago(19, 20)),
    message("t2", ago(1, 10), "Run the e2e tests on Safari too."),
    runStart("t2", ago(1, 10)),
    ...run("t2", 2, "bun run e2e --project=safari", ago(1)),
  ],
}
