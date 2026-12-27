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
import { newOwnRun, ownRuns } from "@/api/automation-view"
import {
  automationQuery,
  automationRunnersQuery,
  automationRunsQuery,
  automationSettingsQuery,
  type AutomationAct,
} from "@/api/automations"
import { ApiRequestError } from "@/api/client"
import { keys } from "@/api/keys"
import { protocolInfoQuery } from "@/api/protocol-source"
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
  /** The hub did not answer the last read, so the acts do not work. */
  away: boolean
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
  | { state: "no_hub" }
  | { state: "missing" }
  | { state: "error" }
  | { state: "ready"; detail: AutomationDetail }

/** The automation in a list that the page holds, to show it at once. */
function heldAutomation(client: QueryClient, id: string) {
  for (const [, list] of client.getQueriesData<Automation[] | null>({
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
  // hub does not give one.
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
  const runnerName = useRunnerName(automation?.runner)
  const { data: settings, isError: noSettings } = useQuery({
    ...automationSettingsQuery,
    // A reminder has no limits, and a shell with no hub has none to read.
    enabled: automation !== null && automation?.kind !== "reminder",
  })
  const thread = automation?.thread ?? null
  const threadTitle = useThreadListValue(({ all }) => {
    const row = all.find(({ summary }) => summary.id === thread)
    return row === undefined ? null : titleOf(row.summary)
  })
  const acts = useDetailActs(id, automation !== null)

  if (automation === null) return { state: "no_hub" }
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
  if (runnerName === null) return { state: "loading" }
  return {
    state: "ready",
    detail: {
      automation,
      away: failed,
      runner: runnerName,
      threadTitle,
      settings: settings ?? (noSettings ? null : undefined),
      ...acts,
    },
  }
}

/**
 * "This Mac", the name of another one, or "another Mac", inside a sentence.
 * Null until it is known.
 */
function useRunnerName(runner: string | null | undefined): string | null {
  const own = useQuery(protocolInfoQuery)
  const named = runner !== undefined && runner !== null
  const others = useQuery({
    ...automationRunnersQuery,
    enabled: named && !own.isPending && own.data?.id !== runner,
  })
  if (!named) return "another Mac"
  if (own.isPending) return null
  if (own.data?.id === runner) return "This Mac"
  if (others.data === undefined && !others.isError) return null
  return others.data?.find((one) => one.id === runner)?.name ?? "another Mac"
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
  hub: boolean,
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
    enabled: hub,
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
      await write(id, what)
      return true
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
            ? "The hub did not give the history. This page tries again."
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
