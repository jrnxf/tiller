import { expect, test } from "bun:test"

import { FAKE_BASE, threadSources } from "./thread-sources"

const origin = "https://studio.example.com"

type Build = Parameters<typeof threadSources>[1]

const sourcesOf = (build: Partial<Build>) =>
  threadSources(origin, {
    dev: false,
    inShell: false,
    http2: true,
    atDoor: false,
    ...build,
  })

const urls = (build: Partial<Build>) =>
  sourcesOf(build).map(({ key, baseUrl }) => [key, baseUrl])

// Bug: over HTTP/1.1 the thread streams of the page take the 6 connections of
// its origin, so its other reads stall. Or a page that no machine serves asks
// its own origin for threads.
test("a page from a door reads its own origin, with few streams over HTTP/1.1", () => {
  expect(urls({ atDoor: true })).toEqual([["runner", origin]])
  const caps = (http2: boolean) =>
    sourcesOf({ atDoor: true, http2 }).map((source) => source.tailCap)
  expect(caps(false)).toEqual([2])
  expect(caps(true)).toEqual([undefined])
  expect(urls({})).toEqual([])
})

// Bug: an added machine moves the runner of this Mac from the first place, or
// two machines share one path.
test("the shell reads each added machine at the path of its runner", () => {
  const others = ["runner-1", "runner-2"].map((runner) => ({
    key: `runner:${runner}`,
    origin: `app://app/remote/${runner}`,
  }))
  expect(urls({ inShell: true, others })).toEqual([
    ["runner", "app://app/runner"],
    ["runner:runner-1", "app://app/remote/runner-1"],
    ["runner:runner-2", "app://app/remote/runner-2"],
  ])
})

// Bug: a dev build lists fake rows in the shell, whose thread view reads only
// the bridge, so the row opens nothing.
test("a dev build adds the fake source in the browser only", () => {
  expect(urls({ dev: true })).toEqual([["runner", FAKE_BASE]])
  expect(urls({ dev: true, inShell: true })).toEqual([
    ["runner", "app://app/runner"],
  ])
})
