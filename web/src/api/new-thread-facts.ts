// What the new thread page knows of the runner that a thread starts on. In the
// shell, at the door of a runner and in a dev build, the runner of the page
// answers for itself. A machine that is off gets the folders and the models of
// the threads that it ran, as on the form of an automation.
import { atHome } from "@shared/thread/new-thread-places"
import {
  queryOptions,
  useQuery,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query"
import * as React from "react"

import { atDoor } from "../lib/shell"
import { whileChecking } from "./acp-agents"
import { guessedProviders, type RunnerOption } from "./automation-options"
import { planLimitsAt } from "./limits"
import { HOME, otherMachines, useOtherMachines } from "./other-machines"
import { ownMachine } from "./own-machine"
import {
  machineClient,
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

import type {
  SettingsPort,
  ThreadListSnapshot,
} from "@jrnxf/tiller/chat/client"
import type {
  ProviderInfo,
  Repository,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "./protocol-client"

export type RunnerFacts = {
  /** Null: no runner answered yet. */
  runner: {
    id: string
    name: string
    /** The first message waits on this device until the machine is back. */
    away: boolean
  } | null
  /** The machines that the page follows. */
  runners: readonly RunnerOption[]
  pickRunner: (id: string) => void
  /** The threads of a runner. */
  summariesOf: (runner: string | null) => readonly ThreadSummary[]
  /** Undefined until the runner names them. */
  providers: readonly ProviderInfo[] | undefined
  providersFailed: boolean
  /** The folders and their trust marks. Null: the runner does not say. */
  rows: readonly Repository[] | null | undefined
  /**
   * Another machine named each folder that it has: its threads and its list
   * are here, and it answers. A folder in neither is gone from it.
   */
  namesFolders: boolean
  /** A read that the page needs has no answer yet. */
  missing: boolean
  /** Why nothing can start now, or null. */
  problem: string | null
  /** Reads the trust marks again. */
  readAgain: (queries: QueryClient) => void
}

/** The error line while the runner does not answer. */
const RUNNER_DOWN = "The runner did not answer. Send works when it answers."

/** No thread yet: the list of a runner that did not answer. */
const NO_SUMMARIES: never[] = []

const NO_RUNNERS: readonly RunnerOption[] = []

/** The page follows what a machine trusts, and its models. */
const FACTS_POLL_MS = 15_000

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

/** The longest that the page waits for a machine under its skeleton. */
const MAC_WAIT_MS = 1000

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
 * Waits for `reads` of the home, but at the door no longer than
 * `MAC_WAIT_MS`: a machine can take a connection and never answer. `kept`:
 * this device holds the list of the machine, so the page can show without it.
 * False: no answer came.
 */
export async function homeAnswers(
  reads: Promise<unknown>,
  kept: boolean,
): Promise<boolean> {
  askedAt.set(HOME, Date.now())
  const answered = reads.then(
    () => true,
    () => false,
  )
  if (!atDoor || !kept) return answered
  return Promise.race([
    answered,
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), MAC_WAIT_MS),
    ),
  ])
}

/**
 * The facts of the runner of the page. `down`: the loader got no answer.
 * `away`: the machine at the door does not answer now.
 */
export function useRunnerFacts({
  client,
  settings,
  down,
  away,
}: {
  client: ProtocolClient
  settings: SettingsPort
  down: boolean
  away: boolean
}): RunnerFacts {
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
  // At the door, the machine can be off, or take a connection and never
  // answer. The first message then waits on this device, and the page takes
  // what the kept thread list says.
  const list = useThreadList()
  const connection = useThreadListValue(
    ({ sources }) => sources[0]?.connection ?? null,
  )
  const late = useQuiet(HOME, atDoor && !away && missing)
  const kept = away || late ? (list.snapshot().sources[0]?.info ?? null) : null
  // A list that is open says that the machine is there, only slow. A guess of
  // its models would then start a thread before it names the real ones.
  const open = atDoor && connection === "open"
  const gone = kept !== null && !(late && open)
  // The loader waits a short time at the door, so there `down` can also mean
  // slow.
  const failed =
    (down && !open) ||
    providersFailed ||
    failedSoFar(info) ||
    failedSoFar(threads)
  const fromList = kept !== null && (gone || threads.data === undefined)
  const [picks] = React.useState(settings.read)
  const summaries = React.useMemo(
    () =>
      fromList
        ? atHome(
            list
              .snapshot()
              .all.flatMap(({ source, summary }) =>
                source === HOME ? [summary] : [],
              ),
          )
        : atHome(threads.data ?? NO_SUMMARIES),
    [fromList, list, threads.data],
  )
  const self = info.data ?? kept
  const { inline: name } = ownMachine(self?.name)
  if (gone && self !== null) {
    return {
      runner: { id: self.id, name, away: true },
      runners: [
        {
          id: self.id,
          name,
          own: true,
          state: "offline",
          takes: true,
        },
      ],
      pickRunner: () => {},
      summariesOf: () => summaries,
      providers: providers.data ?? guessedProviders(summaries, picks),
      providersFailed: false,
      rows: repositories.data ?? null,
      namesFolders: false,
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
    namesFolders: false,
    missing,
    problem: failed && missing ? RUNNER_DOWN : null,
    readAgain: (queries) => {
      void queries.invalidateQueries(protocolRepositoriesQuery)
    },
  }
}

/**
 * What a machine says of a new thread. The home answers only at its door: the
 * Mac app reads the parts of its runner from other paths.
 */
export const machineFactsQuery = (key: string) =>
  queryOptions({
    queryKey: ["machine", key, "new-thread"],
    queryFn: async ({ signal }) => {
      askedAt.set(key, Date.now())
      return (await (await machineClient(key))?.newThreadFacts(signal)) ?? null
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

/**
 * The facts of the machines of a page from a door or of the shell: the home,
 * and each other machine that the owner added. `opensOn`: the runner that the
 * page opens on.
 */
export function useDoorFacts({
  client,
  settings,
  down,
  isAway,
  opensOn,
}: {
  /** The client of the home. */
  client: ProtocolClient
  settings: SettingsPort
  down: boolean
  isAway: (key: string) => boolean
  opensOn: string | undefined
}): DoorFacts {
  const home = useRunnerFacts({
    client,
    settings,
    down,
    away: isAway(HOME),
  })
  const [picks] = React.useState(settings.read)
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
      whileChecking(query.state.data?.providers) || FACTS_POLL_MS,
  })
  const listed = sources.find(({ config }) => config.key === other?.key)
  const loaded = listed?.loaded === true
  const waiting = other !== undefined && !away && (said.isPending || !loaded)
  const late = useQuiet(picked, waiting)
  // A machine can take a connection and never answer. The page then goes on
  // with the kept list, and the message waits on this device.
  const failed = failedSoFar(said)
  const quiet = away || late || failed
  // An open list says that the machine is there: only it names its models.
  const silent =
    away || (quiet && said.data === undefined && listed?.connection !== "open")
  const refused = failed && !silent && said.data === undefined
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
        (silent && known ? guessedProviders(summaries, picks) : undefined),
      providersFailed: (quiet && !known) || refused,
      rows: said.data?.repositories ?? (quiet ? null : undefined),
      namesFolders: loaded && !quiet && Boolean(said.data),
      missing: !known || (waiting && !quiet),
      problem:
        quiet && !known
          ? `${other.name} does not answer, and this device keeps no list of it yet. Pick another machine, or wait for it.`
          : refused
            ? RUNNER_DOWN
            : null,
      readAgain: (queries) => {
        void queries.invalidateQueries(machineFactsQuery(other.key))
      },
    },
  }
}
