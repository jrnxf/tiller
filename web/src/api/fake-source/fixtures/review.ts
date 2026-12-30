// A thread with one file for each state of the review (review screen spec
// 3.4), in a list over the limit of 200 files. The diffs come from these
// rows (`../diff.ts`).
import { PLACE_FILES_CAP, type PlaceFile } from "@jrnxf/tiller/chat/protocol"

import {
  ago,
  block,
  message,
  MODEL,
  result,
  runStart,
  type FakeFixture,
} from "./lines"

export const REVIEW_ID = "5b8f2c17-3e94-4a6d-b0c8-91d7e4f2a635"

/** One file for each state. The names sort before those of `routine`. */
const states: PlaceFile[] = [
  // A name that is not UTF-8, as git quotes it.
  { path: '"docs/caf\\351.md"', added: 3, removed: 1, unreadable: true },
  { path: "assets/finish-line.png", added: 0, removed: 0, binary: true },
  // Generated: folded by its name.
  { path: "bun.lock", added: 18, removed: 11 },
  // Over 20,000 rows: cut.
  { path: "data/results-2026.csv", added: 24_000, removed: 0, new: true },
  // Over 8MB.
  { path: "data/track-points.json", added: 0, removed: 0, uncounted: true },
  // No line changed, such as a new mode.
  { path: "scripts/import.sh", added: 0, removed: 0 },
  { path: "src/riders/legacy-zone.ts", added: 0, removed: 64, deleted: true },
  { path: "src/riders/zone.test.ts", added: 38, removed: 0, new: true },
  { path: "src/riders/zone.ts", added: 21, removed: 9 },
  // A long diff of 10,000 lines.
  { path: "src/splits/fixtures.ts", added: 6200, removed: 3800 },
  { path: "src/splits/format.ts", added: 24, removed: 9 },
  {
    path: "src/splits/locked/keys.ts",
    added: 0,
    removed: 0,
    uncounted: true,
    unsearchable: true,
  },
]

/** Small edits that fill the list to its limit. */
const routine: PlaceFile[] = Array.from(
  { length: PLACE_FILES_CAP - states.length },
  (_, at) => ({
    path: `src/stages/stage-${String(at + 1).padStart(3, "0")}.ts`,
    added: 1 + (at % 5),
    removed: at % 3,
  }),
)

const files = [...states, ...routine]

export const review: FakeFixture = {
  id: REVIEW_ID,
  start: {
    title: "Move every split time to the rider's zone",
    place: { repository: "example/race-timer", branch: "feat/rider-zones" },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  changes: {
    uncommitted: { files, more: 14 },
    branch: {
      base: "main",
      files: states.map((file) => ({ ...file, uncommitted: true as const })),
      more: 0,
    },
    ahead: 0,
    head: "9c3e7a1f5b2d4860e7c1a9f3b5d7082e4c6a8f01",
    current: "feat/rider-zones",
  },
  lines: [
    message("v1", ago(65), "Move every split time to the zone of its rider."),
    runStart("v1", ago(65)),
    ...block(
      "v1",
      1,
      "text",
      "Each stage now reads the zone of the rider. The change touches many files, so look at `src/riders/zone.ts` first.",
      ago(58, 20),
      ago(58, 5),
    ),
    result("v1", ago(58, 5)),
  ],
  gaps: (now) => ({
    stateSince: now - ago(58, 5),
    pullRequests: [],
    uncommitted: {
      files: files.length + 14,
      added: files.reduce((sum, file) => sum + file.added, 0),
      removed: files.reduce((sum, file) => sum + file.removed, 0),
    },
    toPush: null,
  }),
}
