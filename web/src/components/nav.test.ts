import { deepEqual } from "@tanstack/react-router"
import { expect, test } from "bun:test"

import { newThreadIn } from "./nav"

// Bug: a second press on + of a project, after a change of the project chip,
// did nothing. The router drops a navigation to the same address when
// `deepEqual` finds the same state, so the page kept the other project.
test("the router sees a second press on + of a project as a new one", () => {
  const start = { source: "runner", folder: "/home/user/a" }
  expect(deepEqual(newThreadIn(start), newThreadIn(start))).toBe(false)
})
