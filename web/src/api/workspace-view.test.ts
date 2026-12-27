import { describe, expect, test } from "bun:test"

import { repositoryRows } from "./workspace-view"

import type { ThreadGroup } from "@jrnxf/tiller/chat/client"

function group(
  place: ThreadGroup["place"],
  count: number,
  key = place.repository ?? place.folder ?? "",
): ThreadGroup {
  return { key, place, threads: [], count }
}

// Bug: a folder of the threads has no row, or a repository of the host shows
// two times.
describe("repositoryRows", () => {
  test("one row for each group, then the host repositories that no group has", () => {
    const rows = repositoryRows(
      [
        group({ repository: "acme/web", folder: "/home/user/web" }, 2),
        group({ folder: "/home/user/sketches" }, 1),
      ],
      { marks: ["acme/web", "acme/api"], waits: [], profiled: [], folders: [] },
    )
    expect(rows.map((row) => [row.label, row.repository, row.open])).toEqual([
      ["acme/web", "acme/web", 2],
      ["sketches", null, 1],
      ["acme/api", "acme/api", 0],
    ])
  })

  // Bug: the Repositories count leaves out a repository that only a waiting
  // profile or an approved profile names (desktop shell issue 22).
  test("a repository that only a waiting or an approved profile names gets a row", () => {
    const rows = repositoryRows([], {
      marks: [],
      waits: ["acme/api"],
      profiled: ["acme/site"],
      folders: [],
    })
    expect(rows.map((row) => row.repository)).toEqual(["acme/api", "acme/site"])
  })

  // Bug: a folder that "Add a repository" trusted shows no row, or a folder
  // of a thread shows a second row from the runner's list.
  test("the runner's folders that no thread names follow the groups", () => {
    const web = group({ repository: "acme/web", folder: "/home/user/web" }, 1)
    web.threads = [
      {
        summary: { place: { folder: "/home/user/web-2" } },
      } as unknown as ThreadGroup["threads"][number],
    ]
    const rows = repositoryRows([web], {
      marks: ["acme/api"],
      waits: [],
      profiled: [],
      folders: [
        { folder: "/home/user/web-2", repository: null },
        { folder: "/home/user/web", repository: "acme/web" },
        { folder: "/home/user/new-repo", repository: null },
        { folder: "/home/user/api", repository: "acme/api" },
      ],
    })
    expect(rows.map((row) => [row.label, row.repository, row.open])).toEqual([
      ["acme/web", "acme/web", 1],
      ["acme/api", "acme/api", 0],
      ["new-repo", null, 0],
    ])
  })
})
