import { expect, test } from "bun:test"

import { matches, menuGroups } from "./new-thread-chips"

// Bug: "No project" stayed above the match, so Enter after the name of a
// folder started the thread in no project.
test("a search puts each folder that matches before No project", () => {
  const items = [
    { folder: "/home/user/dev/expenses", label: "expenses" },
    { folder: "/home/user/dev/prototype", label: "prototype" },
  ]
  const found = (query: string) =>
    menuGroups(items, { query, noFolder: true, choose: false })
      .flatMap((group) => group.items)
      .filter((item) => matches(item, query))
      .map((item) => item.label)
  expect(found("expen")).toEqual(["expenses"])
  expect(found("pro")).toEqual(["prototype", "No project"])
  expect(found("no proj")).toEqual(["No project"])
  expect(found("zzz")).toEqual([])
  expect(found(" ")).toEqual(["No project", "expenses", "prototype"])
})
