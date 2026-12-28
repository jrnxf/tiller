// What the new thread page knows of the runner that a thread starts on. In the
// shell, at the door of a runner and in a dev build, the runner of the page
// answers for itself. In another browser, the hub names its Macs and asks the
// picked one (thread protocol 5.28). A Mac that is off, or that is too old to
// answer, gets the folders and the models of the threads that it ran, as on the
// form of an automation.
import {
  queryOptions,
  useQuery,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query"
import * as React from "react"

import { atDoor } from "../lib/shell"
import { whileChecking } from "./acp-agents"
import { lastFirst, pickRunner } from "./automation-defaults"
import {
  atHome,
  providerOptions,
  runnerOptions,
  type RunnerOption,
} from "./automation-options"
import { hubRunnersQuery, RUNNERS_POLL_MS } from "./hub-runners"
import { planLimitsAt } from "./limits"
import { HOME, otherMachines, useOtherMachines } from "./other-machines"
import { ownMachine } from "./own-machine"
import {
  hubClient,
  hubThreadsQuery,
  otherClient,
  protocolInfoQuery,
  protocolProvidersQuery,
  protocolRepositoriesQuery,
  protocolThreadsQuery,
} from "./protocol-source"
import {
  useThreadList,
  useThreadListSnapshot,
  useThreadListValue,
} from "@/app/thread-list"

import type { ThreadListSnapshot } from "@jrnxf/tiller/chat/client"
import type {
  HubRunner,
  ProviderInfo,
  Repository,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "./protocol-client"

export type RunnerFacts = {
  /** Null: no runner answered yet, or no Mac is paired with the hub. */
  runner: {
    id: string
    name: string
    /** The hub holds the first message until the Mac is back. */
    away: boolean
  } | null
  /** The Macs of the hub, or the machines that the page follows. */
  runners: readonly RunnerOption[]
  pickRunner: (id: string) => void
  /** The threads of a runner. */
  summariesOf: (runner: string | null) => readonly ThreadSummary[]
  /** Undefined until the runner names them. */
  providers: readonly ProviderInfo[] | undefined
  providersFailed: boolean
  /** The folders and their trust marks. Null: the runner does not say. */
  rows: readonly Repository[] | null | undefined
  /** A read that the page needs has no answer yet. */
  missing: boolean
  /** Why nothing can start now, or null. */
  problem: string | null
  /** Reads the trust marks again. */
  readAgain: (queries: QueryClient) => void
}

/** The error line while the runner does not answer. */
const RUNNER_DOWN = "The runner did not answer. Send works when it answers."

const HUB_DOWN = "The hub did not answer. Send works when it answers."

const NO_MAC = "No Mac is paired with this hub. Pair one in Machines."

/** No thread yet: the list of a runner that did not answer. */
const NO_SUMMARIES: never[] = []

const NO_RUNNERS: readonly RunnerOption[] = []

/** While a read fails, it asks again each 5s. */
function retryDown(query: { state: { status: string } }): number | false {
  return query.state.status === "error" ? 5000 : false
}

/**
 * The read failed. A read again resets a query with no data to pending, so a
 * query with no data keys on a past error: the error line stays through each
 * read again, and the box keeps its height. An error before `since` (in ms
 * since the epoch) does not count.
 */
function failedSoFar(
  query: {
    isError: boolean
    data: unknown
    errorUpdateCount: number
    errorUpdatedAt: number
  },
  since = 0,
): boolean {
  if (query.errorUpdateCount === 0 || query.errorUpdatedAt < since) return false
  return query.isError || query.data === undefined
}

/**
 * The facts of the runner of the page. `down`: the loader got no answer.
 * `away`: the machine at the door does not answer now.
 */
export function useRunnerFacts(
  client: ProtocolClient,
  down: boolean,
  away: boolean,
): RunnerFacts {
  // The loader filled both, unless the runner was down. Then the page shows
  // with no folder and the reason, and fills when a refetch answers.
  const info = useQuery({ ...protocolInfoQuery, refetchInterval: retryDown })
  const threads = useQuery({
    ...protocolThreadsQuery,
    refetchInterval: retryDown,
  })
  const providers = useQuery({
    ...protocolProvidersQuery,
    queryFn: () => client.providers(),
    refetchOnMount: "always",
    refetchInterval: (query) =>
      whileChecking(query.state.data) || retryDown(query),
  })
  // The trust marks of the runner. A source with no list gives null, and
  // the page counts the folders of its threads as trusted (issue 12).
  const repositories = useQuery({
    ...protocolRepositoriesQuery,
    queryFn: () => client.repositories(),
    // The loader of a phone read it just now.
    refetchOnMount: ({ state }) =>
      Date.now() - state.dataUpdatedAt < JUST_READ_MS ? false : "always",
  })
  // The Usage page shares the providers query, so its cache can hold an old
  // error. Only an error from this visit counts.
  const [visitStart] = React.useState(() => Date.now())
  const providersFailed = failedSoFar(providers, visitStart)
  const missing =
    info.data === undefined ||
    info.data === null ||
    threads.data === undefined ||
    providers.data === undefined
  const failed =
    down || providersFailed || failedSoFar(info) || failedSoFar(threads)
  // At the door, the machine can be off. The first message then waits on
  // this device, and the page takes what the kept thread list says.
  const list = useThreadList()
  const retrying = useThreadListValue(
    ({ sources }) => sources[0]?.connection === "retrying",
  )
  const kept = away ? (list.snapshot().sources[0]?.info ?? null) : null
  const gone = kept !== null && (down || failed || retrying)
  const summaries = React.useMemo(
    () =>
      gone
        ? atHome(
            list
              .snapshot()
              .all.flatMap(({ source, summary }) =>
                source === HOME ? [summary] : [],
              ),
          )
        : (threads.data ?? NO_SUMMARIES),
    [gone, list, threads.data],
  )
  const self = info.data ?? kept
  const { inline: name } = ownMachine(self?.name)
  if (gone && self !== null) {
    return {
      runner: { id: self.id, name, away: true },
      runners: [
        { id: self.id, name, own: true, state: "offline", takes: true },
      ],
      pickRunner: () => {},
      summariesOf: () => summaries,
      providers: providers.data ?? providerOptions(summaries, null),
      providersFailed: false,
      rows: repositories.data ?? null,
      missing: false,
      problem: null,
      readAgain: () => undefined,
    }
  }
  return {
    runner: self === null ? null : { id: self.id, name, away: false },
    // At the door, the place chip names the machine. It has one choice.
    runners:
      atDoor && self !== null
        ? [{ id: self.id, name, own: true, state: "online", takes: true }]
        : NO_RUNNERS,
    pickRunner: () => {},
    summariesOf: () => summaries,
    providers: providers.data,
    providersFailed,
    rows: repositories.data,
    missing,
    problem: failed && missing ? RUNNER_DOWN : null,
    readAgain: (queries) => {
      void queries.invalidateQueries(protocolRepositoriesQuery)
    },
  }
}

/** What another machine of this device says of a new thread. */
export const machineFactsQuery = (key: string) =>
  queryOptions({
    queryKey: ["machine", key, "new-thread"],
    queryFn: async ({ signal }) => {
      askedAt.set(key, Date.now())
      return (await otherClient(key)?.newThreadFacts(null, signal)) ?? null
    },
    staleTime: 5000,
    retry: false,
  })

/** A read of the loader counts for the page that it opens. */
const JUST_READ_MS = 2000
/** The phone page shows after this time, with the parts that it has. */
const PHONE_WAIT_MS = 1000

/**
 * Reads what gives the phone page its shape: the folders, the providers and
 * the plan limit under the box. The chips and the box move when one of them
 * comes later. Only the first visit waits, and only a short time.
 */
export async function readPhoneShape(
  queries: QueryClient,
  isAway: (key: string) => boolean,
): Promise<void> {
  const read = (query: { queryKey: QueryKey }) =>
    queries.getQueryData(query.queryKey) === undefined
      ? queries.prefetchQuery(query)
      : null
  const reads = [
    ...(isAway(HOME)
      ? []
      : [
          read(protocolRepositoriesQuery),
          read(protocolProvidersQuery),
          read(planLimitsAt(HOME)),
        ]),
    ...otherMachines
      .open()
      .flatMap(({ key }) =>
        isAway(key)
          ? []
          : [read(machineFactsQuery(key)), read(planLimitsAt(key))],
      ),
  ]
  await Promise.race([
    Promise.all(reads),
    new Promise((resolve) => setTimeout(resolve, PHONE_WAIT_MS)),
  ])
}

/** The machine of a new thread, and what the page knows of it. */
export type DoorFacts = {
  /** The key of its source. */
  machine: string
  client: ProtocolClient
  facts: RunnerFacts
}

/**
 * The machine of the newest thread, also while it is off: the message then
 * waits. A thread on another machine than the owner expects is worse. The
 * shell sits on its home, so it opens on that one.
 */
function openingMachine({ all }: Pick<ThreadListSnapshot, "all">): string {
  if (!atDoor) return HOME
  const [newest] = all.toSorted(
    (a, b) => (b.summary.lastAt ?? 0) - (a.summary.lastAt ?? 0),
  )
  return newest !== undefined && otherMachines.at(newest.source) !== null
    ? newest.source
    : HOME
}

/** When the read of each machine that runs now began. */
const askedAt = new Map<string, number>()

/** True while `waiting`, from `MAC_WAIT_MS` after the machine got the question. */
function useQuiet(key: string, waiting: boolean): boolean {
  const [quiet, setQuiet] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!waiting) return
    // The loader of the page asked first, and waited too.
    const asked = askedAt.get(key) ?? Date.now()
    const timer = setTimeout(
      () => setQuiet(key),
      Math.max(0, asked + MAC_WAIT_MS - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [key, waiting])
  return waiting && quiet === key
}

/**
 * The facts of the machines of a page from a door or of the shell: the home,
 * and each other machine that the owner added. `opensOn`: the runner that the
 * page opens on.
 */
export function useDoorFacts({
  client,
  down,
  isAway,
  opensOn,
}: {
  /** The client of the home. */
  client: ProtocolClient
  down: boolean
  isAway: (key: string) => boolean
  opensOn: string | undefined
}): DoorFacts {
  const home = useRunnerFacts(client, down, isAway(HOME))
  const { all, sources } = useThreadListSnapshot()
  const added = useOtherMachines()
  const others = React.useMemo(
    () => added.filter(({ signedOut, replaced }) => !signedOut && !replaced),
    [added],
  )
  // A newer thread, or a machine that wakes, moves no draft to another one.
  const [picked, setPicked] = React.useState(
    () =>
      others.find(({ runner }) => runner === opensOn)?.key ??
      (opensOn === undefined ? openingMachine({ all }) : HOME),
  )
  // The owner can remove the machine while the page shows.
  const other = others.find(({ key }) => key === picked)
  const otherClientNow = other === undefined ? null : otherClient(other.key)
  const away = other !== undefined && isAway(other.key)
  const said = useQuery({
    ...machineFactsQuery(picked),
    enabled: otherClientNow !== null && !away,
    // The owner trusts a folder at the machine while this page shows.
    refetchInterval: (query) =>
      whileChecking(query.state.data?.providers) || RUNNERS_POLL_MS,
  })
  const listed = sources.find(({ config }) => config.key === other?.key)
  const loaded = listed?.loaded === true
  const waiting = other !== undefined && !away && (said.isPending || !loaded)
  const late = useQuiet(picked, waiting)
  // A machine can take a connection and never answer. The page then goes on
  // with the kept list, and the message waits on this device.
  const quiet = away || late || said.isError
  const silent =
    away || (quiet && said.data === undefined && listed?.connection !== "open")
  const threadsOf = React.useMemo(() => {
    const byRunner = new Map<string, ThreadSummary[]>()
    const runners = new Map(others.map(({ key, runner }) => [key, runner]))
    for (const { source, summary } of all) {
      const runner = runners.get(source)
      if (runner === undefined) continue
      byRunner.set(runner, [...(byRunner.get(runner) ?? []), summary])
    }
    return new Map(
      [...byRunner].map(([runner, threads]) => [runner, atHome(threads)]),
    )
  }, [all, others])
  const summariesOf = (runner: string | null) =>
    threadsOf.get(runner ?? "") ?? home.summariesOf(runner)
  // The shell gives its home no option. With another machine, it is a pick. Its
  // runner can be down, and the pick still shows.
  const here: RunnerOption = {
    id: home.runner?.id ?? HOME,
    name: ownMachine(home.runner?.name).label,
    own: true,
    state: "online",
    takes: true,
  }
  const runners: RunnerOption[] = [
    ...(atDoor || others.length === 0 ? home.runners : [here]),
    ...others.map(({ key, runner, name }): RunnerOption => ({
      id: runner,
      name,
      own: false,
      state: isAway(key) || (silent && key === picked) ? "offline" : "online",
      takes: true,
    })),
  ]
  const pickRunner = (id: string) =>
    setPicked(others.find(({ runner }) => runner === id)?.key ?? HOME)
  if (other === undefined || otherClientNow === null) {
    return {
      machine: HOME,
      client,
      facts: { ...home, runners, pickRunner, summariesOf },
    }
  }
  const summaries = summariesOf(other.runner)
  /** This device knows enough of the machine for a first message. */
  const known = loaded || said.data !== undefined
  return {
    machine: other.key,
    client: otherClientNow,
    facts: {
      runner: { id: other.runner, name: other.name, away: silent && known },
      runners,
      pickRunner,
      summariesOf,
      providers:
        said.data?.providers ??
        (quiet && known ? providerOptions(summaries, null) : undefined),
      providersFailed: quiet && !known,
      rows: said.data?.repositories ?? (quiet ? null : undefined),
      missing: !known || (waiting && !quiet),
      problem:
        quiet && !known
          ? `${other.name} does not answer, and this device keeps no list of it yet. Pick another machine, or wait for it.`
          : null,
      readAgain: (queries) => {
        void queries.invalidateQueries(machineFactsQuery(other.key))
      },
    },
  }
}

/** What a Mac of the hub says of a new thread, or null when it says nothing. */
const macFactsQuery = (runner: string) =>
  queryOptions({
    queryKey: ["hub", "new-thread", runner],
    queryFn: async ({ signal }) => {
      const client = await hubClient()
      return client === null ? null : client.newThreadFacts(runner, signal)
    },
    // The page of the loader mounts with this answer, and asks no second time.
    staleTime: 5000,
    retry: false,
  })

/** The Mac that the page opens on: the one of the newest thread, if it is on. */
const openingRunner = (
  runners: readonly HubRunner[],
  threads: readonly ThreadSummary[],
) => pickRunner(null, runners, lastFirst(threads))

/** The longest that the page waits for the Mac under its skeleton. */
const MAC_WAIT_MS = 1000

/** The reads of a browser, for the loader. True: the hub did not answer. */
export async function loadHubFacts(queries: QueryClient): Promise<boolean> {
  try {
    const [runners, threads] = await Promise.all([
      queries.fetchQuery(hubRunnersQuery),
      queries.fetchQuery(hubThreadsQuery),
    ])
    const runner = openingRunner(runners, threads)
    if (runners.some(({ id, open }) => id === runner && open)) {
      await Promise.race([
        queries.prefetchQuery(macFactsQuery(runner ?? "")),
        new Promise((resolve) => setTimeout(resolve, MAC_WAIT_MS)),
      ])
    }
    return false
  } catch {
    return true
  }
}

/**
 * The facts of the Macs of the hub. `down`: the loader got no answer.
 * `opensOn`: the Mac that the page opens on, or none for the usual one.
 */
export function useHubFacts(down: boolean, opensOn?: string): RunnerFacts {
  const list = useQuery({
    ...hubRunnersQuery,
    refetchInterval: (query) => retryDown(query) || RUNNERS_POLL_MS,
  })
  const threads = useQuery({ ...hubThreadsQuery, refetchInterval: retryDown })
  const live = React.useMemo(
    () => list.data?.filter(({ removed }) => !removed),
    [list.data],
  )
  // The page keeps the Mac that it opened on, or the pick of the owner: a
  // newer thread or a Mac that wakes does not move a draft to another Mac.
  const [picked, setPicked] = React.useState<string | null>(opensOn ?? null)
  if (
    live !== undefined &&
    (threads.data !== undefined || threads.isError) &&
    !live.some(({ id }) => id === picked)
  ) {
    const next = openingRunner(live, threads.data ?? NO_SUMMARIES)
    if (next !== picked) setPicked(next)
  }
  const mac = live?.find(({ id }) => id === picked) ?? null
  const facts = useQuery({
    ...macFactsQuery(picked ?? ""),
    enabled: mac?.open === true,
    // The owner trusts a folder on the Mac while this page shows.
    refetchInterval: (query) =>
      whileChecking(query.state.data?.providers) || RUNNERS_POLL_MS,
  })
  // A worktree goes with its thread, so a new thread starts in the checkout
  // that the worktree came from.
  const all = React.useMemo(
    () => atHome(threads.data ?? NO_SUMMARIES),
    [threads.data],
  )
  const summariesOf = (runner: string | null) =>
    all.filter((thread) => thread.runner === runner)
  const asking = mac?.open === true && facts.isPending
  const said = facts.data ?? null
  const failed = down || failedSoFar(list) || failedSoFar(threads)
  const missing = list.data === undefined || threads.data === undefined
  return {
    runner:
      mac === null ? null : { id: mac.id, name: mac.name, away: !mac.open },
    runners: runnerOptions({
      runners: live ?? [],
      own: null,
      current: null,
      nameOf: (id) => live?.find((one) => one.id === id)?.name ?? id,
    }),
    pickRunner: setPicked,
    summariesOf,
    providers:
      said?.providers ??
      (asking || mac === null
        ? undefined
        : providerOptions(summariesOf(picked), null)),
    providersFailed: mac === null && !missing,
    rows: said?.repositories ?? (asking ? undefined : null),
    missing: missing || asking,
    problem:
      failed && missing
        ? HUB_DOWN
        : live !== undefined && live.length === 0
          ? NO_MAC
          : null,
    readAgain: (queries) => {
      void queries.invalidateQueries({ queryKey: ["hub", "new-thread"] })
    },
  }
}
