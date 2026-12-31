import { expect, test } from "bun:test"

import { pathOfNote } from "./open-note"

// The bug: the agent renames the file of my note and commits it. Then it makes
// a small new file at the old path. My note goes to that file, which has none
// of its lines, and "Add note" goes off.
test("a note stays on the renamed file when a new file takes the old path", () => {
  const note: Parameters<typeof pathOfNote>[0] = {
    file: "new.ts",
    on: {
      kind: "diff",
      file: "old.ts",
      side: "new",
      start: 1,
      end: 1,
      source: { commit: "a1b2c3" },
      lines: "+one",
    },
  }
  const pathIn = (...list: string[]) =>
    pathOfNote(
      note,
      (path) => path,
      (path) => list.includes(path),
    )
  expect(pathIn("new.ts", "old.ts")).toBe("new.ts")
  // The rename ended: the lines are at the old path again.
  expect(pathIn("old.ts")).toBe("old.ts")
})
