import { describe, expect, test } from "bun:test"

import { repositoryRows } from "./workspace-view"

import type { ThreadGroup } from "@jrnxf/tiller/chat/client"

function group(
  place: ThreadGroup["place"],
  ids: string[],
  key = place.repository ?? place.folder ?? "",
): ThreadGroup {
  const threads = ids.map(
    (id) =>
      ({ summary: { id, place } }) as unknown as ThreadGroup["threads"][number],
  )
  return { key, place, threads, count: threads.length }
}

// Bug: a folder of the threads has no row, or a repository shows two times.
describe("repositoryRows", () => {
  test("one row for each group, then the repositories of the machine that no group has", () => {
    const rows = repositoryRows(
      [
        group({ repository: "acme/web", folder: "/home/user/web" }, ["a", "b"]),
        group({ folder: "/home/user/sketches" }, ["c"]),
      ],
      [
        { folder: "/home/user/web", repository: "Acme/Web" },
        { folder: "/home/user/api", repository: "acme/api" },
      ],
      // Bug: a settled thread ("b") counted as open.
      new Set(["a", "c"]),
    )
    expect(rows.map((row) => [row.label, row.repository, row.open])).toEqual([
      ["acme/web", "acme/web", 1],
      ["sketches", null, 1],
      ["acme/api", "acme/api", 0],
    ])
  })

  // Bug: a folder that "Add a repository" trusted shows no row, or a folder
  // of a thread shows a second row from the runner's list.
  test("the runner's folders that no thread names follow the groups", () => {
    const web = group({ repository: "acme/web", folder: "/home/user/web" }, [])
    web.threads = [
      {
        summary: { id: "a", place: { folder: "/home/user/web-2" } },
      } as unknown as ThreadGroup["threads"][number],
    ]
    const rows = repositoryRows(
      [web],
      [
        { folder: "/home/user/web-2", repository: null },
        { folder: "/home/user/web", repository: "acme/web" },
        { folder: "/home/user/new-repo", repository: null },
        { folder: "/home/user/api", repository: "acme/api" },
      ],
      new Set(["a"]),
    )
    expect(rows.map((row) => [row.label, row.repository, row.open])).toEqual([
      ["acme/web", "acme/web", 1],
      ["acme/api", "acme/api", 0],
      ["new-repo", null, 0],
    ])
  })
})
