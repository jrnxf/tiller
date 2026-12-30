// The reads and the acts of the detail view of one automation (automations
// spec 5.14 and 5.15). `routes/automation.tsx` draws what this gives.
import { titleOf } from "@jrnxf/tiller/chat/client"
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import { useAutomationActs } from "@/api/automation-acts"
import {
  automationMachines,
  useAutomationMachines,
} from "@/api/automation-machines"
import { newOwnRun, ownRuns } from "@/api/automation-view"
import {
  automationQuery,
  automationRunsQuery,
  automationSettingsQuery,
  inStepAt,
  type AutomationAct,
} from "@/api/automations"
import { ApiRequestError } from "@/api/client"
import { keys } from "@/api/keys"
import { HOME } from "@/api/other-machines"
import { refresh } from "@/api/refresh"
import { useThreadListValue } from "@/app/thread-list"

import type {
  Automation,
  AutomationRun,
  AutomationSettings,
} from "@jrnxf/tiller/chat/protocol"

/** How often the history is read while a run that the owner started comes. */
const STARTING_POLL_MS = 1000
/** After this, the button works again, and a line says what goes on. */
const STARTING_MAX_MS = 30_000

export type DetailHistoryState = {
  /** Null while the first page is on its way. */
  runs: readonly AutomationRun[] | null
  more: boolean
  loadingMore: boolean
  error: string | null
  loadMore: () => void
}

export type AutomationDetail = {
  automation: Automation
  /** Its machine did not answer the last read. */
  away: boolean
  /** The key of its machine, for the changes that wait there. */
  machine: string
  /** A change waits on this device while the machine is away. */
  keeps: boolean
  /** When the view was last in step with the machine. */
  inStepAt: number
  runner: string
  threadTitle: string | null
  settings: AutomationSettings | null | undefined
  history: DetailHistoryState
  /** The act that runs now. */
  busy: AutomationAct | null
  /** The owner pressed "Run now", and the history has no row of it yet. */
  starting: boolean
  /** The row that ended that wait. It takes the place of the waiting one. */
  arrived: string | null
  /** The press gave no row in time. A row that comes later ends this. */
  late: boolean
  /** Why the last act did not work. */
  problem: string | null
  act: (what: AutomationAct) => Promise<boolean>
}

export type AutomationDetailState =
  | { state: "loading" }
  | { state: "missing" }
  | { state: "error" }
  | { state: "ready"; detail: AutomationDetail }

/** The automation in a list that the page holds, to show it at once. */
function heldAutomation(client: QueryClient, id: string) {
  for (const [, list] of client.getQueriesData<Automation[]>({
    queryKey: keys.automationLists,
  })) {
    const found = list?.find((one) => one.id === id)
    if (found !== undefined) return found
  }
  return undefined
}

export function useAutomationDetail(id: string): AutomationDetailState {
  const client = useQueryClient()
  // What a list of the page holds shows until the first answer, also when the
  // machine does not give one.
  const [held] = React.useState(() => heldAutomation(client, id))
  const query = useQuery(automationQuery(id))
  const { dataUpdatedAt, errorUpdatedAt } = query
  const automation = query.data === undefined ? held : query.data
  // A next try clears the error of a read with no data, so the answer stays
  // here. Without it, the skeleton would come back at each try.
  const [lastError, setLastError] = React.useState<Error | null>(null)
  if (query.error !== null && query.error !== lastError) {
    setLastError(query.error)
  }
  const failed = errorUpdatedAt > dataUpdatedAt
  const { key, name, keeps, lost } = useHome(automation)
  const { data: settings, isError: noSettings } = useQuery({
    ...automationSettingsQuery(key ?? ""),
    // A reminder has no limits.
    enabled: key !== null && automation?.kind !== "reminder",
  })
  const thread = automation?.thread ?? null
  const threadTitle = useThreadListValue(({ all }) => {
    const row = all.find(({ summary }) => summary.id === thread)
    return row === undefined ? null : titleOf(row.summary)
  })
  const acts = useDetailActs(id)

  if (
    failed &&
    lastError instanceof ApiRequestError &&
    lastError.status === 404
  ) {
    return { state: "missing" }
  }
  if (automation === undefined) {
    return { state: failed ? "error" : "loading" }
  }
  return {
    state: "ready",
    detail: {
      automation,
      away: failed || (keeps && lost),
      keeps,
      inStepAt: key === null ? dataUpdatedAt : inStepAt(key, dataUpdatedAt),
      runner: name,
      machine: key ?? HOME,
      threadTitle,
      settings: settings ?? (noSettings ? null : undefined),
      ...acts,
    },
  }
}

/** The machine that keeps an automation: its key, and its name. */
function useHome(automation: Automation | undefined): {
  key: string | null
  name: string
  keeps: boolean
  lost: boolean
} {
  const machines = useAutomationMachines()
  const key =
    automation === undefined ? null : automationMachines.homeOf(automation.id)
  const home = machines.find((one) => one.key === key)
  return {
    key,
    name: home?.name ?? "another machine",
    keeps: home?.keeps === true,
    lost: home?.lost === true,
  }
}

type Start = {
  /** The runs of the owner before the press. */
  before: ReadonlySet<string>
  /** Its row did not come in time. The page goes on without it. */
  late: boolean
}

/** The history and the acts. A press of "Run now" ties the two. */
function useDetailActs(
  id: string,
): Pick<
  AutomationDetail,
  "history" | "busy" | "starting" | "late" | "arrived" | "problem" | "act"
> {
  const client = useQueryClient()
  const { act: write } = useAutomationActs()
  const [busy, setBusy] = React.useState<AutomationAct | null>(null)
  const [start, setStart] = React.useState<Start | null>(null)
  const [arrived, setArrived] = React.useState<string | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)

  const options = automationRunsQuery(id)
  const query = useInfiniteQuery({
    ...options,
    refetchInterval:
      start === null || start.late ? options.refetchInterval : STARTING_POLL_MS,
  })
  const { data, isFetchNextPageError, isFetchingNextPage } = query
  const runs = React.useMemo(
    () => data?.pages.flatMap((page) => page.runs) ?? null,
    [data],
  )
  const newest = data?.pages[0]?.runs ?? []

  // The row that the press made is there. Older pages say nothing about it.
  const row = start === null ? null : newOwnRun(newest, start.before)
  if (row !== null) {
    setStart(null)
    setArrived(row.id)
  }
  const starting = start !== null && !start.late
  React.useEffect(() => {
    if (!starting) return
    const timer = setTimeout(
      () => setStart((held) => held && { ...held, late: true }),
      STARTING_MAX_MS,
    )
    return () => {
      clearTimeout(timer)
      // The state of the automation changed with the new row.
      void refresh(client, keys.automation(id))
    }
  }, [client, id, starting])

  const act = async (what: AutomationAct): Promise<boolean> => {
    if (busy !== null || (what === "run" && starting)) return false
    setBusy(what)
    setProblem(null)
    if (what === "run") {
      setArrived(null)
      setStart({ before: ownRuns(newest), late: false })
    }
    try {
      // False: it waits, and the view says so.
      return await write(id, what)
    } catch (error) {
      if (what === "run") setStart(null)
      setProblem(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      setBusy(null)
    }
  }

  return {
    history: {
      runs,
      more: query.hasNextPage,
      loadingMore: isFetchingNextPage,
      error:
        runs === null
          ? query.errorUpdateCount > 0
            ? "The machine did not give the history. This page tries again."
            : null
          : isFetchNextPageError
            ? "The older ones did not load. Try again."
            : null,
      loadMore: () => void query.fetchNextPage(),
    },
    busy,
    starting,
    late: start?.late === true,
    arrived,
    problem,
    act,
  }
}
