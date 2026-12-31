// A thread with messages to branch from, and four branches (edit and branch
// spec). The first message is of an older runner, so it has no exact point.
// The third has a file and a note. The agent did not take the last one, so a
// branch from it is refused. The first threads of the branches: one that is
// in the list, one in the archive, one that was deleted, and one with no
// entry before the message.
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

import type { BranchOf } from "@jrnxf/tiller/chat/protocol"

const FIRST_ID = "5b0e7c12-93fd-4a68-8c21-e4a7d06f1b35"
const ARCHIVED_ID = "c84f1a6d-2b75-49e0-a3d9-17f5be6c0284"
const DELETED_ID = "e19d3c70-6a48-4f2b-b5c6-802d9f4e7a13"
const SKETCH_ID = "9a7d25e1-0c3b-4d84-91f6-3be8c72a5d40"

const PLACE = { repository: "example/race-timer", branch: "feat/limit" }

function start(title: string, branchOf?: BranchOf): FakeFixture["start"] {
  return {
    title,
    place: PLACE,
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
    ...(branchOf === undefined ? {} : { branchOf }),
  }
}

/** One turn that ended: 5 entries. */
function turn(
  id: string,
  at: number,
  text: string,
  said: string,
  more: Record<string, unknown> = { branchable: true },
): Line[] {
  const { event } = message(id, 0, text)
  return [
    { turn: id, ago: ago(at), event: { ...event, ...more } },
    runStart(id, ago(at)),
    ...block(id, 1, "text", said, ago(at - 1, 50), ago(at - 1, 40)),
    result(id, ago(at - 1, 40)),
  ]
}

const one = turn(
  "m1",
  95,
  "Where does the timer save a lap?",
  "In `src/laps/store.ts`. The function `saveLap` writes each lap as one row, and the results page reads the rows in order.",
  {},
)
const two = turn(
  "m2",
  80,
  "Add a limit of 5 laps in 10 seconds, so a double press does not save two.",
  "The limit is in `saveLap`. A sixth lap in 10 seconds gets a refusal, and the page shows it under the button.\n\nThe tests pass.",
)
const three = turn(
  "m3",
  61,
  "Match the refusal to the sketch.",
  "The refusal has the colors of the sketch. It stands under the button at each width, so the button does not move.",
  {
    branchable: true,
    attachments: [
      { id: SKETCH_ID, name: "refusal.svg", kind: "image", bytes: 420 },
    ],
    notes: [
      {
        id: "shorter",
        text: "Shorter words here.",
        on: {
          kind: "text",
          seq: 9,
          start: 55,
          end: 92,
          quote: "the page shows it under the button.",
          prefix: "",
          suffix: "",
        },
      },
    ],
  },
)
const four: Line[] = [
  {
    turn: "m4",
    ago: ago(41),
    event: {
      type: "user.message",
      text: "Now do the same for a pause.",
      branchable: true,
    },
  },
  result("m4", ago(41), "error"),
]

/** Two turns of a first thread that a branch copied: entries 2 to 11. */
const copy = [...one, ...two]
const copied = copy.length + 1

const branchOf = (thread: string): BranchOf => ({
  thread,
  entry: copied + 1,
  copied,
})

const branch = (
  id: string,
  title: string,
  thread: string,
  startedAgo: number,
  more: Line[] = [],
): FakeFixture => ({
  id,
  start: start(`${title} (branch)`, branchOf(thread)),
  startedAgo,
  state: "idle",
  gaps: () => ({ seenSeq: copied + more.length }),
  lines: [...copy, ...more],
})

export const branches: FakeFixture[] = [
  {
    id: FIRST_ID,
    start: start("Limit the laps of a double press"),
    state: "idle",
    gaps: () => ({ seenSeq: 100 }),
    lines: [...one, ...two, ...three, ...four],
    files: [
      {
        id: SKETCH_ID,
        name: "refusal.svg",
        type: "image/svg+xml",
        text: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#fafafa"/><rect x="220" y="120" width="200" height="56" rx="12" fill="#2f5d50"/><text x="320" y="155" text-anchor="middle" font-family="sans-serif" font-size="22" fill="#fff">Lap</text><text x="320" y="214" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#a3431f">Wait 10s for the next lap</text></svg>',
      },
    ],
  },
  branch(
    "7e4c0b98-51da-4f63-a2e7-d90b6c3f8a21",
    "Limit the laps of a double press",
    FIRST_ID,
    ago(33),
    turn(
      "b1",
      32,
      "Put the limit on the server, not in the page.",
      "The limit is in the route `POST /laps` now. The page shows the words of the server.",
    ),
  ),
  {
    id: ARCHIVED_ID,
    start: start("Name the laps of a relay"),
    state: "idle",
    gaps: () => ({ seenSeq: 100 }),
    lines: [
      ...copy,
      { ago: ago(35), event: { type: "thread.update", archived: true } },
    ],
  },
  branch(
    "2d91f6a4-c07e-4b35-8e1f-5a6c84d3b970",
    "Name the laps of a relay",
    ARCHIVED_ID,
    ago(36),
  ),
  branch(
    "b36a8e05-f4d1-4c97-9b20-e7d158ca6f43",
    "Show the best lap",
    DELETED_ID,
    ago(37),
  ),
  {
    id: "18c5d7f2-a9b6-4e04-8d3c-6f02e1b794ad",
    start: start("Print the results (branch)", {
      thread: DELETED_ID,
      entry: 2,
      copied: 1,
    }),
    state: "idle",
    lines: [],
  },
]
