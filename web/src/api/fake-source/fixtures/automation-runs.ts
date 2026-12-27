// The threads that automations started (automations spec 5.15), one for each
// state of a row: a report, a quiet run after a report, an approval and a
// failure. The quiet one keeps the place of its report in the list.
import {
  ago,
  block,
  call,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

const start = {
  place: { repository: "example/race-timer", branch: "main" },
  provider: "claude",
  model: MODEL,
  permissionMode: "default",
}

const AUTOMATION = "e4f8b6ca-9ae8-44bd-963f-2cae8f4a7b10"

/** The message that starts a run, from its automation. */
function fired(turn: string, at: number, name: string, text: string): Line {
  const line = message(turn, at, text)
  const from = {
    kind: "automation",
    automation: AUTOMATION,
    name,
    run: crypto.randomUUID(),
    quiet: true,
  }
  return { ...line, event: { ...line.event, from } }
}

const says = (turn: string, text: string, from: number, end: number) =>
  block(turn, 1, "text", text, from, end)

const ran: FakeFixture = {
  id: "d1a7c3e5-2b4f-4c6d-8e9a-1f3b5d7c9e01",
  start: { ...start, title: "Merge queue" },
  state: "idle",
  lines: [
    fired("a1", ago(16), "Merge queue", "Get my pull requests merge-ready."),
    runStart("a1", ago(16)),
    ...says("a1", "Two pull requests are ready.", ago(15), ago(14)),
    result("a1", ago(14)),
  ],
}

const WATCH = "Tell me when main goes red"

const quiet: FakeFixture = {
  id: "d1a7c3e5-2b4f-4c6d-8e9a-1f3b5d7c9e02",
  start: { ...start, title: WATCH },
  state: "idle",
  lines: [
    fired("b1", ago(26 * 60), WATCH, "Read the last run of CI on main."),
    runStart("b1", ago(26 * 60)),
    ...says("b1", "Main is red: a test fails.", ago(1559), ago(1558)),
    result("b1", ago(1558)),
    fired("b2", ago(20), WATCH, "Read the last run of CI on main."),
    runStart("b2", ago(20)),
    {
      turn: "b2",
      ago: ago(19),
      event: {
        type: "automation.quiet",
        automation: AUTOMATION,
        reason: "Main is green.",
      },
    },
    result("b2", ago(18)),
  ],
}

const input = { command: "git push origin deps" }

const asks: FakeFixture = {
  id: "d1a7c3e5-2b4f-4c6d-8e9a-1f3b5d7c9e03",
  start: { ...start, title: "Update the dependencies" },
  state: "waiting",
  lines: [
    fired("c1", ago(130), "Update the dependencies", "Update them."),
    runStart("c1", ago(130)),
    ...call("c1", 1, "Bash", input, ago(120)),
    {
      turn: "c1",
      ago: ago(120),
      event: {
        type: "approval",
        id: "approval-c1",
        step: 1,
        toolUseId: "toolu_c1_1",
        toolName: "Bash",
        input,
        question: "Wants to push to deps",
        reason: "",
        effect: "",
        fields: [],
        body: "",
        calls: 1,
        state: "pending",
      },
    },
  ],
}

const fails: FakeFixture = {
  id: "d1a7c3e5-2b4f-4c6d-8e9a-1f3b5d7c9e04",
  start: { ...start, title: "Review my commits for bugs" },
  state: "failed",
  lines: [
    fired("d1", ago(16 * 60), "Review my commits", "Review my commits."),
    runStart("d1", ago(16 * 60)),
    result("d1", ago(958), "error"),
  ],
}

export const automationRuns = [ran, quiet, asks, fails]
