import { expect, mock, test } from "bun:test"

import * as shellModule from "../lib/shell"
import { setShellMachines } from "./other-machines"
import { FAKE_BASE, threadSources } from "./thread-sources"

import type { HubState } from "../../../desktop/contract"
import type * as ThreadSources from "./thread-sources"

const origin = "https://tiller.example.com"

const kinds = (build: { dev: boolean; inShell: boolean; hub?: boolean }) =>
  threadSources(origin, { hub: false, http2: true, ...build }).map(
    (source) => `${source.kind} ${source.baseUrl}`,
  )

// Bug: the browser app lists no hub, so the phone shows no thread of a Mac;
// or the shell with no hub lists one, and the bridge answers 404 under a
// banner.
test("the browser reads its hub, and the shell reads the hub only once paired", () => {
  expect(kinds({ dev: false, inShell: false })).toEqual([`hub ${origin}`])
  expect(kinds({ dev: false, inShell: true })).toEqual([
    "runner app://app/runner",
  ])
  expect(kinds({ dev: false, inShell: true, hub: true })).toEqual([
    "runner app://app/runner",
    "hub app://app/hub",
  ])
  // Over HTTP/1.1 the hub shares the 6 connections of its origin.
  const caps = (http2: boolean) =>
    threadSources(origin, {
      dev: false,
      inShell: false,
      hub: false,
      http2,
    }).map((source) => source.tailCap)
  expect(caps(false)).toEqual([2])
  expect(caps(true)).toEqual([undefined])
})

// Bug: a paired hub or an added machine that answers later moves the runner of
// this Mac from the first place, or two machines share one path.
test("the shell reads each added machine at the path of its runner", () => {
  const others = ["runner-1", "runner-2"].map((runner) => ({
    key: `runner:${runner}`,
    runner,
    origin: `app://app/remote/${runner}`,
  }))
  const sources = threadSources(origin, {
    dev: false,
    inShell: true,
    hub: true,
    http2: true,
    others,
  })
  expect(sources.map(({ key, baseUrl }) => [key, baseUrl])).toEqual([
    ["runner", "app://app/runner"],
    ["runner:runner-1", "app://app/remote/runner-1"],
    ["runner:runner-2", "app://app/remote/runner-2"],
    ["hub", "app://app/hub"],
  ])
})

// Bug: a dev build lists fake rows in the shell, whose thread view reads
// only the bridge, so the row opens nothing; or it drops the hub in the
// browser.
test("a dev build adds the fake source in the browser only", () => {
  expect(kinds({ dev: true, inShell: false })).toEqual([
    `hub ${origin}`,
    `runner ${FAKE_BASE}`,
  ])
  expect(kinds({ dev: true, inShell: true })).toEqual([
    "runner app://app/runner",
  ])
})

// Bug: the Mac app showed no hub threads after a pairing, because a newer
// hub check that failed dropped the answer of the older one. And an older
// "unpaired" answer must not remove the hub, not even for a moment, while a
// newer check is out or after a newer "paired" one.
test("a failed newer hub check keeps the older answer, and an older answer cannot undo a newer one", async () => {
  const runner: HubState["runner"] = { state: "none" }
  const paired: HubState = {
    state: "paired",
    url: "https://hub.example.com",
    hub: { id: "hub-1", name: "Example hub" },
    device: "paired",
    runner,
  }
  const unpaired: HubState = { state: "none", runner }
  const answers: {
    resolve: (hub: HubState) => void
    reject: (error: Error) => void
  }[] = []
  const getHub = () =>
    new Promise<HubState>((resolve, reject) => {
      answers.push({ resolve, reject })
    })
  // Each source read waits until its source leaves, so no read goes out.
  const fetchStub = (_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("gone")))
    })
  const realShell = { ...shellModule }
  const realFetch = globalThis.fetch
  const shellApi = {
    getHub,
    remoteLinks: () => Promise.resolve([]),
    remoteMachines: () => Promise.resolve([]),
    onRemoteLinks: () => () => undefined,
  }
  Object.assign(globalThis, {
    window: { location: { origin: "https://tiller.example.com" } },
    fetch: fetchStub,
  })
  mock.module("../lib/shell", () => ({ ...realShell, shell: shellApi }))
  // A copy of its own, so the list and the counters of this test stay out of
  // the module that the other test files import.
  const specifier = "./thread-sources?hub-test"
  const { appThreadList, syncHubSource } = (await import(
    specifier
  )) as typeof ThreadSources
  try {
    const kinds = () =>
      appThreadList()
        .snapshot()
        .sources.map((source) => source.config.kind)
    // The first list starts one check, and a pairing starts a newer one.
    appThreadList()
    const newer = syncHubSource()
    answers[0]?.resolve(paired)
    answers[1]?.reject(new Error("The runner did not answer."))
    await newer
    expect(kinds()).toEqual(["runner", "hub"])

    // An older "none" that answers while a newer check is out changes
    // nothing yet, so the hub row does not go and come back.
    const leave = syncHubSource()
    const pair = syncHubSource()
    answers[2]?.resolve(unpaired)
    await leave
    expect(kinds()).toEqual(["runner", "hub"])
    answers[3]?.resolve(paired)
    await pair
    expect(kinds()).toEqual(["runner", "hub"])

    // A leave starts a check, and a pairing a newer one that answers first.
    const older = syncHubSource()
    const newest = syncHubSource()
    answers[5]?.resolve(paired)
    await newest
    answers[4]?.resolve(unpaired)
    await older
    expect(kinds()).toEqual(["runner", "hub"])
  } finally {
    // The list stops reading, so no read of it outlives the test.
    appThreadList().setSources([])
    mock.module("../lib/shell", () => realShell)
    Object.assign(globalThis, { fetch: realFetch })
    Reflect.deleteProperty(globalThis, "window")
  }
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
    getHub: () => Promise.reject(new Error("No hub.")),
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
