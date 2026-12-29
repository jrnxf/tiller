import { expect, test } from "bun:test"

import { ICON_FAILED_MS, ICON_FRESH_MS, openRepositoryIcons } from "./icons"

import type { Repository, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

const repository = "acme/widgets"

function setup(place: ThreadSummary["place"]) {
  const h = {
    now: 0,
    threads: [{ place } as ThreadSummary],
    rows: [] as Pick<Repository, "folder" | "repository">[],
    /** The folders that a read finds. */
    there: new Set<string>(),
    reads: [] as string[],
    async icon() {
      const found = await icons.find("Acme/Widgets")
      return found === null ? null : Buffer.from(found.bytes).toString()
    },
  }
  const icons = openRepositoryIcons({
    threads: () => h.threads,
    repositories: () => h.rows,
    now: () => h.now,
    async read(folder) {
      h.reads.push(folder)
      if (!h.there.has(folder)) throw new Error("The folder is gone.")
      return {
        path: "icon.svg",
        type: "image/svg+xml",
        bytes: Buffer.from(`${h.reads.length}`),
      }
    },
  })
  return h
}

// The bug: the worktree of a thread goes with the thread, or the owner removes
// it, and the repository has no icon. Or each row of the thread list starts
// git again, and a new icon never shows.
test("the icon comes from the main checkout, and a read serves for an hour", async () => {
  const h = setup({
    folder: "/worktrees/fix",
    repository,
    worktree: { main: "/main", branch: "fix", base: "main" },
  })
  h.there.add("/main")
  expect(await h.icon()).toBe("1")
  h.now = ICON_FRESH_MS - 1
  expect(await h.icon()).toBe("1")
  h.now = ICON_FRESH_MS
  expect(await h.icon()).toBe("2")
  expect(h.reads).toEqual(["/main", "/main"])
})

// The bug: a repository that I took off and added again shows the icon from
// before.
test("a repository that goes and comes back is read again", async () => {
  const h = setup({ folder: "/main", repository })
  h.there.add("/main")
  expect(await h.icon()).toBe("1")
  h.threads = []
  expect(await h.icon()).toBeNull()
  h.rows = [{ folder: "/main", repository }]
  expect(await h.icon()).toBe("2")
})

// The bug: each request for a folder that is gone starts git, or a folder that
// is away for a moment takes the icon off for an hour.
test("a failed read serves for a minute, and keeps the icon from before", async () => {
  const h = setup({ folder: "/main", repository })
  expect([await h.icon(), await h.icon()]).toEqual([null, null])
  expect(h.reads).toHaveLength(1)
  h.there.add("/main")
  h.now = ICON_FAILED_MS
  expect(await h.icon()).toBe("2")

  h.there.clear()
  h.now += ICON_FRESH_MS
  expect([await h.icon(), await h.icon()]).toEqual(["2", "2"])
  expect(h.reads).toHaveLength(3)
})
