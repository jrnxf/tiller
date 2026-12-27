import { QueryClientProvider, useQuery } from "@tanstack/react-query"
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useRouter,
  useRouterState,
  type ParsedLocation,
} from "@tanstack/react-router"
import * as React from "react"

import { loadNewAutomationDefaults } from "@/api/automation-defaults"
import { automationSettingsQuery, automationsQuery } from "@/api/automations"
import { ApiRequestError, signinGate } from "@/api/client"
import { feedQueryOf } from "@/api/feed-view"
import { filterOfSearch, parseFindingSearch } from "@/api/findings-view"
import { loadHubFacts } from "@/api/new-thread-facts"
import { appChooseFolder, appSettings } from "@/api/new-thread-ports"
import {
  chipAgents,
  openingAgent,
  repositoryMode,
  textAgents,
} from "@/api/new-thread-view"
import {
  hasProtocolSource,
  hubBase,
  hubClient,
  threadSourceOf,
  protocolClient,
  protocolInfoQuery,
  protocolThreadsQuery,
} from "@/api/protocol-source"
import {
  agentQuery,
  agentsQuery,
  findingsQuery,
  threadFeedQuery,
  queryClient,
  recentQuery,
  repositoriesQuery,
  runQuery,
  remindersQuery,
  scheduleQuery,
  ticketsQuery,
  profileQuery,
  sourceQuery,
  storeQuery,
  usageQuery,
  useSuspenseRun,
} from "@/api/queries"
import { offerOfRun } from "@/app/handoff-dialog-state"
import {
  KnownIssuesSkeleton,
  NewThreadSkeleton,
  RepositoryProfileSkeleton,
  RunSkeleton,
  RunsSkeleton,
  ScheduleSkeleton,
  TicketsScreenSkeleton,
} from "@/app/skeletons"
import { AutomationsSkeleton } from "@/components/automations/page-frame"
import { useOpenHandoffOnce } from "@/components/handoff-dialog"
import { PageHeader, ScreenError } from "@/components/page"
import { PhoneHome, PhoneHomeSkeleton } from "@/components/phone-home"
import { Shell } from "@/components/shell"
// The gate that keeps the shell from reading the host API (desktop shell
// issue 09).
import { hostLoader, hostScreen } from "@/components/workspace/parts"
import { readFeedDisplay } from "@/hooks/use-feed-display"
import { isPhoneNow, useIsPhone } from "@/hooks/use-media-query"
import { shell, readsHost } from "@/lib/shell"
import { useWantedDefaults } from "@/lib/thread-defaults"
import {
  AgentScreen,
  AgentSkeleton,
  parseAgentTab,
  type AgentTab,
} from "@/routes/agent"
import { AgentsScreen, AgentsSkeleton } from "@/routes/agents"
import { ApprovalPage } from "@/routes/approval"
import { AutomationScreen } from "@/routes/automation"
import { AutomationFormScreen } from "@/routes/automation-form"
import { BoardScreen } from "@/routes/board"
import { KnownIssuesScreen } from "@/routes/known-issues"
import { NewThreadScreen } from "@/routes/new-thread"
import {
  ProtocolNewThreadPage,
  ProtocolNewThreadSkeleton,
} from "@/routes/protocol-new-thread"
import { ProtocolThreadPage, ThreadPending } from "@/routes/protocol-thread"
import { RepositoryProfileScreen } from "@/routes/repository-profile"
import { RunLinkPage, ThreadPage, threadRunOf } from "@/routes/run"
import { RunsScreen } from "@/routes/runs"
import { ScheduleScreen } from "@/routes/schedule"
import { PAIR_PATH, SignInPage } from "@/routes/sign-in"
import { TicketsScreen } from "@/routes/tickets"

import type { AutomationFormStart } from "@/api/automation-form-start"

// A page of the hub with no valid cookie shows the sign-in page in place of
// its screen, at its own URL (sign-in spec 5.5). The shell reads no host, so
// it never shows it.
function Root() {
  const signinRequired = React.useSyncExternalStore(
    signinGate.subscribe,
    signinGate.get,
  )
  return signinRequired && readsHost ? <SignInPage /> : <Outlet />
}

const rootRoute = createRootRoute({ component: Root })

// The pairing link, `https://<hub>/pair#<code>`, opens the sign-in page. It
// sits outside the sidebar layout, and reads only the public info of the hub.
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: PAIR_PATH,
  component: SignInPage,
})

// The sidebar and its pages share one layout route with no path of its own.
// The phone approval page sits outside it: it has no sidebar.
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "shell",
  // The place of the settings dialog over any page of the shell (settings
  // dialog spec 5.1).
  validateSearch: (search: Record<string, unknown>): { settings?: string } =>
    typeof search.settings === "string" ? { settings: search.settings } : {},
  component: Shell,
})

// The new thread: its data and its page, for `/` and for `/threads/new`.
// A window with a thread source (the shell, or the fake source of a dev
// build) opens the new thread of that source (thread screens issue 06).
// That page starts a thread, not a run of an agent, so it reads no
// `?agent=`: the agent form stays for the browser app on the host. A
// runner that does not answer still shows the page, with an error line.
// Else the chips under the composer show the next scheduled run, and the
// one that ran last comes first. Both load here, so the chips do not move.
// An agent that picks its repository at each start sets the shape of the
// composer with the repository of its last run, so its runs load here too.
// The repository list does not hold the loader: when the composer opens on
// such an agent, the page waits for it under the skeleton, 3s at most from
// the start of the load (useListWait).
const shapeWait = 3000
const newThreadLoader = async (agent: string | undefined) => {
  const started = Date.now()
  const client = await protocolClient()
  if (client !== null) {
    const down = await Promise.all([
      queryClient.ensureQueryData(protocolInfoQuery),
      queryClient.fetchQuery(protocolThreadsQuery),
    ]).then(
      () => false,
      () => true,
    )
    return { kind: "runner", client, down, texts: [], started } as const
  }
  // A browser starts a thread on a Mac of the hub. The form of the agents in
  // code opens only for an agent that the URL names, as from its page.
  const hub = agent === undefined ? await hubClient() : null
  if (hub !== null) {
    const down = await loadHubFacts(queryClient)
    return { kind: "hub", client: hub, down, texts: [], started } as const
  }
  const [agents] = await Promise.all([
    queryClient.ensureQueryData(agentsQuery),
    queryClient.prefetchQuery(scheduleQuery),
  ])
  const chips = chipAgents(agents.agents)
  const chipIds = new Set(chips.map((agent) => agent.id))
  const pick = [
    ...chips,
    ...textAgents(agents.agents).filter((agent) => !chipIds.has(agent.id)),
  ].filter((agent) => repositoryMode(agent).kind === "pick")
  // Started, not awaited. It retries as the composer would, and the composer
  // joins the read in flight, so a failed list costs no extra read.
  if (pick.length > 0) void queryClient.prefetchQuery(repositoriesQuery)
  await Promise.all(
    [...chips, ...pick.filter((agent) => !chipIds.has(agent.id))].map((agent) =>
      queryClient.prefetchQuery(recentQuery(agent.id)),
    ),
  )
  return {
    kind: "agent",
    client: null,
    down: false,
    texts: textAgents(agents.agents),
    started,
  } as const
}

type NewThreadData = Awaited<ReturnType<typeof newThreadLoader>>

function NewThreadPendingBody() {
  // A pending route has no match to read its search from.
  const agent = useRouterState({
    select: (state) => validateAgentSearch(state.location.search).agent,
  })
  return hasProtocolSource() || agent === undefined ? (
    <ProtocolNewThreadSkeleton />
  ) : (
    <NewThreadSkeleton url={agent} />
  )
}

function NewThreadBody({
  agent,
  data: { kind, client, down, texts, started },
}: {
  agent: string | undefined
  data: NewThreadData
}) {
  // The composer takes its shape from the agent it opens on, so only that
  // agent makes the page wait. The skeleton draws that agent and the
  // repository of its last run.
  const wanted = useWantedDefaults()
  const opening = openingAgent(texts, agent, wanted.agent)
  const waiting = useListWait(
    opening !== undefined && repositoryMode(opening).kind === "pick",
    started,
  )
  if (client !== null) {
    return (
      <ProtocolNewThreadPage
        kind={kind}
        client={client}
        settings={appSettings}
        chooseFolder={appChooseFolder}
        down={down}
      />
    )
  }
  if (waiting) return <NewThreadSkeleton agent={opening} url={agent} />
  return <NewThreadScreen agent={agent} />
}

/**
 * True while the page waits for the repository list under the skeleton: the
 * opening agent picks its repository at each start, the list has not come,
 * and 3s have not passed since the load started. The first failure ends the
 * wait, while the read of the loader goes on with its retries. This observer
 * starts no read of its own: it joins the one of the loader. The wait holds
 * only the first paint: once the composer shows, a switch to another agent
 * does not bring the skeleton back.
 */
function useListWait(pick: boolean, started: number): boolean {
  const [shown, setShown] = React.useState(false)
  const list = useQuery({
    ...repositoriesQuery,
    enabled: pick && !shown,
    retry: false,
    retryOnMount: false,
  })
  const [late, setLate] = React.useState(false)
  React.useEffect(() => {
    if (!pick || shown) return
    const timer = setTimeout(
      () => setLate(true),
      Math.max(0, started + shapeWait - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [pick, shown, started])
  const waiting = pick && list.isPending && list.failureCount === 0 && !late
  if (!waiting && !shown) setShown(true)
  return waiting && !shown
}

/** `?agent=` of the new thread page: the agent that the form picks. */
function validateAgentSearch(search: Record<string, unknown>): {
  agent?: string
} {
  return typeof search.agent === "string" && search.agent !== ""
    ? { agent: search.agent }
    : {}
}

// The new thread page (app shape spec 6.2). The app opens on it. The phone
// opens on its home list here (thread screens issue 09), which reads the
// shared thread list and needs no loader: the phone skips it, and an error
// page never hides the home list. An agent in the URL picks that agent in
// the form, so the N key on an agent page starts a thread of that agent.
const newThreadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  validateSearch: validateAgentSearch,
  // A ticket push sent before the Tickets screen links to `/#ticket-…`, the
  // ticket graph of Home then. It goes to the graph.
  beforeLoad: ({ location }) => {
    if (location.hash.startsWith("ticket-")) {
      throw redirect({ to: "/tickets", hash: location.hash, replace: true })
    }
  },
  loaderDeps: ({ search: { agent } }) => ({ agent }),
  loader: ({ deps: { agent } }) =>
    isPhoneNow() ? null : newThreadLoader(agent),
  pendingComponent: function NewThreadPending() {
    return useIsPhone() ? <PhoneHomeSkeleton /> : <NewThreadPendingBody />
  },
  errorComponent: function NewThreadError({ error }) {
    if (useIsPhone()) return <PhoneHome />
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title="New thread" />
        <ScreenError
          error={error}
          what="the agents"
          missing="No agents were found."
        />
      </div>
    )
  },
  component: function NewThreadRoute() {
    const { agent } = newThreadRoute.useSearch()
    const data = newThreadRoute.useLoaderData()
    const phone = useIsPhone()
    const router = useRouter()
    // A window that grows from the phone width has no data yet: it loads.
    const missing = !phone && data === null
    React.useEffect(() => {
      if (!missing) return
      void router.invalidate({
        filter: (match) => match.routeId === newThreadRoute.id,
      })
    }, [missing, router])
    if (phone) return <PhoneHome />
    if (data === null) return <NewThreadPendingBody />
    return <NewThreadBody agent={agent} data={data} />
  },
})

// The Agents screen (desktop shell spec 5.13): the agents in their groups.
// It reads the host API, so the shell shows "Pair a hub to see this."
const overviewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/agents",
  loader: hostLoader(async () => {
    const [agents] = await Promise.all([
      queryClient.ensureQueryData(agentsQuery),
      queryClient.ensureQueryData(scheduleQuery),
    ])
    // The cost of the week holds its place, so the page does not wait.
    void queryClient.prefetchQuery(usageQuery)
    await Promise.all(
      agents.agents.map((agent) =>
        queryClient.ensureQueryData(recentQuery(agent.id)),
      ),
    )
  }),
  pendingComponent: AgentsSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Agents" />
      <ScreenError
        error={error}
        what="the agents"
        missing="No agents were found."
      />
    </div>
  ),
  component: hostScreen("Agents", AgentsScreen),
})

const agentRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/agents/$agentId",
  // The open tab is in the URL, so a reload and a link keep it. The Runs tab
  // is the default and has no value. A key opens the Store tab with that key
  // ready to fill, for the fix of a failed run. A file opens that file of
  // the Source tab, so a link can point at one file of the agent folder.
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: AgentTab; key?: string; file?: string } => {
    const tab = parseAgentTab(search.tab)
    if (tab === "runs") return {}
    if (tab === "store" && typeof search.key === "string" && search.key !== "")
      return { tab, key: search.key }
    if (
      tab === "source" &&
      typeof search.file === "string" &&
      search.file !== ""
    )
      return { tab, file: search.file }
    return { tab }
  },
  loader: async ({ params: { agentId }, location }) => {
    if (!readsHost) return
    // The page waits for the agent and for the data of the open tab only.
    // The cards of the Settings tab show what the agent gives and hold the
    // place of the rest, so that tab waits for nothing more.
    const search: Record<string, unknown> = location.search
    const open = {
      runs: () =>
        queryClient.ensureInfiniteQueryData(
          threadFeedQuery(feedQueryOf(readFeedDisplay(), agentId), agentId),
        ),
      // The diagram draws from the agent. Only its last-run chip waits.
      diagram: () => undefined,
      settings: () => undefined,
      store: () => queryClient.ensureQueryData(storeQuery(agentId)),
      source: () => queryClient.ensureQueryData(sourceQuery(agentId)),
    }[parseAgentTab(search.tab)]
    // The other tabs are one click away. Their data is small, so it loads
    // early without holding the page.
    void queryClient.prefetchInfiniteQuery(
      threadFeedQuery(feedQueryOf(readFeedDisplay(), agentId), agentId),
    )
    void queryClient.prefetchQuery(storeQuery(agentId))
    void queryClient.prefetchQuery(sourceQuery(agentId))
    void queryClient.prefetchQuery(recentQuery(agentId))
    void queryClient.prefetchQuery(scheduleQuery)
    void queryClient.prefetchQuery(usageQuery)
    await Promise.all([
      queryClient.ensureQueryData(agentQuery(agentId)),
      open(),
    ])
  },
  pendingComponent: function AgentPending() {
    const { agentId } = agentRoute.useParams()
    const { tab } = agentRoute.useSearch()
    return <AgentSkeleton agentId={agentId} tab={tab ?? "runs"} />
  },
  errorComponent: function AgentError({ error }) {
    const { agentId } = agentRoute.useParams()
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader
          title={<span className="font-mono text-sm">{agentId}</span>}
        />
        <ScreenError
          error={error}
          what="this agent"
          missing="No agent has this id."
        />
      </div>
    )
  },
  component: hostScreen("Agent", function AgentRoute() {
    const { agentId } = agentRoute.useParams()
    const { tab, key, file } = agentRoute.useSearch()
    const navigate = agentRoute.useNavigate()
    return (
      <AgentScreen
        key={agentId}
        agentId={agentId}
        tab={tab ?? "runs"}
        onTab={(next) =>
          void navigate({
            search: next === "runs" ? {} : { tab: next },
            replace: true,
          })
        }
        storeKey={key}
        // The key opens its editor once. A reload then shows the plain list.
        onStoreKeyUsed={() =>
          void navigate({ search: { tab: "store" }, replace: true })
        }
        sourceFile={file}
        onSourceFile={(next) =>
          void navigate({
            search: { tab: "source", file: next },
            replace: true,
          })
        }
      />
    )
  }),
})

/**
 * The shell reads no host API (desktop shell spec 5.4), so an id that no
 * runner thread holds is gone: the page shows its "no such thread" line at
 * once, and nothing goes to the hub.
 */
function gone(): never {
  throw new ApiRequestError("not_found", "No such thread.", 404)
}

const runRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/runs/$runId",
  // A push of a run with a handoff offer opens the page with
  // `?handoff=open`, and the page opens the form (findings spec 5.9).
  validateSearch: (search: Record<string, unknown>): { handoff?: "open" } =>
    search.handoff === "open" ? { handoff: "open" } : {},
  loader: async ({ params: { runId } }) => {
    if (!readsHost) gone()
    // The page loads the earlier runs of the chat itself, and waits for them
    // 3s at most, so a slow or failed one never holds the loader.
    await Promise.all([
      queryClient.ensureQueryData(runQuery(runId)),
      queryClient.ensureQueryData(agentsQuery),
    ])
  },
  pendingComponent: function RunRoutePending() {
    const { runId } = runRoute.useParams()
    return <RunSkeleton faceKey={runId} />
  },
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Run" />
      <ScreenError
        error={error}
        what="this run"
        missing="No run has this id."
      />
    </div>
  ),
  component: function RunRoute() {
    const { runId } = runRoute.useParams()
    const navigate = runRoute.useNavigate()
    const router = useRouter()
    const onMove = React.useCallback(
      (next: string) => {
        // The swap can come late. A move that the owner started since then
        // wins, so the link moves only while the page is still this run.
        const { status, location } = router.state
        if (status !== "idle" || location.pathname !== `/runs/${runId}`) return
        void navigate({ params: { runId: next }, replace: true })
      },
      [navigate, router, runId],
    )
    // The loader fetched the row. One page per thread, so a follow-up swaps
    // in place, and a run of another thread gets a new page.
    const { data } = useSuspenseRun(runId)
    const { handoff } = runRoute.useSearch()
    const clearHandoff = React.useCallback(
      () => void navigate({ search: {}, replace: true }),
      [navigate],
    )
    useOpenHandoffOnce(handoff === "open", offerOfRun(data.run), clearHandoff)
    return <RunLinkPage key={data.run.chain} runId={runId} onMove={onMove} />
  },
})

// A thread is a first run and its follow-ups (interactive session 5.1). Its
// link is the id of the first run, so it stays the same after a follow-up,
// and the page shows the newest run of the thread.
const threadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/threads/$threadId",
  loader: async ({ params: { threadId } }) => {
    // The thread sources decide: a thread that the runner or the copy of
    // the hub holds gets the thread view, any other id the run page (thread
    // screens spec 6.3, item 8, hub copy issue 15). A runner that is down
    // does not fail the route (desktop shell 5.5): the page then reads the
    // info of the source from the thread list.
    const source = await threadSourceOf(queryClient, threadId)
    if (source !== null) {
      // The info names the place in the first frame ("This Mac"). A runner
      // that does not answer leaves it to the thread list.
      await queryClient.ensureQueryData(protocolInfoQuery).catch(() => null)
      return { protocol: source }
    }
    if (!readsHost) gone()
    const [first] = await Promise.all([
      queryClient.ensureQueryData(runQuery(threadId)),
      queryClient.ensureQueryData(agentsQuery),
    ])
    const shown = threadRunOf(first, threadId)
    if (shown !== threadId) {
      await queryClient.ensureQueryData(runQuery(shown))
    }
    return { protocol: null }
  },
  pendingComponent: function ThreadRoutePending() {
    const { threadId } = threadRoute.useParams()
    return <ThreadPending threadId={threadId} />
  },
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Thread" />
      <ScreenError
        error={error}
        what="this thread"
        // A link into a thread opens the app on this route (desktop shell
        // spec 5.19). In the shell, the thread list stays beside the line.
        missing={
          shell
            ? "No such thread on this Mac or the hub."
            : "No thread has this id."
        }
      />
    </div>
  ),
  component: function ThreadRoute() {
    const { threadId } = threadRoute.useParams()
    const { protocol } = threadRoute.useLoaderData()
    if (protocol !== null) {
      return (
        <ProtocolThreadPage
          key={threadId}
          client={protocol.client}
          kind={protocol.kind}
          found={protocol.summary}
          threadId={threadId}
        />
      )
    }
    // One page per thread, so the run that a thread shows stays its own.
    return <ThreadPage key={threadId} threadId={threadId} />
  },
})

// Machines, Repositories and Usage open in the settings dialog (settings
// dialog spec 5.1). Each old path opens its section over the new thread
// page, with its query, so a bookmark or a push link still lands there.
function toSettings(place: string, location: ParsedLocation): never {
  throw redirect({
    to: "/",
    search: { ...location.search, settings: place },
    hash: location.hash,
    replace: true,
  })
}

const usageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/usage",
  beforeLoad: ({ location }) => toSettings("usage", location),
})

// T48 builds these three screens. Until then each one has its header and
// the shape of its list, so the links of the sidebar lead somewhere.
const runsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/runs",
  loader: hostLoader(async () => {
    await Promise.all([
      queryClient.ensureInfiniteQueryData(
        threadFeedQuery(feedQueryOf(readFeedDisplay(), "")),
      ),
      queryClient.ensureQueryData(agentsQuery),
    ])
  }),
  pendingComponent: RunsSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Runs" />
      <ScreenError error={error} what="the runs" missing="No runs found." />
    </div>
  ),
  component: hostScreen("Runs", RunsScreen),
})

// The Known issues screen (findings spec 5.8). The filters and the open
// panel are in the URL, so a reload and a link keep them.
const knownIssuesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/known-issues",
  validateSearch: parseFindingSearch,
  loader: hostLoader(() => queryClient.ensureQueryData(findingsQuery)),
  pendingComponent: KnownIssuesSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Known issues" />
      <ScreenError
        error={error}
        what="the findings"
        missing="No findings found."
      />
    </div>
  ),
  component: hostScreen("Known issues", function KnownIssuesRoute() {
    const search = knownIssuesRoute.useSearch()
    const navigate = knownIssuesRoute.useNavigate()
    return (
      <KnownIssuesScreen
        filter={filterOfSearch(search)}
        findingId={search.finding ?? null}
        onSearch={(next) => void navigate({ search: next, replace: true })}
      />
    )
  }),
})

// The Tickets screen (app shape spec 5.2 item 6): the ticket graph that was
// on Home. A failed read shows in the page, with its Try again.
const ticketsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/tickets",
  loader: hostLoader(() => queryClient.ensureQueryData(ticketsQuery)),
  pendingComponent: TicketsScreenSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Tickets" />
      <ScreenError
        error={error}
        what="the tickets"
        missing="No tickets were found."
      />
    </div>
  ),
  component: hostScreen("Tickets", TicketsScreen),
})

// The board (a throwaway demo of the board review): the threads in columns
// by who owes the next step. It reads the shared thread list, so it needs
// no loader.
const boardRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/board",
  component: BoardScreen,
})

const scheduleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/schedule",
  loader: hostLoader(() =>
    Promise.all([
      queryClient.ensureQueryData(scheduleQuery),
      queryClient.ensureQueryData(remindersQuery),
    ]),
  ),
  pendingComponent: ScheduleSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Schedule" />
      <ScreenError
        error={error}
        what="the schedule"
        missing="No schedule found."
      />
    </div>
  ),
  component: hostScreen("Schedule", ScheduleScreen),
})

const machineRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/machines",
  beforeLoad: ({ location }) => toSettings("machines", location),
})

// Settings open in a dialog over the page (settings dialog spec 5.1). The
// old path opens it at General over the new thread page, so a bookmark or
// the deep link `tiller://settings` still opens it.
const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/settings",
  beforeLoad: () => {
    throw redirect({ to: "/", search: { settings: "general" }, replace: true })
  },
})

// The run profile of a repository (run profile spec 3.2). Each load reads
// the default branch again, so Approve approves what the page shows.
const repositoryProfileRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/repositories/$owner/$name",
  loader: ({ params }) =>
    readsHost
      ? queryClient.ensureQueryData(
          profileQuery(`${params.owner}/${params.name}`),
        )
      : undefined,
  pendingComponent: function RepositoryProfilePending() {
    const { owner, name } = repositoryProfileRoute.useParams()
    return <RepositoryProfileSkeleton repository={`${owner}/${name}`} />
  },
  errorComponent: function RepositoryProfileError({ error }) {
    const { owner, name } = repositoryProfileRoute.useParams()
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title="Run profile" sub={`${owner}/${name}`} />
        <ScreenError
          error={error}
          what="the run profile"
          missing="The service has no such repository."
        />
      </div>
    )
  },
  component: hostScreen("Run profile", function RepositoryProfileRoute() {
    const { owner, name } = repositoryProfileRoute.useParams()
    return <RepositoryProfileScreen repository={`${owner}/${name}`} />
  }),
})

const approveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/approve/$runId",
  // A run of the host: the shell reads none.
  component: hostScreen("Approval", function ApproveRoute() {
    const { runId } = approveRoute.useParams()
    return <ApprovalPage runId={runId} />
  }),
})

// --- The thin sidebar: the route table of desktop shell spec 5.15 ---------
// The old paths of the moved screens send the owner to the new ones, so a
// link in a push or a bookmark still opens its screen, with its query and
// its hash.
function movedTo(path: "/agents", location: ParsedLocation): never {
  throw redirect({
    to: path,
    search: location.search,
    hash: location.hash,
    replace: true,
  })
}

const overviewMovedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/overview",
  beforeLoad: ({ location }) => movedTo("/agents", location),
})

const machineMovedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/machine",
  beforeLoad: ({ location }) => toSettings("machines", location),
})

const repositoriesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/repositories",
  beforeLoad: ({ location }) => toSettings("repositories", location),
})

const shellTableRoutes = [
  overviewMovedRoute,
  machineMovedRoute,
  repositoriesRoute,
] as const
// --- End of the thin sidebar block ------------------------------------------

// --- The phone home list (thread screens issue 09) --------------------------
// On the phone each new thread entry (compose, the sheet, the palette and
// the N key) opens the new thread here, so the home list stays under it in
// the push stack. The deep link `tiller://threads/new` opens it too, and a
// wide window shows the same page as `/`.
const phoneNewThreadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/threads/new",
  validateSearch: validateAgentSearch,
  loaderDeps: ({ search: { agent } }) => ({ agent }),
  loader: ({ deps: { agent } }) => newThreadLoader(agent),
  pendingComponent: NewThreadPendingBody,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="New thread" />
      <ScreenError
        error={error}
        what="the agents"
        missing="No agents were found."
      />
    </div>
  ),
  component: function PhoneNewThreadRoute() {
    const { agent } = phoneNewThreadRoute.useSearch()
    const data = phoneNewThreadRoute.useLoaderData()
    return <NewThreadBody agent={agent} data={data} />
  },
})
// --- End of the phone home list block ---------------------------------------

// --- The settings screens: desktop shell issue 10 ---------------------------
// The settings of one repository are its detail in the settings dialog.
const repositorySettingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/repositories/$owner/$name/settings",
  beforeLoad: ({ location, params }) =>
    toSettings(`repositories/${params.owner}/${params.name}`, location),
})

const settingsScreenRoutes = [repositorySettingsRoute] as const
// --- End of the settings screens block --------------------------------------

// --- The Automations screens (automations spec 5.15) ------------------------
// They read `/v1/automations`, not the host API, so the shell shows them too.
// A shell with no hub has no settings to read.
const readAutomationSettings = async () =>
  (await hubBase()) === null
    ? null
    : queryClient.ensureQueryData(automationSettingsQuery)

const automationsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations",
  // The page says a failed read by itself, so the loader never throws.
  loader: async () => {
    await Promise.allSettled([
      queryClient.ensureQueryData(automationsQuery()),
      readAutomationSettings(),
      loadNewAutomationDefaults(queryClient),
    ])
  },
  pendingComponent: AutomationsSkeleton,
  // The router preloads the chunk with the loader, under the skeleton.
  component: lazyRouteComponent(
    () => import("@/routes/automations"),
    "AutomationsScreen",
  ),
})

const automationRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations/$id",
  component: function AutomationRoute() {
    const { id } = automationRoute.useParams()
    return <AutomationScreen key={id} id={id} />
  },
})

/** What the screen before the form handed over (HistoryState). */
const useFormStart = () =>
  useRouterState({
    select: ({ location }) => location.state.automationForm ?? null,
  })

// The fixed path wins over `$id`, so `new` is no id.
const newAutomationRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations/new",
  component: function NewAutomationRoute() {
    return <AutomationFormScreen id={null} start={useFormStart()} />
  },
})

const editAutomationRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations/$id/edit",
  component: function EditAutomationRoute() {
    const { id } = editAutomationRoute.useParams()
    return <AutomationFormScreen key={id} id={id} start={useFormStart()} />
  },
})

const automationRoutes = [
  automationsRoute,
  automationRoute,
  newAutomationRoute,
  editAutomationRoute,
] as const
// --- End of the Automations block -------------------------------------------

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    newThreadRoute,
    overviewRoute,
    agentRoute,
    runsRoute,
    runRoute,
    threadRoute,
    ticketsRoute,
    boardRoute,
    knownIssuesRoute,
    scheduleRoute,
    machineRoute,
    usageRoute,
    settingsRoute,
    repositoryProfileRoute,
    // The thin sidebar: the moved and the new routes of spec 5.15.
    ...shellTableRoutes,
    // The phone home list: the new thread above it (issue 09).
    phoneNewThreadRoute,
    // The settings screens of desktop shell issue 10.
    ...settingsScreenRoutes,
    ...automationRoutes,
  ]),
  approveRoute,
  signInRoute,
])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  // A hover preloads the data, so most screens open with no pending state.
  // When a load is slow, the skeleton shows after 150 ms and stays at least
  // 300 ms, so it does not flash.
  defaultPendingMs: 150,
  defaultPendingMinMs: 300,
  // The query cache decides when data is old. The router only waits for it.
  defaultPreloadStaleTime: 0,
  defaultNotFoundComponent: () => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Not found" />
      <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
        No page at this URL.
      </p>
    </div>
  ),
})

declare module "@tanstack/react-router" {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- module augmentation needs an interface
  interface Register {
    router: typeof router
  }
}

declare module "@tanstack/history" {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- module augmentation needs an interface
  interface HistoryState {
    /** The new thread page puts the focus in its form (routes/new-thread). */
    startFocus?: boolean
    /**
     * The new thread page opens with "No project" picked (no-folder threads
     * spec 4.1).
     */
    noFolder?: boolean
    /**
     * The Mac and the folder that the new thread page opens on: those of a
     * first message that the owner took back before the Mac made its thread.
     */
    startsIn?: { runner: string; folder: string }
    /**
     * The entry that the thread page opens at: the `seq` of a hit of the
     * log search of the palette (thread protocol 5.22), and a key of the
     * pick, so a second hit of the open thread jumps again.
     */
    openAt?: { seq: number; key: string }
    /** What the form of an automation starts with (routes/automation-form). */
    automationForm?: AutomationFormStart
    /**
     * The entries that the settings dialog pushed, up to this one
     * (components/settings/use-settings): its close goes back that many.
     */
    settingsDepth?: number
    /** Whether the entry under this one shows the settings dialog too. */
    settingsBelow?: boolean
  }
}

export function AppRouter() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
