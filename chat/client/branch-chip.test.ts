import { expect, test } from "bun:test"

import {
  branchChipLabel,
  branchPickOf,
  CHECKOUT,
  NEW_WORKTREE,
} from "./branch-chip"

import type { FolderBranch } from "../protocol"

const branch: FolderBranch = {
  current: "fix/login",
  base: "main",
  branches: [{ name: "main", ref: "refs/heads/main" }],
  working: 0,
}

// The risk: a thread that starts beside a working one edits the same files,
// or a poll changes the pick of the owner before Send.
test("a busy checkout preselects a new worktree, and never over a pick", () => {
  const busy = { ...branch, working: 1 }
  expect(branchPickOf(branch, null)).toEqual(CHECKOUT)
  expect(branchPickOf(busy, null)).toEqual(NEW_WORKTREE)
  expect(branchPickOf(busy, CHECKOUT)).toEqual(CHECKOUT)
  expect(branchPickOf(branch, NEW_WORKTREE)).toEqual(NEW_WORKTREE)
})

// The risk: a command with a worktree that the runner always refuses.
test("a folder that can hold no worktree never sends one", () => {
  const none = { ...branch, working: 2, noWorktree: "commit" }
  expect(branchPickOf(none, NEW_WORKTREE)).toEqual(CHECKOUT)
  expect(branchPickOf(null, NEW_WORKTREE)).toEqual(CHECKOUT)
})

// The risk: the chip names the branch of the checkout as the start of a
// worktree, which starts from the default branch.
test("the chip of a new worktree names the branch that it starts from", () => {
  expect(branchChipLabel(branch, CHECKOUT)).toBe("fix/login")
  expect(branchChipLabel(branch, NEW_WORKTREE)).toBe("New worktree from main")
  expect(
    branchChipLabel(branch, {
      worktree: true,
      from: { name: "dev", ref: "refs/heads/dev" },
    }),
  ).toBe("New worktree from dev")
})
