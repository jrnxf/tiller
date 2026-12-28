import { expect, mock, test } from "bun:test"

import * as shellModule from "../lib/shell"
import { setShellMachines } from "./other-machines"
import { FAKE_BASE, threadSources } from "./thread-sources"

import type * as ThreadSources from "./thread-sources"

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
    runner,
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

// Bug: a machine that refused the app once, as before a Reinstall of its
// runner, shows no thread again until the owner starts the app again.
test("a machine that refused the app is read again when its connection comes back", async () => {
  const runner = "runner-1"
  let refuses = true
  let reads = 0
  const fetchStub = (input: unknown, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    if (pathname === `/remote/${runner}/v1/info`) {
      reads += 1
      if (refuses) {
        return Promise.resolve(
          Response.json(
            { code: "runner_other", message: "Another runner." },
            { status: 410 },
          ),
        )
      }
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("gone")))
    })
  }
  const realShell = { ...shellModule }
  const realFetch = globalThis.fetch
  const shellApi = {
    remoteLinks: () => new Promise(() => undefined),
    remoteMachines: () => Promise.resolve([]),
    onRemoteLinks: () => () => undefined,
  }
  Object.assign(globalThis, {
    window: {
      location: { origin: "https://tiller.example.com" },
      fetch: fetchStub,
    },
    fetch: fetchStub,
  })
  mock.module("../lib/shell", () => ({ ...realShell, shell: shellApi }))
  const specifier = "./thread-sources?link-test"
  const { appThreadList } = (await import(specifier)) as typeof ThreadSources
  const link = (state: "up" | "connecting") =>
    setShellMachines([{ runner, name: "build-box", link: state }])
  const connection = () =>
    appThreadList()
      .snapshot()
      .sources.find(({ config }) => config.key === `runner:${runner}`)
      ?.connection
  const settle = async (state: "refused" | "connecting") => {
    for (let tries = 0; connection() !== state && tries < 200; tries += 1) {
      await Bun.sleep(5)
    }
    expect(connection()).toBe(state)
  }
  try {
    appThreadList()
    link("up")
    await settle("refused")
    refuses = false
    link("connecting")
    expect(connection()).toBe("refused")
    link("up")
    await settle("connecting")
    // A source that reads the machine goes on through a short cut.
    const before = reads
    link("connecting")
    link("up")
    expect(reads).toBe(before)
  } finally {
    setShellMachines([])
    appThreadList().setSources([])
    mock.module("../lib/shell", () => realShell)
    Object.assign(globalThis, { fetch: realFetch })
    Reflect.deleteProperty(globalThis, "window")
  }
})
