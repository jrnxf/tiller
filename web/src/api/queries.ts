import { SessionGoneError } from "@jrnxf/tiller/chat/protocol"
import {
  QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseInfiniteQuery,
  useSuspenseQueries,
  useSuspenseQuery,
} from "@tanstack/react-query"
import * as React from "react"

import { ApiRequestError, api, toError } from "./client"
import { keys } from "./keys"
import { profilePath } from "./profile-view"
import { refresh } from "./refresh"
import { runChanged } from "./run-changed"
import { readEndedRun } from "./session-source"
import { rowEnded } from "./transcript"

import type {
  AgentListResponse,
  AgentOutcomesResponse,
  AgentResponse,
  AgentSourceFileResponse,
  AgentSourceResponse,
  AnswerApprovalRequest,
  AnswerApprovalResponse,
  AnswerTicketCardRequest,
  AnswerTicketCardResponse,
  AnswerTicketListRequest,
  AnswerTicketListResponse,
  ApiThreadNeed,
  ApprovalChangesResponse,
  ApproveProfileRequest,
  BudgetOverrideResponse,
  CancelRunResponse,
  CredentialCheckResponse,
  FindingResponse,
  FindingsResponse,
  FollowUpRequest,
  FollowUpResponse,
  HandoffsResponse,
  MachineResponse,
  ModelPickResponse,
  PauseTicketRequest,
  PauseTicketResponse,
  ReminderResponse,
  RemindersResponse,
  RemoveProfileRequest,
  RemoveSteerResponse,
  RepositoriesResponse,
  RepositoryImagesResponse,
  RepositoryMarksResponse,
  RepositoryProfileResponse,
  RepositoryWorkflowsResponse,
  RetryRunRequest,
  RetryRunResponse,
  RunDetailResponse,
  RunListResponse,
  RunResponse,
  ScheduleControlResponse,
  ScheduleResponse,
  ScheduleRunResponse,
  SendNowResponse,
  SetRepositoryNetworkRequest,
  SetRepositoryNetworkResponse,
  SkillsResponse,
  StartRunRequest,
  SteerRunRequest,
  SteerRunResponse,
  StoreDeleteRequest,
  StoreDeleteResponse,
  StoreResponse,
  StoreSetRequest,
  StoreSetResponse,
  ThreadFeedResponse,
  ThreadSectionResponse,
  ThreadSeenResponse,
  ThreadSettleResponse,
  ThreadSidebarResponse,
  ThreadSnoozeRequest,
  ThreadSnoozeResponse,
  ThreadTitleRequest,
  ThreadTitleResponse,
  TicketCardsResponse,
  TicketClaimRequest,
  TicketClaimResponse,
  TicketListsResponse,
  UnskipRequest,
  UpdateFindingRequest,
  UsageResponse,
  WorkspaceToolsResponse,
} from "@platform/http/api-types"

import type { FeedQuery } from "./feed-view"
import type { TicketsData } from "./tickets-view"
import type { SentFile } from "./transcript"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      // A 4xx answer will not change on a second try.
      retry: (count, error) =>
        !(
          error instanceof ApiRequestError &&
          error.status >= 400 &&
          error.status < 500
        ) && count < 2,
    },
  },
})

/** How many of its newest runs each agent gives to Home and the command menu. */
export const RECENT_LIMIT = 20

// The query options are shared by the route loaders, which fetch before a
// screen renders, and by the hooks of the screens.
export const agentsQuery = queryOptions({
  queryKey: keys.agents,
  queryFn: ({ signal }) => api.get<AgentListResponse>("/api/agents", signal),
  select: (data) => data.agents,
})

export const usageQuery = queryOptions({
  queryKey: keys.usage,
  queryFn: ({ signal }) => api.get<UsageResponse>("/api/usage", signal),
})

export type OutcomeWindow = "7d" | "30d" | "all"

export const agentOutcomesQuery = (id: string, window: OutcomeWindow) =>
  queryOptions({
    queryKey: [...keys.agentRuns(id), "outcomes", window],
    queryFn: ({ signal }) =>
      api.get<AgentOutcomesResponse>(
        `/api/agents/${encodeURIComponent(id)}/outcomes${window === "7d" ? "" : `?window=${window}`}`,
        signal,
      ),
    select: (data) => data.outcomes,
  })

export const scheduleQuery = queryOptions({
  queryKey: keys.schedule,
  queryFn: ({ signal }) => api.get<ScheduleResponse>("/api/schedule", signal),
})

export const remindersQuery = queryOptions({
  queryKey: keys.reminders,
  queryFn: ({ signal }) => api.get<RemindersResponse>("/api/reminders", signal),
})

export const agentQuery = (id: string) =>
  queryOptions({
    queryKey: keys.agent(id),
    queryFn: ({ signal }) =>
      api.get<AgentResponse>(`/api/agents/${encodeURIComponent(id)}`, signal),
  })

// Where a skill list comes from. The list of an agent is at the head of its
// default branch, for the start of a run. The list of a run is at the base
// commit of its chat, for the composer of the run.
export type SkillSource = { agentId: string } | { runId: string }

// The service keeps the list of an agent for 60s, and the list of a run does
// not change, so the menu does not read it again on each open.
export const skillsQuery = (source: SkillSource) =>
  queryOptions({
    queryKey:
      "runId" in source
        ? keys.runSkills(source.runId)
        : keys.agentSkills(source.agentId),
    queryFn: ({ signal }) =>
      api.get<SkillsResponse>(
        "runId" in source
          ? `/api/runs/${encodeURIComponent(source.runId)}/skills`
          : `/api/agents/${encodeURIComponent(source.agentId)}/skills`,
        signal,
      ),
    staleTime: "runId" in source ? Infinity : 60_000,
  })

// The tools in the image of the workspace of an agent. A Podman read, so it
// loads apart from the agent, and only the Workspace card waits for it. A
// 4xx answer (the agent has no workspace now) will not change on a second
// try, so it is "Not known" at once. Other errors take the usual retries.
export const workspaceToolsQuery = (id: string) =>
  queryOptions({
    queryKey: keys.workspaceTools(id),
    queryFn: async ({ signal }): Promise<WorkspaceToolsResponse> => {
      try {
        return await api.get<WorkspaceToolsResponse>(
          `/api/agents/${encodeURIComponent(id)}/workspace-tools`,
          signal,
        )
      } catch (error) {
        if (
          error instanceof ApiRequestError &&
          error.status >= 400 &&
          error.status < 500
        ) {
          return { tools: null }
        }
        throw error
      }
    },
    select: (data) => data.tools,
  })

export const sourceQuery = (id: string) =>
  queryOptions({
    queryKey: keys.source(id),
    queryFn: ({ signal }) =>
      api.get<AgentSourceResponse>(
        `/api/agents/${encodeURIComponent(id)}/source`,
        signal,
      ),
    // The service reads the folder once at start, so the list stays the same.
    staleTime: Infinity,
  })

export const sourceFileQuery = (id: string, path: string) =>
  queryOptions({
    queryKey: keys.sourceFile(id, path),
    queryFn: ({ signal }) =>
      api.get<AgentSourceFileResponse>(
        `/api/agents/${encodeURIComponent(id)}/source/file?path=${encodeURIComponent(path)}`,
        signal,
      ),
    staleTime: Infinity,
  })

export const storeQuery = (id: string) =>
  queryOptions({
    queryKey: keys.store(id),
    queryFn: ({ signal }) =>
      api.get<StoreResponse>(
        `/api/agents/${encodeURIComponent(id)}/store`,
        signal,
      ),
  })

/** The runs of one page of the feed. */
export const FEED_PAGE = 50

function runsPath(agentId: string, limit: number) {
  const query = new URLSearchParams({ limit: String(limit) })
  return `/api/agents/${encodeURIComponent(agentId)}/runs?${query}`
}

/** The zone of the browser, for the day groups of the feed. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

/**
 * The query string of the thread feed. `scope` is the agent of the agent
 * page, or "" for all agents.
 */
export function threadFeedParams(
  query: FeedQuery,
  scope: string,
  timeZone: string,
): URLSearchParams {
  const params = new URLSearchParams({ limit: String(FEED_PAGE) })
  if (query.view !== "all") params.set("view", query.view)
  params.set("group", query.groupBy)
  if (query.order !== "newest") params.set("order", query.order)
  if (query.groupBy === "day") params.set("tz", timeZone)
  for (const filter of query.filters) {
    // The agent page keeps its own agent, so the token cannot widen it.
    if (filter.field === "agent" && scope !== "") continue
    for (const value of filter.values) params.append(filter.field, value)
    if (filter.not) params.append("not", filter.field)
  }
  if (scope !== "") params.append("agent", scope)
  return params
}

/**
 * The thread feed, in the order of its groups. The service pages by thread,
 * puts the missed slots in place and cuts the threads to the view and the
 * filters. Its group counts cover all pages.
 */
export const threadFeedQuery = (
  query: FeedQuery,
  scope = "",
  timeZone = browserTimeZone(),
) =>
  infiniteQueryOptions({
    queryKey: keys.threads(scope, query, timeZone),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = threadFeedParams(query, scope, timeZone)
      if (pageParam !== null) params.set("before", pageParam)
      return api.get<ThreadFeedResponse>(`/api/threads?${params}`, signal)
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })

/**
 * The sections of the sidebar: every thread that needs the owner, every
 * working and snoozed thread, the first settled threads and the total of
 * each section (needs-you sidebar, spec 4.4). One rule in the service puts
 * each thread in one section.
 */
export const sidebarQuery = queryOptions({
  queryKey: keys.sidebar,
  queryFn: ({ signal }) =>
    api.get<ThreadSidebarResponse>("/api/threads/sidebar", signal),
})

/** The settled threads, newest first, a page at a time. */
export const settledQuery = infiniteQueryOptions({
  queryKey: keys.section("settled"),
  initialPageParam: null as string | null,
  queryFn: ({ pageParam, signal }) => {
    const params = new URLSearchParams({
      section: "settled",
      limit: String(FEED_PAGE),
    })
    if (pageParam !== null) params.set("before", pageParam)
    return api.get<ThreadSectionResponse>(`/api/threads?${params}`, signal)
  },
  getNextPageParam: (last) => last.nextCursor ?? undefined,
})

/**
 * The need of a thread, from the read of the sidebar. Null while it loads,
 * and for a thread that needs nothing.
 */
export function useThreadNeedKind(chain: string): ApiThreadNeed["kind"] | null {
  const { data } = useQuery({
    ...sidebarQuery,
    select: (sidebar) =>
      sidebar.needsYou.find((thread) => thread.chain === chain)?.need?.kind ??
      null,
  })
  return data ?? null
}

export const machineQuery = queryOptions({
  queryKey: keys.machine,
  queryFn: ({ signal }) => api.get<MachineResponse>("/api/machine", signal),
})

export const recentQuery = (agentId: string) =>
  queryOptions({
    queryKey: keys.recent(agentId),
    queryFn: ({ signal }) =>
      api.get<RunListResponse>(runsPath(agentId, RECENT_LIMIT), signal),
  })

/** The open handoff offers of the last 7d (findings spec 5.9). */
export const handoffsQuery = queryOptions({
  queryKey: keys.handoffs,
  queryFn: ({ signal }) => api.get<HandoffsResponse>("/api/handoffs", signal),
})

/**
 * All findings for the Known issues screen (findings spec 5.8). The screen
 * filters them itself. Open and known come first, so a long tail of fixed
 * findings is what the limit cuts.
 */
export const findingsQuery = queryOptions({
  queryKey: keys.findingList,
  queryFn: ({ signal }) =>
    api.get<FindingsResponse>(
      "/api/findings?state=open,known,fixed&limit=500",
      signal,
    ),
})

export const findingQuery = (id: string) =>
  queryOptions({
    queryKey: keys.finding(id),
    queryFn: ({ signal }) =>
      api.get<FindingResponse>(
        `/api/findings/${encodeURIComponent(id)}`,
        signal,
      ),
  })

export const runQuery = (runId: string) =>
  queryOptions({
    queryKey: keys.run(runId),
    queryFn: ({ signal }) =>
      api.get<RunDetailResponse>(
        `/api/runs/${encodeURIComponent(runId)}`,
        signal,
      ),
  })

/** How many times the page reads an ended run before it shows it as missing. */
export const endedRunTries = 4

/**
 * The segment of a run that ended, from its whole replay (readEndedRun). It
 * does not change, so it never goes stale. A 4xx leaves the run out at once.
 * A 5xx, a network error or a cut reads it again after 1 s, 2 s and 4 s,
 * and then the page shows the run as missing until a reload.
 */
export const endedRunQuery = (runId: string) =>
  queryOptions({
    queryKey: keys.endedRun(runId),
    queryFn: ({ signal }) => readEndedRun(runId, signal),
    staleTime: Infinity,
    retry: (count, error) =>
      !(error instanceof SessionGoneError) && count < endedRunTries - 1,
    retryDelay: (attempt) => 1_000 * 2 ** attempt,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // A segment is large, and a new read of an ended run gives the same one.
    structuralSharing: false,
  })

/** The agent list. `enabled` is false where the app reads no host. */
export function useAgents(enabled = true) {
  return useQuery({ ...agentsQuery, enabled })
}

/** The agent list for a screen under a route loader that fetched it. */
export function useSuspenseAgents() {
  return useSuspenseQuery(agentsQuery)
}

/** The agents folder of the service, from the same request as the list. */
export function useSuspenseAgentsFolder() {
  return useSuspenseQuery({ ...agentsQuery, select: (data) => data.folder })
}

/**
 * The usage of the plan for the cost of the Agents header. It loads again
 * each half minute.
 */
export function useUsage() {
  return useQuery({ ...usageQuery, refetchInterval: 30_000 })
}

export function useSuspenseUsage() {
  return useSuspenseQuery(usageQuery)
}

export function useSuspenseAgent(id: string) {
  return useSuspenseQuery(agentQuery(id))
}

/**
 * One agent from the list, or null when the list has no such agent. The
 * run and thread loaders load the list, and every page preloads it. It
 * holds the same entry as the read of the one agent. So a part of a page
 * that needs the agent shows with the page: the model menu of a run waited
 * for its own read, and its skeleton gave way to a wider menu.
 */
export function useSuspenseListedAgent(id: string) {
  return useSuspenseQuery({
    ...agentsQuery,
    select: (data) => data.agents.find((agent) => agent.id === id) ?? null,
  })
}

/** The skills of a repository, for the skill menu. */
export function useSuspenseSkills(source: SkillSource) {
  return useSuspenseQuery(skillsQuery(source))
}

/** A Suspense boundary shows the skeleton of the tool row. */
export function useSuspenseWorkspaceTools(id: string) {
  return useSuspenseQuery(workspaceToolsQuery(id))
}

/** The files of the folder of one agent. A Suspense boundary shows its skeleton. */
export function useSuspenseAgentSource(id: string) {
  return useSuspenseQuery(sourceQuery(id))
}

/** One file of the folder of an agent, with its text. */
export function useSuspenseAgentSourceFile(id: string, path: string) {
  return useSuspenseQuery(sourceFileQuery(id, path))
}

/** The keys of the store of one agent. */
export function useSuspenseAgentStore(id: string) {
  return useSuspenseQuery(storeQuery(id))
}

/**
 * Adds or replaces one key of the store. The service refuses a save when the
 * key changed after the editor opened it, so the list loads again after any
 * answer, and the editor then holds the new value as its base.
 */
export function useSetStoreValue(agentId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: StoreSetRequest) =>
      api.post<StoreSetResponse>(
        `/api/agents/${encodeURIComponent(agentId)}/store`,
        request,
      ),
    onSettled: () => refresh(client, keys.store(agentId)),
  })
}

/** Deletes one key of the store, unless it changed after the editor opened it. */
export function useDeleteStoreValue(agentId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: StoreDeleteRequest) =>
      api.delete<StoreDeleteResponse>(
        `/api/agents/${encodeURIComponent(agentId)}/store`,
        request,
      ),
    onSettled: () => refresh(client, keys.store(agentId)),
  })
}

/** The thread feed of one query, with a cursor for the next page. */
export function useSuspenseThreadFeed(query: FeedQuery, scope = "") {
  return useSuspenseInfiniteQuery(threadFeedQuery(query, scope))
}

/**
 * Marks a thread as seen: a failed thread then leaves "Needs you" until a
 * newer run fails. The feeds load again for the new counts.
 */
export function useMarkThreadSeen() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (chain: string) =>
      api.post<ThreadSeenResponse>(
        `/api/threads/${encodeURIComponent(chain)}/seen`,
      ),
    onSettled: () => refresh(client, keys.allFeeds),
  })
}

/** Some writes of a stack failed. The others saved. */
export class StackWriteError extends Error {
  constructor(readonly failed: string[]) {
    super(`${failed.length} of the writes did not save`)
  }
}

/**
 * One write for each thread of a stack. Each write ends before the answer,
 * and a failure names only the threads whose write failed, so the marks of
 * the others stay.
 */
async function writeEach<T>(
  chains: string[],
  write: (chain: string) => Promise<T>,
): Promise<T[]> {
  const results = await Promise.allSettled(chains.map(write))
  const failed = chains.filter(
    (_, index) => results[index]?.status === "rejected",
  )
  if (failed.length > 0) throw new StackWriteError(failed)
  return results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  )
}

/** The threads whose write failed: all of them, unless the error names some. */
export function failedChains(error: unknown, chains: string[]): string[] {
  return error instanceof StackWriteError ? error.failed : chains
}

/**
 * Dismisses threads that need the owner. The service does the write that
 * fits each one: a failure is seen, an offer is dismissed (decision 1). An
 * answer has no dismiss. The lists load again once, after the last write.
 */
export function useDismissNeeds() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (chains: string[]) =>
      writeEach(chains, (chain) =>
        api.post<ThreadSettleResponse>(
          `/api/threads/${encodeURIComponent(chain)}/settle`,
        ),
      ),
    onSettled: () => runChanged(client, {}),
  })
}

/**
 * Snoozes threads until a time, or with `until` null ends their snooze now.
 * The thread lists load again once, after the last write.
 */
export function useSnoozeThreads() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      chains,
      until,
    }: {
      chains: string[]
      until: string | null
    }) =>
      writeEach(chains, (chain) => {
        const path = `/api/threads/${encodeURIComponent(chain)}/snooze`
        return until === null
          ? api.delete<ThreadSnoozeResponse>(path)
          : api.post<ThreadSnoozeResponse>(path, {
              until,
            } satisfies ThreadSnoozeRequest)
      }),
    onSettled: () => refresh(client, keys.allFeeds),
  })
}

/**
 * Rename: the owner names a thread, and the title is locked (needs-you
 * sidebar, issue 05). The thread frame of the write reads the lists again
 * in every tab.
 */
export function useRenameThread() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ chain, title }: { chain: string; title: string }) =>
      api.put<ThreadTitleResponse>(
        `/api/threads/${encodeURIComponent(chain)}/title`,
        { title } satisfies ThreadTitleRequest,
      ),
    onSettled: () => refresh(client, keys.allRuns),
  })
}

/** Generate a new title: a title call now, which removes the lock. */
export function useGenerateTitle() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (chain: string) =>
      api.post<ThreadTitleResponse>(
        `/api/threads/${encodeURIComponent(chain)}/title/generate`,
      ),
    onSettled: () => refresh(client, keys.allRuns),
  })
}

/** The host and its samples. The cards show now, so they load each 15 s. */
export function useSuspenseMachine() {
  return useSuspenseQuery({ ...machineQuery, refetchInterval: 15_000 })
}

/**
 * One control of a schedule: pause, resume or skip. The answer is the schedule
 * as it is now, so the list loads again.
 */
export function useScheduleControl(scheduleId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (action: "pause" | "resume" | "skip") =>
      api.post<ScheduleControlResponse>(
        `/api/schedule/${encodeURIComponent(scheduleId)}/${action}`,
      ),
    onSettled: () => {
      void refresh(client, keys.schedule)
    },
  })
}

/**
 * Takes back the skip of one slot. The answer is the schedule as it is now,
 * so the list loads again. `onTakenBack` runs also when the screen that
 * asked is gone.
 */
export function useScheduleUnskip(scheduleId: string, onTakenBack: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (slot: string) =>
      api.delete<ScheduleControlResponse>(
        `/api/schedule/${encodeURIComponent(scheduleId)}/skip`,
        { slot } satisfies UnskipRequest,
      ),
    onSuccess: onTakenBack,
    onSettled: () => {
      void refresh(client, keys.schedule)
    },
  })
}

/**
 * The pending reminders and the ones that ended in the last 7 days. A wake
 * fires with the clock, and the CLI or an agent can set one, so the list
 * loads again each minute.
 */
export function useSuspenseReminders() {
  return useSuspenseQuery({ ...remindersQuery, refetchInterval: 60_000 })
}

export function useSuspenseFindings() {
  return useSuspenseQuery({ ...findingsQuery, refetchInterval: 60_000 })
}

/**
 * Changes the state or the note of a finding. The lists and the panel load
 * again, also after a refusal.
 */
export function useUpdateFinding(findingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: UpdateFindingRequest) =>
      api.patch<FindingResponse>(
        `/api/findings/${encodeURIComponent(findingId)}`,
        body,
      ),
    onSettled: () => refresh(client, keys.findings),
  })
}

/** Cancels a pending reminder. The list loads again, also after a refusal. */
export function useCancelReminder(reminderId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.delete<ReminderResponse>(
        `/api/reminders/${encodeURIComponent(reminderId)}`,
      ),
    onSettled: () => {
      void refresh(client, keys.reminders)
    },
  })
}

/**
 * Starts the run of a schedule at once. The run is in the feeds, and the
 * schedule has the same next slot.
 */
export function useScheduleRunNow(scheduleId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<ScheduleRunResponse>(
        `/api/schedule/${encodeURIComponent(scheduleId)}/run`,
      ),
    // A refusal (409) says that the schedule or its run is not as the screen
    // shows it. It names no run, so every run refreshes.
    onSettled: (data) =>
      runChanged(client, { runId: data?.run.id, agentId: data?.run.agentId }),
  })
}

/** The newest runs of several agents, for the strips and the home list. */
export function useSuspenseRecentRuns(agentIds: string[]) {
  return useSuspenseQueries({ queries: agentIds.map(recentQuery) })
}

/**
 * The newest runs of several agents in one list, with no Suspense, for the
 * command menu. `pending` is true until every list is here.
 */
export function useRecentRuns(agentIds: string[]) {
  return useQueries({
    queries: agentIds.map(recentQuery),
    combine: (results) => ({
      pending: results.some((result) => result.isPending),
      runs: results.flatMap((result) => result.data?.runs ?? []),
    }),
  })
}

/**
 * The schedules with their next slots. A slot passes with the clock and not
 * with an event, so the list loads again each minute.
 */
export function useSuspenseSchedule() {
  return useSuspenseQuery({ ...scheduleQuery, refetchInterval: 60_000 })
}

/** One run with its steps. With no id, as on a page that shows no run, it rests. */
export function useRun(runId: string | undefined) {
  return useQuery({
    ...runQuery(runId ?? ""),
    enabled: runId !== undefined,
  })
}

export function useSuspenseRun(runId: string) {
  return useSuspenseQuery(runQuery(runId))
}

// The waits between the reads of a run row that lags its stream: each
// second for the first 10s, then each 5s, and no read after about 2m.
const rowWaitMs = (attempt: number) => (attempt < 10 ? 1_000 : 5_000)
const rowAttempts = 32

/**
 * Loads the run row again until it has the end that the stream already has.
 * The run view shows a failure only once the row has it (runStateOf), as
 * only the row holds the failed step and the cause. The host can write the
 * row a moment after the end frame. The reads stop when the row ends, when
 * the run is gone (404), or after about 2m.
 */
export function useRowEnd(runId: string, streamEnded: boolean): void {
  const client = useQueryClient()
  const run = useRun(runId)
  const state = run.data?.run.state
  const ended = state !== undefined && rowEnded(state)
  const gone = run.error instanceof ApiRequestError && run.error.status === 404
  React.useEffect(() => {
    if (!streamEnded || ended || gone) return
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = () => {
      if (attempt >= rowAttempts) return
      timer = setTimeout(() => {
        void refresh(client, keys.run(runId))
        next()
      }, rowWaitMs(attempt))
      attempt += 1
    }
    next()
    return () => clearTimeout(timer)
  }, [streamEnded, ended, gone, client, runId])
}

/**
 * The changed files of an approval, for its review. They are fixed when the
 * approval opens, so a read never goes stale.
 */
export function useApprovalChanges(approvalId: string) {
  return useQuery({
    queryKey: keys.approvalChanges(approvalId),
    queryFn: ({ signal }) =>
      api.get<ApprovalChangesResponse>(
        `/api/approvals/${encodeURIComponent(approvalId)}/changes`,
        signal,
      ),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export function useStartRun() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: StartRunRequest) =>
      api.post<RunResponse>("/api/runs", request),
    // A refused start (409) means the screen is out of date, so a failure
    // refreshes too. With no answer, any run of any agent may have changed.
    onSettled: (data) =>
      runChanged(client, { runId: data?.run.id, agentId: data?.run.agentId }),
  })
}

// The service keeps the list for 1m, so a read in that time gets the same
// list. A 503 says that the GitHub App is not set up or that GitHub did not
// answer, so it takes the usual retries.
export const repositoriesQuery = queryOptions({
  queryKey: keys.repositories,
  queryFn: ({ signal }) =>
    api.get<RepositoriesResponse>("/api/repositories", signal),
  select: (data) => data.repositories,
  staleTime: 60_000,
})

/**
 * The mark of each repository that a thread names (needs-you sidebar, issue
 * 06): an upload, a file of the repository, or none. Every page reads it for
 * the sidebar, and a `marks` frame reads it again.
 */
export const repositoryMarksQuery = queryOptions({
  queryKey: keys.repositoryMarks,
  queryFn: ({ signal }) =>
    api.get<RepositoryMarksResponse>("/api/repository-marks", signal),
  select: (data) => data.marks,
  staleTime: 60_000,
})

/**
 * The repositories that the marks read names: each one with a mark, then
 * each one with an approved run profile. The same read as
 * repositoryMarksQuery, so it needs no Podman (desktop shell issue 22).
 */
export const repositoryNamesQuery = queryOptions({
  queryKey: keys.repositoryMarks,
  queryFn: ({ signal }) =>
    api.get<RepositoryMarksResponse>("/api/repository-marks", signal),
  select: (data) => ({
    marks: data.marks.map((mark) => mark.repository),
    profiled: data.profiled,
  }),
  staleTime: 60_000,
})

export const repositoryImagesQuery = queryOptions({
  queryKey: [...keys.allProfiles, "images"],
  queryFn: ({ signal }) =>
    api.get<RepositoryImagesResponse>("/api/repository-marks?images=1", signal),
  select: (data) => data.images,
  refetchInterval: ({ state }) =>
    Object.values(state.data?.images ?? {}).some(
      (image) => image.state === "building",
    )
      ? 5000
      : 60_000,
})

/** The path of the mark of a repository, `owner/name`. */
export function markPath(repository: string): string {
  const [owner = "", name = ""] = repository.split("/")
  return `/api/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/mark`
}

/**
 * The upload of a mark from Settings: the bytes of the file as the body.
 * The service checks the format and the size again.
 */
export function useUploadRepositoryMark() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({
      repository,
      file,
    }: {
      repository: string
      file: Blob
    }) => {
      let response: Response
      try {
        response = await fetch(markPath(repository), {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
        })
      } catch {
        throw new ApiRequestError(
          "network",
          "The service did not answer. Check the connection.",
          0,
        )
      }
      if (!response.ok) throw await toError(response)
      return (await response.json()) as RepositoryMarksResponse
    },
    onSuccess: (data) => client.setQueryData(keys.repositoryMarks, data),
  })
}

/** Removes the upload of a mark. The file of the repository shows again. */
export function useDeleteRepositoryMark() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (repository: string) =>
      api.delete<RepositoryMarksResponse>(markPath(repository)),
    onSuccess: (data) => client.setQueryData(keys.repositoryMarks, data),
  })
}

/**
 * The repositories for the picker of the start form (M4 6.15). It loads only
 * when the picked agent has a workspace with no fixed repository.
 */
export function useRepositories(enabled: boolean) {
  return useQuery({ ...repositoriesQuery, enabled })
}

/**
 * Every read of the repository list so far failed. A read again resets the
 * query to pending while it has no data, so this keys on a past error: each
 * caller keeps the error and its Try again in place, with the focus, while
 * the read runs, and draws no skeleton.
 */
export function repositoriesFailed(
  list: Pick<ReturnType<typeof useRepositories>, "data" | "errorUpdateCount">,
): boolean {
  return list.data === undefined && list.errorUpdateCount > 0
}

/**
 * The workflows of one repository that may run with secrets on a pull
 * request of the agent (M4 6.15, S12). The service keeps the answer for each
 * head commit, so a read in a minute costs at most two GitHub calls. It
 * rests with no repository.
 */
export function useRepositoryWorkflows(name: string | null) {
  return useQuery({
    queryKey: keys.repositoryWorkflows(name ?? ""),
    queryFn: ({ signal }) => {
      const [owner = "", repo = ""] = (name ?? "").split("/")
      return api.get<RepositoryWorkflowsResponse>(
        `/api/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/workflows`,
        signal,
      )
    },
    select: (data) => data.secretWorkflows,
    enabled: name !== null,
    staleTime: 60_000,
    // The warning never blocks a start, so one failure shows at once.
    retry: 1,
  })
}

/**
 * The router's pick for the task of the start form (model pick spec 6). Each
 * call is one model call on the host, and the service allows 10 a minute
 * for one agent, so a pick stays for its text and a failure is not retried.
 * It rests with no agent.
 */
export function useModelPick(
  request: { agentId: string; input: string; repository: string | null } | null,
) {
  return useQuery({
    queryKey: keys.modelPick(
      request?.agentId ?? "",
      request?.repository ?? "",
      request?.input ?? "",
    ),
    queryFn: ({ signal }) => {
      if (request === null) throw new Error("No task to pick a model for.")
      return api.post<ModelPickResponse>(
        `/api/agents/${encodeURIComponent(request.agentId)}/model-pick`,
        {
          input: request.input,
          ...(request.repository === null
            ? {}
            : { repository: request.repository }),
        },
        signal,
      )
    },
    select: (data) => data.pick,
    enabled: request !== null,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  })
}

/** The newest runs of one agent, with no Suspense. It rests with no id. */
export function useRecentAgentRuns(agentId: string | undefined) {
  return useQuery({
    ...recentQuery(agentId ?? ""),
    enabled: agentId !== undefined,
  })
}

/**
 * Sets the network level of one repository. Only the owner does it, from the
 * start form. The list loads again after any answer, so the picker shows the
 * level that the service holds.
 */
export function useSetRepositoryNetwork() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      repository,
      ...request
    }: SetRepositoryNetworkRequest & { repository: string }) => {
      const [owner = "", name = ""] = repository.split("/")
      return api.put<SetRepositoryNetworkResponse>(
        `/api/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/network`,
        request,
      )
    },
    onSettled: () => refresh(client, keys.repositories),
  })
}

export function useSuspenseHandoffs() {
  return useSuspenseQuery(handoffsQuery)
}

/**
 * "Dismiss" of a handoff offer (findings spec 5.9). The offer leaves Home,
 * and the run page keeps its button.
 */
export function useDismissHandoff(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<RunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/handoff/dismiss`,
      ),
    onSettled: (data) =>
      runChanged(client, { runId, agentId: data?.run.agentId }),
  })
}

/** Cancels a run. The run row, and the feeds that show it, load again. */
export function useCancelRun(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<CancelRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/cancel`,
      ),
    // A failed cancel (409: the run ended first) still changes the lists. It
    // names no agent, so the lists of every agent refresh.
    onSettled: (data) =>
      runChanged(client, { runId, agentId: data?.run.agentId }),
  })
}

/**
 * "Check now" of the console banner (credential health spec 4.7): the
 * resume check of a paused pool, at once. The `credentials` frame of the
 * live stream brings the same state, so the answer only covers a stream
 * that is down.
 */
export function useCredentialCheck() {
  return useMutation({
    mutationFn: (pool: "plan" | "api") =>
      api.post<CredentialCheckResponse>(
        `/api/credentials/${encodeURIComponent(pool)}/check`,
      ),
  })
}

/**
 * "Start past the limit" (docs/specs/run-failure.md 4.3): a queued run that
 * a budget limit holds passes that limit, once. A 409 means that no budget
 * limit holds the run now, so a failure refreshes too.
 */
export function useBudgetOverride(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<BudgetOverrideResponse>(
        `/api/runs/${encodeURIComponent(runId)}/budget-override`,
      ),
    onSettled: (data) =>
      runChanged(client, { runId, agentId: data?.run.agentId }),
  })
}

/**
 * A message of the composer: the request, and what its bubble shows until
 * the service has it. The skill and the files go only to the bubble: the
 * text starts with the skill call, and the request names the files by id.
 */
export type SentMessage<Request> = {
  request: Request
  skill: string | null
  files: SentFile[]
}

/**
 * Sends a message into a run: a steer for a running run, a note for a
 * waiting run. The run stream brings the stored event, so no query loads
 * again.
 */
export function useSteerRun(runId: string) {
  return useMutation({
    mutationFn: ({ request }: SentMessage<SteerRunRequest>) =>
      api.post<SteerRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/steer`,
        request,
      ),
  })
}

/**
 * Takes a queued steer back before the model reads it. The run stream brings
 * the removal. A 409 says that the model read the message first, or that the
 * run gave its last answer.
 */
export function useRemoveSteer(runId: string) {
  return useMutation({
    mutationFn: (steerId: string) =>
      api.delete<RemoveSteerResponse>(
        `/api/runs/${encodeURIComponent(runId)}/steer/${encodeURIComponent(steerId)}`,
      ),
  })
}

/**
 * Sends a queued steer now: the turn in flight stops, and the queue runs as
 * the next turn (interactive session spec 5.3). A held steer goes again with
 * no stop. The run stream brings the result.
 */
export function useSendNow(runId: string) {
  return useMutation({
    mutationFn: (steerId: string) =>
      api.post<SendNowResponse>(
        `/api/runs/${encodeURIComponent(runId)}/steer/${encodeURIComponent(steerId)}/now`,
      ),
  })
}

/**
 * Sends a message to an ended run. It starts a follow-up run in the session
 * and a copy of the workspace of that run (spec 5.2). The answer is the new
 * run, queued.
 */
export function useFollowUp(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ request }: SentMessage<FollowUpRequest>) =>
      api.post<FollowUpResponse>(
        `/api/runs/${encodeURIComponent(runId)}/follow-up`,
        request,
      ),
    // A refused follow-up (409) means the screen is out of date, so a
    // failure refreshes too.
    onSettled: (data) =>
      runChanged(client, {
        runId,
        agentId: data?.run.agentId,
        chain: data?.run.chain,
      }),
  })
}

/**
 * Approves or denies one approval of a run, with an optional note for the
 * model. The run stream brings the answer and the resume. The run row and
 * the feeds load again for the new state.
 */
export function useAnswerApproval(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      approvalId,
      ...request
    }: AnswerApprovalRequest & { approvalId: string }) =>
      api.post<AnswerApprovalResponse>(
        `/api/approvals/${encodeURIComponent(approvalId)}`,
        request,
      ),
    // A 409 (an answer came first, or the run ended) still changes the lists.
    // It names no agent, so the lists of every agent refresh.
    onSettled: (data) =>
      runChanged(client, { runId, agentId: data?.run.agentId }),
  })
}

/**
 * Retries a failed run, from the failed step or from the start. The answer
 * is the new run, queued. The failed run loads again for the link to its
 * retry, and the feeds load again for the new run.
 */
export function useRetryRun(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: RetryRunRequest) =>
      api.post<RetryRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/retry`,
        request,
      ),
    // The run that changed is the failed run. The new run has the same agent.
    // A refused retry (409) means the screen is out of date, so a failure
    // refreshes too.
    onSettled: (data) =>
      runChanged(client, {
        runId,
        agentId: data?.run.agentId,
        chain: data?.run.chain,
      }),
  })
}

// The Tickets card reads four routes at once: the lists that wait for an
// answer, the lists that run, the lists that closed lately, and the blocker
// cards that ask.
export const ticketsQuery = queryOptions({
  queryKey: keys.tickets,
  queryFn: async ({ signal }): Promise<TicketsData> => {
    const [pending, approved, closed, cards] = await Promise.all([
      api.get<TicketListsResponse>("/api/ticket-lists?state=pending", signal),
      api.get<TicketListsResponse>("/api/ticket-lists?state=approved", signal),
      api.get<TicketListsResponse>(
        "/api/ticket-lists?state=closed&recent=true",
        signal,
      ),
      api.get<TicketCardsResponse>("/api/ticket-cards?state=pending", signal),
    ])
    return {
      pending: pending.lists,
      approved: approved.lists,
      closed: closed.lists,
      cards: cards.cards,
    }
  },
})

export function useSuspenseTickets() {
  return useSuspenseQuery(ticketsQuery)
}

/** Approves or denies a pending list. */
export function useAnswerTicketList(listId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: AnswerTicketListRequest) =>
      api.post<AnswerTicketListResponse>(
        `/api/ticket-lists/${encodeURIComponent(listId)}/answer`,
        request,
      ),
    onSettled: () => refresh(client, keys.tickets),
  })
}

/** Answers a blocker card: release marks the blocker done, cancel drops. */
export function useAnswerTicketCard(cardId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: AnswerTicketCardRequest) =>
      api.post<AnswerTicketCardResponse>(
        `/api/ticket-cards/${encodeURIComponent(cardId)}/answer`,
        request,
      ),
    onSettled: () => refresh(client, keys.tickets),
  })
}

/**
 * Pauses or resumes one ticket of an approved list (ticket loop spec 5.2).
 * A paused ticket does not start until the owner resumes it.
 */
export function useTicketPause() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      listId,
      issue,
      paused,
    }: { listId: string; issue: number } & PauseTicketRequest) =>
      api.post<PauseTicketResponse>(
        `/api/ticket-lists/${listId}/tickets/${issue}/pause`,
        { paused },
      ),
    onSettled: () => refresh(client, keys.tickets),
  })
}

/** Retries or releases a ticket that needs the owner. */
export function useTicketClaimAnswer(answer: "retry" | "release") {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: TicketClaimRequest) =>
      api.post<TicketClaimResponse>(`/api/ticket-claims/${answer}`, request),
    onSettled: () => refresh(client, keys.tickets),
  })
}

/**
 * The run profile at the head of the default branch of a repository, with
 * the approved one (run profile spec 3.2). The service reads the head again
 * on each read, so the page shows what Approve would approve.
 */
export const profileQuery = (repository: string) =>
  queryOptions({
    queryKey: keys.profile(repository),
    queryFn: ({ signal }) =>
      api.get<RepositoryProfileResponse>(profilePath(repository), signal),
  })

export function useSuspenseProfile(repository: string) {
  return useSuspenseQuery(profileQuery(repository))
}

/**
 * Approves the profile content that the page showed, by its hash. The
 * service refuses with `profile_changed` when the head holds other content.
 * The sidebar reads again either way.
 */
export function useApproveProfile(repository: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (hash: string) =>
      api.post<RepositoryProfileResponse>(
        `${profilePath(repository)}/approve`,
        { hash } satisfies ApproveProfileRequest,
      ),
    onSuccess: (data) => client.setQueryData(keys.profile(repository), data),
    // A refusal can come from a new head: the page shows it.
    onError: () => refresh(client, keys.profile(repository)),
    onSettled: () => refresh(client, keys.sidebar),
  })
}

/**
 * Approves the removal of the profile files of a repository (run profile
 * spec 3.7): the approval with the hash that the page showed ends, and runs
 * use the platform defaults.
 */
export function useRemoveProfile(repository: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (hash: string) =>
      api.post<RepositoryProfileResponse>(`${profilePath(repository)}/remove`, {
        hash,
      } satisfies RemoveProfileRequest),
    onSuccess: (data) => client.setQueryData(keys.profile(repository), data),
    // A refusal can come from a new head: the page shows it.
    onError: () => refresh(client, keys.profile(repository)),
    onSettled: () => refresh(client, keys.sidebar),
  })
}
