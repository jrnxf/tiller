// The thread sources of the page (desktop shell spec 5.4 and 5.22, bridge
// issue item 9, hub copy issue 06), and the one thread list of the window:
// - in the desktop shell, the runner of this Mac through the bridge
//   (`app://app/runner`), in a dev build too, because the thread view of the
//   shell reads the bridge and a fake row would open nothing. Each machine
//   that the owner added over SSH joins it (`app://app/remote/<runner id>`),
//   and a paired hub, through the main process (`app://app/hub`);
// - in a dev build in the browser, the hub of the service that the Vite
//   proxy reaches, plus the fake source in the page as the runner;
// - in a page from the door of a runner, that runner, at the page origin, and
//   each other machine that the owner added, at its own (`./other-machines`);
// - else the hub of the service, at the page origin.
// Each list of the app (the thin sidebar, the alerts, the Dock badge) reads
// `appThreadList()`, so the window follows each source once.
import {
  browserSources,
  createThreadList,
  HTTP1_SHARED_TAIL_CAP,
  keepSavedThreads,
  shellSources,
  type Fetch,
  type SourceConfig,
  type StoragePort,
  type ThreadList,
} from "@jrnxf/tiller/chat/client"
import { BRIDGE_PATH } from "@jrnxf/tiller/chat/protocol"

import {
  APP_ORIGIN,
  HUB_BRIDGE_PATH,
  type HubState,
} from "../../../desktop/contract"
import { atDoor, shell } from "../lib/shell"
import { requireSignin } from "./client"
import { doorFetch } from "./door-fetch"
import { HOME, otherMachines, saysSignedOut } from "./other-machines"
import { makeProtocolClient } from "./protocol-client"
import { savedListAt, savedThreads } from "./saved-threads"
import { shellMachines } from "./shell-machines"
import { tabFetch } from "./tab-streams"

import type { FakeSource } from "./fake-source"
import type { OtherMachine } from "./other-machines"

/** The base URL of the fake source. Its `fetch` answers in the page. */
export const FAKE_BASE = "http://source.invalid"

let fake: Promise<FakeSource> | null = null

/**
 * The one fake source of a dev or test build. The thread view and the list
 * read the same one, so a change in it shows in both. A production build
 * never calls it, so Vite leaves it out of the bundle.
 */
export function fakeSource(): Promise<FakeSource> {
  // The import must sit in this branch: Vite drops it only from dead code.
  if (import.meta.env.DEV) {
    fake ??= import("./fake-source").then(({ createFakeSource }) => {
      const source = createFakeSource()
      // A dev check writes entries and states through it, from the console.
      Object.assign(globalThis, { fakeThreadSource: source })
      return source
    })
    return fake
  }
  return Promise.reject(new Error("A production build has no fake source."))
}

/**
 * Sends each request of a protocol client to the same path and query under
 * `base`: the bridge of the runner, the hub of the shell, or the origin of
 * the page for its hub.
 */
export function sendTo(
  base: string,
  send: Fetch = (input, init) => fetch(input, init),
): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url)
    const read = request.method === "GET" || request.method === "HEAD"
    return send(`${base}${url.pathname}${url.search}`, {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      ...(read ? {} : { body: await request.arrayBuffer() }),
    })
  }
}

/**
 * An answer of the door. `signin_required` means that this device holds no
 * session, or that the owner removed it: the page then shows the pairing
 * screen, and the device keeps nothing. A plain 401 is not from the door.
 */
async function fromDoor(response: Response): Promise<Response> {
  if (await saysSignedOut(response)) requireSignin()
  return response
}

/** A request of the protocol client, sent to the runner of this page. */
export async function toDoor(request: Request): Promise<Response> {
  return fromDoor(await sendTo(window.location.origin, doorFetch)(request))
}

/** A request of the protocol client, sent to the runner through the bridge. */
export const toBridge = sendTo(`${APP_ORIGIN}${BRIDGE_PATH}`)

/**
 * Which sources the window reads, by where it runs. `hub` says that the
 * shell holds a pairing. `atDoor` says that a runner serves the page. Any
 * other browser reads the hub of its origin.
 * `http2` says that the page came over HTTP/2 or later: over HTTP/1.1 the
 * page shares the 6 connections of the origin with its other requests, so
 * the source gets a lower cap of thread streams.
 */
export function threadSources(
  origin: string,
  build: {
    dev: boolean
    inShell: boolean
    hub: boolean
    http2: boolean
    atDoor?: boolean
    others?: readonly { key: string; origin: string; runner: string }[]
  },
): SourceConfig[] {
  if (build.inShell) {
    const [own, ...hub] = shellSources(
      APP_ORIGIN,
      build.hub ? `${APP_ORIGIN}${HUB_BRIDGE_PATH}` : undefined,
    )
    const others = (build.others ?? []).map(
      ({ key, origin: baseUrl, runner }) => ({
        key,
        kind: "runner" as const,
        baseUrl,
        runner,
        seenPath: true,
      }),
    )
    return [...(own === undefined ? [] : [own]), ...others, ...hub]
  }
  const cap = build.http2 ? {} : { tailCap: HTTP1_SHARED_TAIL_CAP }
  if (build.atDoor === true) {
    return [
      {
        key: HOME,
        kind: "runner",
        baseUrl: origin,
        seenPath: true,
        ...cap,
      },
      ...(build.others ?? []).map(({ key, origin: baseUrl, runner }) => ({
        key,
        kind: "runner" as const,
        baseUrl,
        runner,
        seenPath: true,
        // The page cannot know how a machine of another origin answers.
        tailCap: HTTP1_SHARED_TAIL_CAP,
      })),
    ]
  }
  const hub = browserSources(origin, cap)
  if (!build.dev) return hub
  return [...hub, { key: "runner", kind: "runner", baseUrl: FAKE_BASE }]
}

/**
 * The `Fetch` of the app (./tab-streams), and in a dev build the fake source
 * under its base URL. At a door, the URL of another machine goes through the
 * `fetch` of that machine. An origin of no machine gets nothing.
 */
export const windowFetch: Fetch = async (input, init) => {
  if (import.meta.env.DEV && input.startsWith(`${FAKE_BASE}/`)) {
    const source = await fakeSource()
    return source.fetch(new Request(input, init))
  }
  if (
    atDoor &&
    new URL(input, window.location.origin).origin !== window.location.origin
  ) {
    const machine = otherMachines.of(input)
    if (machine === null) throw new TypeError("This machine is not added.")
    return machine.fetch(input, init)
  }
  const response = await tabFetch(input, init)
  return atDoor ? fromDoor(response) : response
}

/** The local marks live in `localStorage`. A refusal loses this session's. */
export const windowStorage: StoragePort = {
  get(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // A private window or a full store: the marks stay in memory.
    }
  },
}

let list: ThreadList | null = null
/** The shell holds a pairing with a hub, by the newest answer of `getHub`. */
let hubPaired = false
/** The count of `syncHubSource` calls. */
let hubAsks = 0
/** The `syncHubSource` calls that wait on `getHub`. */
let hubOut = 0
/** The newest answer that came back, and the count of its call. */
let hubLatest: { ask: number; hub: HubState | undefined } | null = null
/** The count of the call whose answer set the sources last. */
let hubApplied = 0

/**
 * The page came over HTTP/2 or later, from its navigation entry. An empty
 * protocol (a browser that does not say) counts as HTTP/1.1.
 */
function pageOverHttp2(): boolean {
  try {
    const [entry] = performance.getEntriesByType("navigation")
    const protocol =
      entry instanceof PerformanceNavigationTiming ? entry.nextHopProtocol : ""
    return protocol === "h2" || protocol === "h3"
  } catch {
    return false
  }
}

let http2: boolean | null = null

/** The sources of the window now. */
function sourcesNow(): SourceConfig[] {
  http2 ??= pageOverHttp2()
  return threadSources(window.location.origin, {
    dev: import.meta.env.DEV,
    inShell: shell !== undefined,
    hub: hubPaired,
    http2,
    atDoor,
    others: otherMachines.open(),
  })
}

/**
 * The thread list of the window. It starts at the first call and follows
 * for good: a hidden window keeps its alerts and its Dock badge.
 */
export function appThreadList(): ThreadList {
  if (list !== null) return list
  const threads = createThreadList({
    sources: sourcesNow(),
    storage: windowStorage,
    fetch: windowFetch,
    seed: ({ key }) => savedListAt(key),
  })
  list = threads
  if (savedThreads !== null) {
    const client = makeProtocolClient(toDoor, { keepalive: true })
    keepSavedThreads({
      saved: savedThreads,
      threads,
      source: HOME,
      stream: (thread) => client.thread(thread),
    })
  }
  if (atDoor || shell !== undefined) followOtherMachines(threads)
  // The window waits for no added machine: each one joins when the app names it.
  void shellMachines()
  void threads.start(new AbortController().signal)
  // The window does not wait for the hub: `getHub` asks the runner too, and
  // a runner that starts can answer late.
  void syncHubSource()
  return threads
}

/** Keeps the sources and the saved copies in step with the added machines. */
function followOtherMachines(threads: ThreadList): void {
  /** What keeps the copy of each machine, and how it stops. */
  const kept = new Map<OtherMachine, () => void>()
  /** The machines whose connection of the app is up. */
  let up: ReadonlySet<string> = new Set()
  const follow = () => {
    const open = otherMachines.open()
    for (const [machine, stop] of kept) {
      if (open.includes(machine)) continue
      stop()
      kept.delete(machine)
    }
    const added = open.filter((machine) => !kept.has(machine))
    const before = up
    up = new Set(
      otherMachines.all().flatMap((m) => (m.link === "up" ? [m.key] : [])),
    )
    // A refusal is final for a source, and a new connection can end its cause,
    // as after a Reinstall.
    const back = threads
      .snapshot()
      .sources.filter(
        ({ config: { key }, connection }) =>
          connection === "refused" && up.has(key) && !before.has(key),
      )
      .map(({ config }) => config.key)
    const again = new Set([...added.map(({ key }) => key), ...back])
    const sources = sourcesNow()
    if (
      sources.length !== threads.snapshot().sources.length ||
      again.size > 0
    ) {
      // A new pairing of the same runner starts its source again.
      threads.setSources(sources.filter(({ key }) => !again.has(key)))
      threads.setSources(sources)
    }
    for (const machine of added) {
      if (machine.saved === null) {
        kept.set(machine, () => undefined)
        continue
      }
      const client = makeProtocolClient(sendTo(machine.origin, machine.fetch), {
        keepalive: true,
      })
      kept.set(
        machine,
        keepSavedThreads({
          saved: machine.saved,
          threads,
          source: machine.key,
          stream: (thread) => client.thread(thread),
        }),
      )
    }
  }
  follow()
  otherMachines.subscribe(follow)
}

/**
 * Adds the hub source to the list of the shell when this Mac holds a
 * pairing, and removes it when it holds none. It adds it for a device that
 * the hub refused too, so the list says "Pair again". A hub source that was
 * refused starts again on a new pairing. Call it after `pairHub` and after
 * `leaveHub`. The browser has nothing to do: it always reads its hub.
 */
export async function syncHubSource(): Promise<void> {
  if (shell === undefined || list === null) return
  const threads = list
  // `getHub` can answer late. Each answer waits until no call is out, then
  // the newest answer that came back sets the sources. So an older
  // "unpaired" answer cannot remove the hub after a pairing, and the hub row
  // does not go and come back. A call that fails does not count, so it does
  // not drop the answer of an older call.
  const ask = ++hubAsks
  hubOut += 1
  try {
    // An old or a stub shell can answer with nothing.
    const answer = await shell.getHub()
    if (hubLatest === null || ask > hubLatest.ask) {
      hubLatest = { ask, hub: answer }
    }
  } catch {
    // A failed call does not count.
  } finally {
    hubOut -= 1
  }
  const latest = hubLatest
  if (hubOut > 0 || latest === null || latest.ask <= hubApplied) return
  const hub = latest.hub
  hubPaired = hub?.state === "paired"
  const sources = sourcesNow()
  const held = threads
    .snapshot()
    .sources.find((source) => source.config.kind === "hub")
  if (
    hub?.state === "paired" &&
    hub.device === "paired" &&
    held?.connection === "refused"
  ) {
    threads.setSources(sources.filter((source) => source.kind !== "hub"))
  }
  threads.setSources(sources)
  // Only an answer that set the sources counts as applied. If a step above
  // throws, the next call applies the answer again.
  hubApplied = latest.ask
}
