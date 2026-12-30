// A family of threads (thread family spec 5): a parent with two subagents and
// eight children. One child needs the owner, one failed, two work, and four
// are finished, so they fold in the sidebar.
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

import type { ThreadState } from "@jrnxf/tiller/chat/protocol"

export const FAMILY_ID = "5a1c7e30-4d2b-4f8a-9b6e-0c3d5e7f9a10"

const start = {
  place: { repository: "example/race-timer", branch: "feat/live-results" },
  provider: "claude",
  model: MODEL,
  permissionMode: "acceptEdits",
}

type Helper = { title: string; from: number; end?: number }

/** The Agent calls of a turn, each with the step number of its place. */
const helpers = (turn: string, list: readonly Helper[]): Line[] =>
  list.flatMap(({ title, from, end }, index) =>
    call(
      turn,
      index + 1,
      "Agent",
      { description: title, prompt: title, subagent_type: "Explore" },
      from,
      end,
      "Done.",
    ),
  )

function child(
  n: number,
  title: string,
  from: number,
  {
    state = "idle",
    end,
    subagents = [],
    rest = [],
  }: {
    state?: ThreadState["state"]
    /** The end of its turn, or none while it runs. */
    end?: number
    subagents?: readonly Helper[]
    rest?: readonly Line[]
  },
): FakeFixture {
  const turn = `y${n}`
  return {
    id: `5a1c7e30-4d2b-4f8a-9b6e-0c3d5e7f9a2${n}`,
    start: { ...start, title, parent: FAMILY_ID },
    state,
    lines: [
      message(turn, from, `${title}.`),
      runStart(turn, from),
      ...helpers(turn, subagents),
      ...rest,
      ...(end === undefined
        ? []
        : [
            ...block(turn, 9, "text", "The work is done.", end + 4000, end),
            result(turn, end, state === "failed" ? "error" : "success"),
          ]),
    ].toSorted((a, b) => b.ago - a.ago),
  }
}

const parent: FakeFixture = {
  id: FAMILY_ID,
  start: { ...start, title: "Show the results live" },
  state: "running",
  lines: [
    message("y0", ago(58), "Show the results of a race while it runs."),
    runStart("y0", ago(58)),
    ...helpers("y0", [
      {
        title: "Read how the timer stores a split",
        from: ago(57),
        end: ago(54),
      },
      { title: "Compare two live transports", from: ago(56), end: ago(52) },
    ]),
    ...block(
      "y0",
      3,
      "text",
      "Each part has its own thread. I wait for the last ones.",
      ago(51),
      ago(50),
    ),
    ...run("y0", 4, "git log --oneline -5", ago(2)),
  ].toSorted((a, b) => b.ago - a.ago),
}

/** The parent and its children, in start order. */
export const family: readonly FakeFixture[] = [
  parent,
  child(1, "Send each split to the page", ago(49), {
    end: ago(31),
    subagents: [
      { title: "Find each writer of a split", from: ago(48), end: ago(45) },
    ],
  }),
  child(2, "Draw the board of a race", ago(48), {
    state: "running",
    subagents: [
      { title: "Read the table styles", from: ago(47), end: ago(44) },
      { title: "Check the board at phone width", from: ago(6) },
    ],
  }),
  child(3, "Keep the order of two equal times", ago(47), { end: ago(39) }),
  child(4, "Load the old results", ago(44), {
    state: "failed",
    end: ago(29),
    subagents: [
      { title: "Read the export of last year", from: ago(43), end: ago(38) },
    ],
  }),
  child(5, "Test a race with 500 runners", ago(38), {
    end: ago(12),
    subagents: [
      { title: "Make the runners", from: ago(37), end: ago(33) },
      { title: "Measure the page", from: ago(32), end: ago(14) },
      { title: "Measure the server", from: ago(32), end: ago(15) },
    ],
  }),
  child(6, "Publish a preview of the board", ago(26), {
    state: "waiting",
    subagents: [
      { title: "Read the deploy steps", from: ago(25), end: ago(23) },
    ],
    rest: [
      ...run("y6", 5, "bun run preview", ago(18)),
      {
        turn: "y6",
        ago: ago(18),
        event: {
          type: "approval",
          id: "approval-y6",
          step: 5,
          toolName: "Bash",
          toolUseId: "toolu_y6_5",
          input: { command: "bun run preview" },
          reason: null,
          question: "Run `bun run preview`?",
          effect: "",
          fields: [],
          body: null,
          calls: 1,
          state: "pending",
        },
      },
    ],
  }),
  child(7, "Write the help page", ago(22), { end: ago(9) }),
  child(8, "Read the board aloud", ago(8), {
    state: "running",
    rest: run("y8", 5, "bun test board", ago(3)),
  }),
]
