import { NO_FOLDER } from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { matches } from "./new-thread-chips"

// Bug: "No project" stayed above the match, so Enter after the name of a
// folder started the thread in no project.
test("a search for a folder keeps No project out of the list", () => {
  const folder = { folder: "/home/user/dev/expenses", label: "expenses" }
  const found = (query: string) =>
    [NO_FOLDER, folder]
      .filter((item) => matches(item, query))
      .map((item) => item.label)
  expect(found("expen")).toEqual(["expenses"])
  expect(found("no proj")).toEqual(["No project"])
  expect(found("zzz")).toEqual([])
  expect(found(" ")).toEqual(["No project", "expenses"])
})
