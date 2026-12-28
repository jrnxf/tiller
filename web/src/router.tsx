import { QueryClientProvider } from "@tanstack/react-query"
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
import { automationMachines } from "@/api/automation-machines"
import {
  automationSettingsQuery,
  automationsQuery,
  MACHINE_WAIT_MS,
} from "@/api/automations"
import { ApiRequestError, signinGate } from "@/api/client"
import { loadHubFacts } from "@/api/new-thread-facts"
import { appChooseFolder, appSettings } from "@/api/new-thread-ports"
import { doorAway, outbox, waitingThread } from "@/api/outbox"
import {
  hubClient,
  threadSourceOf,
  protocolClient,
  protocolInfoQuery,
  protocolThreadsQuery,
} from "@/api/protocol-source"
import { queryClient } from "@/api/queries"
import { loadSavedAutomations, savedAutomations } from "@/api/saved-automations"
import { savedList, savedThreads } from "@/api/saved-threads"
import { AutomationsSkeleton } from "@/components/automations/page-frame"
import { PageHeader, ScreenError } from "@/components/page"
import { PhoneHome, PhoneHomeSkeleton } from "@/components/phone-home"
import { Shell } from "@/components/shell"
import { WaitingThreadPage } from "@/components/thread/waiting-threads"
import { isPhoneNow, useIsPhone } from "@/hooks/use-media-query"
import { removedPath } from "@/lib/removed-path"
import { shell } from "@/lib/shell"
import { AutomationScreen } from "@/routes/automation"
import { AutomationFormScreen } from "@/routes/automation-form"
import { BoardScreen } from "@/routes/board"
import {
  ProtocolNewThreadPage,
  ProtocolNewThreadSkeleton,
} from "@/routes/protocol-new-thread"
import { ProtocolThreadPage, ThreadPending } from "@/routes/protocol-thread"
import { RemovedScreen } from "@/routes/removed"
import { PAIR_PATH, SignInPage } from "@/routes/sign-in"

import type { AutomationFormStart } from "@/api/automation-form-start"

// A page of the hub or of a runner with no valid cookie shows the sign-in page in place of
// its screen, at its own URL (sign-in spec 5.5). The shell pairs
// in Settings, so it never shows it.
function Root() {
  const signinRequired = React.useSyncExternalStore(
    signinGate.subscribe,
    signinGate.get,
  )
  return signinRequired && !shell ? <SignInPage /> : <Outlet />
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
// A window with a thread source (the shell, the door of a runner, or the fake
// source of a dev build) opens the new thread of that source (thread screens issue 06).
// Another browser starts a thread on a Mac of the hub. A runner or a hub that
// does not answer still shows the page, with an error line. An old link can
// hold `?agent=`, the agent in code that the form opened on: it changes
// nothing.
const newThreadLoader = async () => {
  const client = await protocolClient()
  // A machine that is off can take a minute to fail. The kept list of this
  // device says enough for a first message that waits.
  if (client !== null && (await savedList()) !== null && doorAway()) {
    return { kind: "runner", client, down: true } as const
  }
  if (client !== null) {
    const down = await Promise.all([
      queryClient.ensureQueryData(protocolInfoQuery),
      queryClient.fetchQuery(protocolThreadsQuery),
    ]).then(
      () => false,
      () => true,
    )
    return { kind: "runner", client, down } as const
  }
  const hub = await hubClient()
  // Only a shell has no hub, and a shell has a runner.
  if (hub === null) throw new Error("This window has no source of threads.")
  const down = await loadHubFacts(queryClient)
  return { kind: "hub", client: hub, down } as const
}

type NewThreadData = Awaited<ReturnType<typeof newThreadLoader>>

function NewThreadBody({
  data: { kind, client, down },
}: {
  data: NewThreadData
}) {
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

function NewThreadFailed({ error }: { error: unknown }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="New thread" />
      <ScreenError
        error={error}
        what="the new thread page"
        missing="No source of threads was found."
      />
    </div>
  )
}

// The new thread page (app shape spec 6.2). The app opens on it. The phone
// opens on its home list here (thread screens issue 09), which reads the
// shared thread list and needs no loader: the phone skips it, and an error
// page never hides the home list.
const newThreadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  loader: () => (isPhoneNow() ? null : newThreadLoader()),
  pendingComponent: function NewThreadPending() {
    return useIsPhone() ? <PhoneHomeSkeleton /> : <ProtocolNewThreadSkeleton />
  },
  errorComponent: function NewThreadError({ error }) {
    return useIsPhone() ? <PhoneHome /> : <NewThreadFailed error={error} />
  },
  component: function NewThreadRoute() {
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
    if (data === null) return <ProtocolNewThreadSkeleton />
    return <NewThreadBody data={data} />
  },
})

const threadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/threads/$threadId",
  // The loader data holds the saved copy of the thread. A visit later reads
  // the copy of then, not the one of this visit.
  ...(savedThreads === null ? {} : { gcTime: 0 }),
  loader: async ({ params: { threadId } }) => {
    // The copy of this device draws at once, with no wait for the machine.
    const [client, saved] = await Promise.all([
      savedThreads === null ? null : protocolClient(),
      savedThreads?.read(threadId) ?? null,
      savedThreads === null ? null : savedList(),
    ])
    if (client !== null && saved !== null) {
      return { kind: "runner" as const, client, summary: undefined, saved }
    }
    // A new thread that waits on this device: the machine did not make it.
    await outbox?.ready
    if (waitingThread(threadId) !== null) {
      return { kind: "waiting" as const }
    }
    // The thread sources decide: a thread that the runner or the copy of
    // the hub holds gets the thread view, and any other id is gone (hub copy
    // issue 15). A runner that is down does not fail the route (desktop
    // shell 5.5): the page then reads the info of the source from the thread
    // list.
    const source = await threadSourceOf(queryClient, threadId)
    if (source === null) {
      throw new ApiRequestError("not_found", "No such thread.", 404)
    }
    // The info names the place in the first frame ("This Mac"). A runner
    // that does not answer leaves it to the thread list.
    await queryClient.ensureQueryData(protocolInfoQuery).catch(() => null)
    return { summary: undefined, ...source, saved: null }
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
    const data = threadRoute.useLoaderData()
    if (data.kind === "waiting") {
      return <WaitingThreadPage key={threadId} threadId={threadId} />
    }
    const { client, kind, summary, saved } = data
    return (
      <ProtocolThreadPage
        key={threadId}
        client={client}
        kind={kind}
        found={summary}
        saved={saved}
        threadId={threadId}
      />
    )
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

// The board (a throwaway demo of the board review): the threads in columns
// by who owes the next step. It reads the shared thread list, so it needs
// no loader.
const boardRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/board",
  component: BoardScreen,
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

// --- The thin sidebar: the route table of desktop shell spec 5.15 ---------
// The old paths of the moved screens open their section of the settings
// dialog, so a link in a push or a bookmark still opens its screen.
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

const shellTableRoutes = [machineMovedRoute, repositoriesRoute] as const
// --- End of the thin sidebar block ------------------------------------------

// --- The phone home list (thread screens issue 09) --------------------------
// On the phone each new thread entry (compose, the sheet, the palette and
// the N key) opens the new thread here, so the home list stays under it in
// the push stack. The deep link `tiller://threads/new` opens it too, and a
// wide window shows the same page as `/`.
const phoneNewThreadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/threads/new",
  loader: newThreadLoader,
  pendingComponent: ProtocolNewThreadSkeleton,
  errorComponent: NewThreadFailed,
  component: function PhoneNewThreadRoute() {
    return <NewThreadBody data={phoneNewThreadRoute.useLoaderData()} />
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
// They read `/v1/automations` of each machine that the app follows.
const automationsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations",
  // The page says a failed read by itself, so the loader never throws.
  loader: async () => {
    await loadSavedAutomations()
    // The copy of the device shows at once. A machine that is off can leave
    // each read below with no answer.
    if (savedAutomations() !== null && doorAway()) return
    const machines = Promise.all(
      automationMachines
        .keys()
        .flatMap((key) => [
          queryClient.prefetchQuery(automationsQuery(key)),
          queryClient.prefetchQuery(automationSettingsQuery(key)),
        ]),
    )
    await Promise.all([
      // A machine that gives no answer must not hold the page.
      Promise.race([
        machines,
        new Promise((resolve) => setTimeout(resolve, MACHINE_WAIT_MS)),
      ]),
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
  loader: loadSavedAutomations,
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
  loader: loadSavedAutomations,
  component: function NewAutomationRoute() {
    return <AutomationFormScreen id={null} start={useFormStart()} />
  },
})

const editAutomationRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations/$id/edit",
  loader: loadSavedAutomations,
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

function NoPage() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Not found" />
      <p className="px-6 py-5 text-ui text-muted-foreground">
        No page at this URL.
      </p>
    </div>
  )
}

// Each path with no route of its own. The screens of the agents in code are
// gone, and an old link to one says so (lib/removed-path.ts).
const otherRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "$",
  component: function OtherRoute() {
    const pathname = useRouterState({ select: (s) => s.location.pathname })
    return removedPath(pathname) ? <RemovedScreen /> : <NoPage />
  },
})

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    newThreadRoute,
    threadRoute,
    boardRoute,
    machineRoute,
    usageRoute,
    settingsRoute,
    // The thin sidebar: the moved and the new routes of spec 5.15.
    ...shellTableRoutes,
    // The phone home list: the new thread above it (issue 09).
    phoneNewThreadRoute,
    // The settings screens of desktop shell issue 10.
    ...settingsScreenRoutes,
    ...automationRoutes,
    otherRoute,
  ]),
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
  defaultNotFoundComponent: NoPage,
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
