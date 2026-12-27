import { SessionGoneError } from "@jrnxf/tiller/chat/protocol"
import {
  QueryClient,
  queryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query"
import * as React from "react"

import { ApiRequestError, api, toError } from "./client"
import { keys } from "./keys"
import { refresh } from "./refresh"
import { runChanged } from "./run-changed"
import { readEndedRun } from "./session-source"
import { rowEnded } from "./transcript"

import type {
  AgentListResponse,
  AnswerApprovalRequest,
  AnswerApprovalResponse,
  ApiThreadNeed,
  ApprovalChangesResponse,
  BudgetOverrideResponse,
  CancelRunResponse,
  CredentialCheckResponse,
  FollowUpRequest,
  FollowUpResponse,
  MachineResponse,
  ModelPickResponse,
  RemoveSteerResponse,
  RepositoriesResponse,
  RepositoryMarksResponse,
  RepositoryWorkflowsResponse,
  RetryRunRequest,
  RetryRunResponse,
  RunDetailResponse,
  RunListResponse,
  RunResponse,
  ScheduleResponse,
  SendNowResponse,
  SetRepositoryNetworkRequest,
  SetRepositoryNetworkResponse,
  SkillsResponse,
  StartRunRequest,
  SteerRunRequest,
  SteerRunResponse,
  ThreadSeenResponse,
  ThreadSidebarResponse,
} from "@platform/http/api-types"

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

export const scheduleQuery = queryOptions({
  queryKey: keys.schedule,
  queryFn: ({ signal }) => api.get<ScheduleResponse>("/api/schedule", signal),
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

function runsPath(agentId: string, limit: number) {
  const query = new URLSearchParams({ limit: String(limit) })
  return `/api/agents/${encodeURIComponent(agentId)}/runs?${query}`
}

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

/** The host and its samples. The cards show now, so they load each 15 s. */
export function useSuspenseMachine() {
  return useSuspenseQuery({ ...machineQuery, refetchInterval: 15_000 })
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
