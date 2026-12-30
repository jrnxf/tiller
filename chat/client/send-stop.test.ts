import { expect, test } from "bun:test"

import { CHECKOUT, NEW_WORKTREE } from "./branch-chip"
import { sendStop, type SendPlace, type SendView } from "./send-stop"

import type { FolderBranch } from "../protocol"

const main: FolderBranch = {
  current: "main",
  base: "main",
  branches: [{ name: "main", ref: "refs/heads/main" }],
  working: 0,
}
const checkout: SendPlace = { branch: main, pick: CHECKOUT }
const worktree: SendPlace = {
  branch: { ...main, working: 1 },
  pick: NEW_WORKTREE,
}
const press: SendView = { text: "Fix it", files: ["a"], picks: "", place: null }

const CHANGED = "The message changed before it went. Send it again."
const movedTo = (label: string) =>
  `The place changed to “${label}”. Send it again to start there.`

// The bug: during the read of the branch or an upload, the page changes, and
// the thread starts in a checkout where another thread works, on another
// branch than the chip said, or without the last words or pick of the owner.
test("a send stops when the page is not what it was at the press", () => {
  const stop = (said: SendPlace | null, place: SendPlace, now = {}) =>
    sendStop({ ...press, place: said }, { ...press, place, ...now })

  // The words, a file or a pick changed. This comes before a new place.
  expect(stop(checkout, checkout, { text: "Fix it now" })).toBe(CHANGED)
  expect(stop(checkout, checkout, { files: [] })).toBe(CHANGED)
  expect(stop(checkout, worktree, { picks: "other" })).toBe(CHANGED)

  // Another thread started in the checkout, or ended.
  expect(stop(checkout, worktree)).toBe(movedTo("New worktree from main"))
  expect(stop(worktree, checkout)).toBe(movedTo("main"))
  // The chip had an old branch name.
  const feature = { branch: { ...main, current: "feature" }, pick: CHECKOUT }
  expect(stop(checkout, feature)).toBe(movedTo("feature"))
  // The read failed, and the chip said "This checkout".
  const unread = { branch: null, pick: CHECKOUT }
  expect(stop(unread, worktree)).toBe(movedTo("New worktree from main"))
  // The folder can have no worktree any more.
  expect(stop({ branch: null, pick: NEW_WORKTREE }, unread)).toBe(
    movedTo("This checkout"),
  )

  // No change: the same place, a name that only now loads, and no chip.
  expect(stop(checkout, checkout)).toBeNull()
  expect(stop(checkout, { ...worktree, pick: CHECKOUT })).toBeNull()
  expect(stop(unread, checkout)).toBeNull()
  expect(stop({ branch: null, pick: NEW_WORKTREE }, worktree)).toBeNull()
  expect(stop(null, worktree)).toBeNull()
})
