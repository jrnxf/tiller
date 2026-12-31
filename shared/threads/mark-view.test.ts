import { expect, test } from "bun:test"

import { markHue, markLetters } from "./mark-view"

// Bug: the sidebar passed the name of a repository and the thread view its
// `owner/name`, so one repository had two marks ("RT" and "ER").
test("a repository gets the same mark from its name and from owner/name", () => {
  expect(markLetters("example/rocket-tool")).toBe("RT")
  expect(markLetters("rocket-tool")).toBe("RT")
  expect(markHue("example/rocket-tool")).toBe(markHue("rocket-tool"))
})
