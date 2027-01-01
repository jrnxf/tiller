import { PAIR_PATH } from "@shared/access/pairing-code"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createBrowserHistory,
  createRouter,
  Link,
  lazyRouteComponent,
  redirect,
  useRouter,
  useRouterState,
  type HistoryLocation,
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
import { homeAnswers, readPhoneShape } from "@/api/new-thread-facts"
import { appChooseFolder, appSettings } from "@/api/new-thread-ports"
import { HOME, otherMachines, useOtherMachines } from "@/api/other-machines"
import { awayAt, outboxesReady, waitingThread } from "@/api/outbox"
import {
  machineClient,
  machineSource,
  threadSourceOf,
  hasProtocolSource,
  protocolClient,
  protocolInfoQuery,
  protocolThreadsQuery,
} from "@/api/protocol-source"
import { queryClient } from "@/api/queries"
import { loadSavedAutomations, savedAutomations } from "@/api/saved-automations"
import { savedList, savedThreads, savedThreadsAt } from "@/api/saved-threads"
import { shellMachines } from "@/api/shell-machines"
import { unsentStore } from "@/api/unsent-threads"
import { DiagramContext } from "@/components/ai/markdown"
import { AutomationsSkeleton } from "@/components/automations/page-frame"
import { Diagram } from "@/components/diagram/diagram"
import { newThreadPage } from "@/components/nav"
import { PageHeader, ScreenError } from "@/components/page"
import { PhoneHome, PhoneHomeSkeleton } from "@/components/phone-home"
import { Shell } from "@/components/shell"
import { WaitingThreadPage } from "@/components/thread/waiting-threads"
import { Button } from "@/components/ui/button"
import { isPhoneNow, useIsPhone } from "@/hooks/use-media-query"
import { removedPath } from "@/lib/removed-path"
import { reviewSearch } from "@/lib/review-route"
import { shell } from "@/lib/shell"
import { familyViewIn, type FamilyViewId } from "@/lib/thread-views"
import { AutomationScreen } from "@/routes/automation"
import { AutomationFormScreen } from "@/routes/automation-form"
import { BoardScreen } from "@/routes/board"
import {
  ProtocolNewThreadPage,
  ProtocolNewThreadSkeleton,
} from "@/routes/protocol-new-thread"
import { ProtocolThreadPage, ThreadPending } from "@/routes/protocol-thread"
import { RemovedScreen } from "@/routes/removed"
import { SignInPage } from "@/routes/sign-in"

import type { GroupStart } from "@jrnxf/tiller/chat/client"

import type { AutomationFormStart } from "@/api/automation-form-start"
import type { MachineFacts } from "@/api/other-machines"
import type { NewThreadPath } from "@/components/thread/unsent-draft"

// A page at a door with no valid cookie shows the sign-in page in place of its
// screen, at its own URL (sign-in spec 5.5). The shell adds its machines in
// Settings, so it never shows it. A page that came from no machine, as from a
// plain static host, has nothing to read, and says so.
function Root() {
  const signinRequired = React.useSyncExternalStore(
    signinGate.subscribe,
    signinGate.get,
  )
  if (!hasProtocolSource()) return <NoSourcePage />
  return signinRequired && !shell ? <SignInPage /> : <Outlet />
}

/** The page of a build that no machine serves. */
function NoSourcePage() {
  return (
    <main
      data-screen="no-source"
      className="flex min-h-dvh items-start justify-center bg-background px-4 pt-24 pb-10 sm:pt-32"
    >
      <div className="flex w-full max-w-sm flex-col gap-1.5">
        <h1 className="text-lg leading-6 font-semibold">
          No machine serves this page
        </h1>
        <p className="text-ui leading-5 text-pretty text-muted-foreground">
          Open tiller at the address of one of your machines, or in the Mac app.
          The address is in Settings, under Phone access, on that machine.
        </p>
      </div>
    </main>
  )
}

const rootRoute = createRootRoute({ component: Root })

// The pairing link, `https://<machine>/pair#<code>`, opens the sign-in page.
// It sits outside the sidebar layout.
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
// source of a dev build) opens the new thread of that source (thread screens
// issue 06). A runner that does not answer still shows the page, with an error
// line. An old link can hold `?agent=`, the agent in code that the form opened
// on: it changes nothing.
const newThreadLoader = async () => {
  const client = await protocolClient()
  if (client === null) throw new Error("This window has no source of threads.")
  // A draft can start on an added machine.
  await shellMachines()
  // A machine that is off can take a minute to fail. The kept list of this
  // device says enough for a first message that waits.
  const kept = (await savedList()) !== null
  if (kept && awayAt(HOME)) return { client, down: true }
  const answers = await homeAnswers(
    Promise.all([
      queryClient.ensureQueryData(protocolInfoQuery),
      queryClient.fetchQuery(protocolThreadsQuery),
      isPhoneNow() ? readPhoneShape(queryClient, awayAt) : null,
    ]),
    kept,
  )
  return { client, down: !answers }
}

type NewThreadData = Awaited<ReturnType<typeof newThreadLoader>>

/** The address of an unsent thread of this device (draft threads spec 3.6). */
const draftSearch = (search: Record<string, unknown>): { draft?: string } =>
  typeof search.draft === "string" ? { draft: search.draft } : {}

function NewThreadBody({
  path,
  data: { client, down },
}: {
  path: NewThreadPath
  data: NewThreadData
}) {
  return (
    <ProtocolNewThreadPage
      path={path}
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
  validateSearch: draftSearch,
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
    return <NewThreadBody path="/" data={data} />
  },
})

/**
 * The machine that a link names, by the key of its source (no server spec
 * 5.7). `unknown`: this device does not follow it, so no other machine is asked
 * for the thread. Null: the link names none, or the page cannot tell yet.
 */
async function linkedMachine(
  runner: string | undefined,
): Promise<{ key: string } | { unknown: MachineFacts | null } | null> {
  if (runner === undefined || (savedThreads === null && !shell)) return null
  await shellMachines()
  const other = otherMachines.all().find((one) => one.runner === runner)
  if (other !== undefined) {
    return other.signedOut ? { unknown: other } : { key: other.key }
  }
  const home =
    (await savedList())?.info.id ??
    (await queryClient.ensureQueryData(protocolInfoQuery).catch(() => null))?.id
  if (home === undefined) return null
  if (home === runner) return { key: HOME }
  return { unknown: null }
}

/** The copy of a thread on this device, from the machine that keeps it. */
async function savedThread(threadId: string, machines: readonly string[]) {
  const copies = await Promise.all(
    machines.map(async (machine) => ({
      machine,
      saved: (await savedThreadsAt(machine)?.read(threadId)) ?? null,
    })),
  )
  return copies.find(({ saved }) => saved !== null) ?? null
}

/** A link into a machine that this device does not follow. */
function NoMachine({ name }: { name: string | null }) {
  return (
    <div data-slot="no-machine" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Thread" />
      <div className="flex flex-col items-start gap-3 px-6 py-5 text-ui">
        <p className="text-pretty text-muted-foreground">
          {name === null
            ? "This thread is on a machine that this device does not follow. It was removed here, or never added."
            : `This thread is on ${name}, which does not know this device any more. Pair again to open it.`}
        </p>
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={
            <Link
              to="."
              search={(search) => ({ ...search, settings: "machines" })}
            />
          }
        >
          Open Machines
        </Button>
      </div>
    </div>
  )
}

const threadRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/threads/$threadId",
  // The loader data holds the saved copy of the thread. A visit later reads
  // the copy of then, not the one of this visit.
  ...(savedThreads === null ? {} : { gcTime: 0 }),
  // A push names the runner of its thread, so the page asks no other one.
  // `view` is the drawing of the family in place of the chat (thread family
  // spec 5.2). It loads nothing, so it is no dependency of the loader.
  validateSearch: (
    search: Record<string, unknown>,
  ): { machine?: string; view?: FamilyViewId } => {
    const view = familyViewIn(search.view)
    return {
      ...(typeof search.machine === "string"
        ? { machine: search.machine }
        : {}),
      ...(view === undefined ? {} : { view }),
    }
  },
  loaderDeps: ({ search: { machine } }) => ({ machine }),
  loader: async ({ params: { threadId }, deps }) => {
    const linked = await linkedMachine(deps.machine)
    if (linked !== null && "unknown" in linked) {
      return {
        kind: "no-machine" as const,
        name: linked.unknown?.name ?? null,
      }
    }
    // The copy of this device draws at once, with no wait for the machine.
    const [copy] = await Promise.all([
      savedThread(
        threadId,
        linked === null
          ? [HOME, ...otherMachines.open().map(({ key }) => key)]
          : [linked.key],
      ),
      savedThreads === null ? null : savedList(),
    ])
    const client = copy === null ? null : await machineClient(copy.machine)
    if (copy !== null && client !== null) {
      return {
        kind: "held" as const,
        client,
        machine: copy.machine,
        summary: undefined,
        saved: copy.saved,
      }
    }
    // A new thread that waits on this device: the machine did not make it.
    await outboxesReady()
    const waiting = waitingThread(threadId)
    if (waiting !== null) {
      return { kind: "waiting" as const, machine: waiting.machine }
    }
    // The machines decide: a thread that one of them holds gets the thread
    // view, and any other id is gone. A runner that is down does not fail the
    // route (desktop shell 5.5): the page then reads the info of the source
    // from the thread list.
    const source =
      linked === null
        ? await threadSourceOf(queryClient, threadId)
        : await machineSource(linked.key)
    if (source === null) {
      throw new ApiRequestError("not_found", "No such thread.", 404)
    }
    // The info names the place in the first frame ("This Mac"). A runner
    // that does not answer leaves it to the thread list, and the home says
    // nothing about a thread of another machine.
    if (source.machine === HOME) {
      await queryClient.ensureQueryData(protocolInfoQuery).catch(() => null)
    }
    return {
      kind: "held" as const,
      summary: undefined,
      ...source,
      saved: null,
    }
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
            ? otherMachines.all().length === 0
              ? "No such thread on this Mac."
              : "No such thread on your machines."
            : "No thread has this id."
        }
      />
    </div>
  ),
  component: function ThreadRoute() {
    const { threadId } = threadRoute.useParams()
    const data = threadRoute.useLoaderData()
    const others = useOtherMachines()
    if (data.kind === "no-machine") return <NoMachine name={data.name} />
    // The machine can go while its thread is open: the owner removed it, or it
    // does not know this device any more.
    if (data.machine !== HOME) {
      const own = others.find(({ key }) => key === data.machine)
      if (own === undefined || own.signedOut) {
        return <NoMachine name={own?.name ?? null} />
      }
    }
    if (data.kind === "waiting") {
      return (
        <WaitingThreadPage
          key={threadId}
          threadId={threadId}
          machine={data.machine}
        />
      )
    }
    const { client, machine, summary, saved } = data
    return (
      <ProtocolThreadPage
        key={`${machine} ${threadId}`}
        machine={machine}
        client={client}
        found={summary}
        saved={saved}
        threadId={threadId}
      />
    )
  },
})

// The review of the changes of a thread (review screen spec 3.1). The page
// of the thread draws it in a slot, over the thread that stays mounted, so
// this route has no component and the thread route has no outlet.
const reviewRoute = createRoute({
  getParentRoute: () => threadRoute,
  path: "/review",
  validateSearch: reviewSearch,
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
  validateSearch: draftSearch,
  loader: newThreadLoader,
  pendingComponent: ProtocolNewThreadSkeleton,
  errorComponent: NewThreadFailed,
  component: function PhoneNewThreadRoute() {
    return (
      <NewThreadBody
        path="/threads/new"
        data={phoneNewThreadRoute.useLoaderData()}
      />
    )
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
// The copy of the device shows at once. A machine that is off can leave each
// read of the loader with no answer.
const showsCopy = (key: string) => savedAutomations(key) !== null && awayAt(key)

const automationsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/automations",
  // The page says a failed read by itself, so the loader never throws.
  loader: async () => {
    await loadSavedAutomations()
    const machines = Promise.all(
      automationMachines
        .keys()
        .flatMap((key) =>
          showsCopy(key)
            ? []
            : [
                queryClient.prefetchQuery(automationsQuery(key)),
                queryClient.prefetchQuery(automationSettingsQuery(key)),
              ],
        ),
    )
    await Promise.all([
      // A machine that gives no answer must not hold the page.
      Promise.race([
        machines,
        new Promise((resolve) => setTimeout(resolve, MACHINE_WAIT_MS)),
      ]),
      showsCopy(HOME) ? null : loadNewAutomationDefaults(queryClient),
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
    threadRoute.addChildren([reviewRoute]),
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

/**
 * True when `path` opens a new thread and the address is a new thread form
 * with no words and no files. A query other than the draft is another place,
 * such as the settings dialog over the form.
 */
function opensOverEmptyForm(path: string, at: HistoryLocation): boolean {
  if (path !== newThreadPage.to && path !== newThreadPage.phoneTo) return false
  if (at.pathname !== path) return false
  const { draft, ...others } = Object.fromEntries(
    new URLSearchParams(at.search),
  )
  if (Object.keys(others).length > 0) return false
  // The store drops a draft when its content goes.
  return draft === undefined || unsentStore.read(draft) === null
}

/**
 * The history of the browser, with one entry for an empty form. New thread
 * has a state of its own (`startFocus`), so the router pushes a second entry
 * for the same address. After a send, Back would then open the first one.
 */
function appHistory() {
  const history = createBrowserHistory()
  const { push } = history
  history.push = (path, state, options) => {
    const write = opensOverEmptyForm(path, history.location)
      ? history.replace
      : push
    write(path, state, options)
  }
  return history
}

export const router = createRouter({
  routeTree,
  history: appHistory(),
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
     * "New thread in" of a project: the new thread page opens fresh, on its
     * machine and with its folder picked. The key of the press makes a second
     * press open it again.
     */
    startIn?: GroupStart & { key: string }
    /**
     * The entry that the thread page opens at: the `seq` of a hit of the
     * log search of the palette (thread protocol 5.22), its words, and a key
     * of the pick, so a second hit of the open thread jumps again.
     */
    openAt?: { seq: number; words?: string; key: string }
    /**
     * The entry under this one is the thread of this review
     * (lib/review-route): the review closes with a step back.
     */
    reviewBelow?: boolean
    /**
     * The entry under this one is the file list of this review, as the phone
     * shows it (lib/review-route): a file goes back to it.
     */
    reviewList?: boolean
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

const drawDiagram = (code: string, block: React.ReactNode) => (
  <Diagram key={code} code={code}>
    {block}
  </Diagram>
)

export function AppRouter() {
  return (
    <QueryClientProvider client={queryClient}>
      <DiagramContext value={drawDiagram}>
        <RouterProvider router={router} />
      </DiagramContext>
    </QueryClientProvider>
  )
}
