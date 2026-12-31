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

// Bug: "api" took a newer folder that only has the text in its path, so Enter
// after the whole name of a folder started the thread in another one.
test("a search puts the folder of that name first, then the names, then the paths", () => {
  const items = [
    { folder: "/home/user/dev/api-work/web", label: "web" },
    { folder: "/home/user/dev/old-api", label: "old-api" },
    { folder: "/home/user/dev/api-docs", label: "api-docs" },
    { folder: "/home/user/dev/api", label: "acme/api" },
    { folder: "/home/user/dev/api-tools", label: "api-tools" },
  ]
  const [folders] = menuGroups(items, {
    query: "API",
    noFolder: true,
    choose: false,
  })
  expect(folders?.items.map((item) => item.label)).toEqual([
    "acme/api",
    "api-docs",
    "api-tools",
    "old-api",
    "web",
  ])
})
