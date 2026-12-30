// A thread whose branch has five files that are not committed (owner git
// issue 05): the Changes head shows "Commit", then "Push", then "Create
// PR", as the fake source takes each command.
import {
  ago,
  block,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

import type { PlaceFile } from "@jrnxf/tiller/chat/protocol"

export const OWNER_GIT_ID = "7d2e4a61-9b3c-4f58-8a17-2c6e0f9b4d35"

const REPOSITORY = "example/race-timer"

const files: PlaceFile[] = [
  { path: "src/splits/format.ts", added: 24, removed: 9 },
  { path: "src/splits/format.test.ts", added: 41, removed: 0, new: true },
  { path: "src/splits/list.tsx", added: 12, removed: 5 },
  { path: "src/riders/zone.ts", added: 8, removed: 2 },
  { path: "package-lock.json", added: 3, removed: 3 },
]

export const ownerGit: FakeFixture = {
  id: OWNER_GIT_ID,
  start: {
    title: "Show each split time in the rider's zone",
    place: { repository: REPOSITORY, branch: "fix/split-zone" },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  changes: {
    uncommitted: { files, more: 0 },
    branch: {
      base: "main",
      commits: 2,
      files: files.map((file) => ({ ...file, uncommitted: true as const })),
      more: 0,
    },
    ahead: 0,
    filtered: [],
    head: "4f1c9a2e7b3d5068c1e2f4a6b8d0c2e4f6a8b0d2",
    current: "fix/split-zone",
  },
  lines: [
    message(
      "g1",
      ago(42),
      "The split list shows the server time. Show each split in the rider's zone.",
    ),
    runStart("g1", ago(42)),
    ...block(
      "g1",
      1,
      "text",
      "Each split now formats in the zone of its rider. A new test covers a rider abroad.\n\nThe changes are not committed.",
      ago(39, 20),
      ago(39, 5),
    ),
    result("g1", ago(39, 5)),
  ],
  gaps: (now) => ({
    stateSince: now - ago(39, 5),
    pullRequests: [],
    uncommitted: { files: files.length, added: 88, removed: 19 },
    toPush: null,
  }),
}

const OWNER_GIT_ZONE_ID = "a3c85e19-6d2f-4b70-9e41-8f2b7c0d5e63"

/** The same changes on another branch. */
export const ownerGitZone: FakeFixture = {
  ...ownerGit,
  id: OWNER_GIT_ZONE_ID,
  start: {
    ...ownerGit.start,
    title: "Show each start time in the rider's zone",
    place: { repository: REPOSITORY, branch: "fix/start-zone" },
  },
  ...(ownerGit.changes === undefined
    ? {}
    : { changes: { ...ownerGit.changes, current: "fix/start-zone" } }),
}
