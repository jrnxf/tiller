import { expect, test } from "bun:test"

import {
  folderNames,
  groupByPlace,
  groupStartOf,
  moveGroup,
  orderGroups,
  placeLabel,
  shortNames,
} from "./groups"
import { summary } from "./summaries.fixtures"

import type { ThreadPlace } from "../../protocol"
import type { ListThread } from "./join"

/** The groups of one thread for each repository, newest first. */
function groups(...repositories: string[]) {
  const threads: ListThread[] = repositories.map((repository) => ({
    source: "runner",
    place: "mac",
    summary: summary({ place: { repository } }),
  }))
  return groupByPlace(threads)
}

const keys = (list: readonly { key: string }[]) => list.map((g) => g.key)

// Bug: a new repository lands under the groups that the owner sorted, out
// of sight, and a repository that left leaves a hole in the order.
test("a new repository enters at the top, and one that left leaves no hole", () => {
  const order = ["example/b", "example/gone", "example/a"]
  expect(
    keys(orderGroups(groups("example/a", "example/new", "example/b"), order)),
  ).toEqual(["example/new", "example/b", "example/a"])
})

// Bug: a move while the "Needs you" filter hides a repository drops that
// repository's place, so it jumps when the filter turns off.
test("a move keeps the place of a group that does not show", () => {
  const order = ["example/a", "example/hidden", "example/b", "example/c"]
  const shown = ["example/a", "example/b", "example/c"]
  const next = moveGroup(order, order, shown, "example/c", 0)
  expect(next).toEqual([
    "example/c",
    "example/hidden",
    "example/a",
    "example/b",
  ])
  expect(
    keys(orderGroups(groups("example/a", "example/b", "example/c"), next)),
  ).toEqual(["example/c", "example/a", "example/b"])
})

// Bug: with no saved order, a move under the "Needs you" filter pushes the
// groups that it hides to the top, so a group that the owner did not move
// falls from 2nd to 4th when the filter turns off.
test("a move under a filter keeps the hidden groups in place", () => {
  const all = ["example/a", "example/b", "example/c", "example/d"]
  const next = moveGroup([], all, ["example/b", "example/d"], "example/d", 0)
  expect(keys(orderGroups(groups(...all), next))).toEqual([
    "example/a",
    "example/d",
    "example/c",
    "example/b",
  ])
})

// Bug: two projects with the same repository name read as one project in the
// list, because each short name drops its owner.
test("a short name keeps its owner when another project has the same name", () => {
  expect([
    ...shortNames(groups("example/a", "other/A", "example/b")).values(),
  ]).toEqual(["example/a", "other/A", "b"])
})

// Bug: with no GitHub origin, a worktree thread stood as a project of its own,
// under the name of its branch.
test("a worktree thread goes with the project of its main checkout", () => {
  const at = (place: ThreadPlace): ListThread => ({
    source: "home",
    place: "mac",
    summary: summary({ place }),
  })
  const list = groupByPlace([
    at({
      folder: "/home/user/trees/api/fix",
      worktree: { main: "/home/user/one/api", base: "main" },
    }),
    at({ folder: "/home/user/two/api" }),
    at({ folder: "/home/user/one/api" }),
  ])
  expect(list.map((g) => [g.key, placeLabel(g.place), g.count])).toEqual([
    ["/home/user/one/api", "api", 2],
    ["/home/user/two/api", "api", 1],
  ])
})

// Bug: two projects with the same folder name and no remote both read as "api".
test("a project folder shows its parent only when another one has its name", () => {
  const at = (folder: string): ThreadPlace => ({ folder })
  const names = folderNames([
    at("/home/user/one/api"),
    at("/home/user/two/api"),
    at("/home/user/two/api"),
    at("/home/user/notes"),
    at("/home/user/a/lib/form"),
    at("/home/user/b/lib/form"),
    { folder: "/home/user/three/api", repository: "example/api" },
  ])
  expect([...names.values()]).toEqual([
    "one/api",
    "two/api",
    "a/lib/form",
    "b/lib/form",
  ])
})

// Bug: with no GitHub origin, a thread in a folder of a repository stood as a
// project of its own, beside the worktree threads of the same folder.
test("a thread in a folder of a repository goes with the repository", () => {
  const top = "/home/user/api"
  const list = groupByPlace(
    [
      { folder: `${top}/web`, checkout: top },
      {
        folder: "/home/user/trees/api/fix/web",
        worktree: { main: top, base: "main" },
      },
      { folder: top },
    ].map((place) => ({
      source: "home",
      place: "mac",
      summary: summary({ place }),
    })),
  )
  expect(list.map((g) => [g.key, placeLabel(g.place), g.count])).toEqual([
    [top, "api", 3],
  ])
})

// Bug: "New thread in" a project starts in the worktree of its last thread,
// among the changes of that thread, and not in the project.
test("a new thread of a project starts in its main checkout, on its machine", () => {
  const place = { repository: "example/a", folder: "/home/user/trees/fix" }
  const [group] = groupByPlace([
    // This one names no folder, so it says nothing.
    {
      source: "home",
      place: "mac",
      summary: summary({ place: { repository: "example/a" } }),
    },
    {
      source: "server",
      place: "mac",
      summary: summary({
        place: {
          ...place,
          worktree: { main: "/home/user/a", base: "main" },
        },
      }),
    },
  ])
  expect(group && groupStartOf(group, new Set())).toEqual({
    source: "server",
    folder: "/home/user/a",
    repository: "example/a",
  })
})

// Bug: + on a project of a machine whose address another runner took opened
// the new thread page on the home machine, with no word about it.
test("a project of a replaced machine starts only where another machine has it", () => {
  const at = (source: string, folder: string): ListThread => ({
    source,
    place: "mac",
    summary: summary({ place: { repository: "example/a", folder } }),
  })
  const start = (...threads: ListThread[]) =>
    groupStartOf({ key: "example/a", threads }, new Set(["replaced"]))
  const gone = at("replaced", "/home/other/a")
  expect(start(gone)).toBeNull()
  expect(start(gone, at("home", "/home/user/a"))).toMatchObject({
    source: "home",
    folder: "/home/user/a",
  })
})
