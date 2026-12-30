import { expect, test } from "bun:test"

import { ownFolder } from "./agents"

const home = { path: "/data/homes/t1" }
const session = { sessionId: "s1", nextStep: 3 }

// Bug: a folderless ACP thread ran in the home folder, above the data folder
// (runner issue 24). The move must not strand a session that an agent keeps
// by its folder: one saved before the move resumes in the home folder.
test("a folderless ACP thread runs in its own folder, and an older session resumes in the home folder", () => {
  expect(ownFolder(undefined, home, undefined)).toBe(home)
  expect(ownFolder(undefined, home, { ...session, cwd: home.path })).toBe(home)
  expect(ownFolder(undefined, home, session)).toBeUndefined()
  expect(ownFolder("/work/repo", home, undefined)).toBeUndefined()
})
