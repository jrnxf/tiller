// The API reads that a page of the web app makes when it loads. The service
// names them in a `Link: rel=preload` header on the page, so the browser
// starts them with the script, not after it.
//
// Each URL must be the exact URL that the app fetches, or the browser fetches
// it two times. The browser test e2e/page-reads.spec.ts loads each page cold
// and fails on a read that this list does not name.
//
// The list lives here and not in the web app: some reads depend on data that
// only the service has at the time of the page request (the agents of the
// registry, the agent and the tip of a run). Reads that depend on the browser
// (the feed display in localStorage) use the default, so a changed display
// costs one unused read and no more.

import { chainTip, listChain } from "../db/chains"
import { namesARepository } from "../db/repository-marks"
import { getRun } from "../db/runs"
import { uuidPattern } from "./request"

import type { Db } from "../db/pool"
import type { Registry } from "../registry"

export type PageReadDeps = {
  registry: Pick<Registry, "list" | "missingEnv">
  db: Db
}

// The ticket lists and the open questions: ticketsQuery of
// web/src/api/queries.ts, for the Tickets screen.
const ticketReads = [
  "/api/ticket-lists?state=pending",
  "/api/ticket-lists?state=approved",
  "/api/ticket-lists?state=closed&recent=true",
  "/api/ticket-cards?state=pending",
]

// The shell of each page: the agent list of the palette and the start form,
// the push setting, the sidebar answer of the host (sidebarQuery of
// web/src/api/queries.ts: the need of a run page, the waits of the run
// profiles), the info of the hub source of the thread list (readInfo of
// chat/client/threads/wire.ts) and the quota of its Workspace row (useQuota
// of web/src/components/workspace). The host threads of the list come with
// the list of the hub (hub copy issue 14), which no preload can read.
const shellReads = [
  "/api/agents",
  "/api/push/key",
  "/api/threads/sidebar",
  // Not `/v1/threads`: a preload sends no `Protocol-Version`, so the hub
  // refuses it, and Chromium hands that refusal to the fetch of the list.
  // `/v1/info` takes any version.
  "/v1/info",
  // The quota of the Workspace row: usageQuery.
  "/api/usage",
]

// The marks of the repositories: repositoryMarksQuery. The Workspace screens
// always read them, for the count of the Repositories row of their sidebar
// (RepositoriesMeta of web/src/components/workspace/section-sidebar.tsx).
// Another page reads them only for the mark of a repository that a thread
// names, so they are no read of its first render while no thread names one.
// The check counts any run that ever named a repository, also one the
// sidebar no longer shows. A miss there costs an unused preload, never a
// late read.
const marksRead = "/api/repository-marks"
// The first segment of each Workspace screen, with the old link of /agents.
const workspaceScreens = new Set(["agents", "overview"])

// The machine of the host, the paired runners (runnersAccessQuery of
// web/src/api/access.ts) and the removed runners (hubRunnersQuery there).
const machinesReads = ["/api/machine", "/v1/runners/access", "/v1/runners"]

// The reads of each section of the settings dialog, which opens over any
// page at `?settings=<section>` (settings dialog spec 5.1). The other
// sections read nothing past the shell.
const settingsSectionReads: Record<string, readonly string[]> = {
  // The switch "Push when a thread ends".
  notifications: ["/api/push/settings"],
  machines: machinesReads,
  // The image of each repository (repositoryImagesQuery of
  // web/src/api/queries.ts) and the marks of the host.
  repositories: ["/api/repository-marks?images=1", marksRead],
  usage: ["/api/usage"],
  // The limits and the defaults, the automations that break a limit, and the
  // Mac of a new one.
  automations: ["/v1/automations/settings", "/v1/automations", "/v1/runners"],
  // The Devices group: devicesQuery of web/src/api/access.ts.
  devices: ["/v1/devices"],
}

// The reads of a detail, by its section. A detail not named here reads
// nothing past the shell (a repository detail, This Mac, a machine over
// SSH).
const settingsDetailReads: Record<string, Record<string, readonly string[]>> = {
  machines: { host: ["/api/machine"] },
}

/** The reads of a `settings` search value: its section, or its detail. */
function settingsReadsOf(search: string): readonly string[] {
  const value = new URLSearchParams(search).get("settings")
  if (value === null) return []
  const slash = value.indexOf("/")
  const section = slash === -1 ? value : value.slice(0, slash)
  // An unknown section opens General (web/src/components/settings).
  if (!knownSections.has(section)) return []
  if (slash === -1) return settingsSectionReads[section] ?? []
  return settingsDetailReads[section]?.[value.slice(slash + 1)] ?? []
}

// The old paths of the screens that moved into the settings dialog, and the
// place each opens (web/src/router.tsx).
const movedToSettings: Record<string, string> = {
  settings: "general",
  machines: "machines",
  machine: "machines",
  usage: "usage",
  repositories: "repositories",
}

// The sections of web/src/components/nav.ts (settingsSections).
const knownSections = new Set([
  "general",
  "notifications",
  "approvals",
  "shortcut",
  "machines",
  "repositories",
  "providers",
  "automations",
  "usage",
  "devices",
])

// The first page of the thread feed with the default display of
// web/src/hooks/use-feed-display.ts.
const feedReads = "/api/threads?limit=50&group=status"

// The newest runs of each agent for the Agents screen: RECENT_LIMIT of
// web/src/api/queries.ts.
const recentLimit = 20

const agentPath = (id: string) => `/api/agents/${encodeURIComponent(id)}`

const runPath = (id: string) => `/api/runs/${encodeURIComponent(id)}`

/** The reads of the page at this path. An unknown path gets the shell reads. */
export async function pageReads(
  deps: PageReadDeps,
  pathname: string,
  search = "",
): Promise<string[]> {
  const segments = pathname.split("/").filter((part) => part !== "")
  const [first, second, ...rest] = segments.map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })
  // An old path of a screen that moved into the settings dialog sends the
  // owner to the dialog over the new thread page, so it reads what those
  // read.
  const moved = first === undefined ? undefined : movedToSettings[first]
  if (moved !== undefined && second === undefined) {
    return pageReads(deps, "/", `?${new URLSearchParams({ settings: moved })}`)
  }
  if (
    first === "repositories" &&
    second !== undefined &&
    rest.length === 2 &&
    rest[1] === "settings"
  ) {
    const place = `repositories/${second}/${rest[0] ?? ""}`
    return pageReads(deps, "/", `?${new URLSearchParams({ settings: place })}`)
  }
  const dialog = settingsReadsOf(search)
  // The phone approval page has no shell and loads its own data.
  if (first === "approve") return []
  const marks =
    first !== undefined && workspaceScreens.has(first)
      ? true
      : namesARepository(deps.db)
  const [page, named] = await Promise.all([
    // The run profile page of a repository: profileQuery of
    // web/src/api/queries.ts.
    first === "repositories" && second !== undefined && rest.length === 1
      ? [
          `/api/repositories/${encodeURIComponent(second)}/${encodeURIComponent(rest[0] ?? "")}/profile`,
        ]
      : readsOf(
          deps,
          first,
          second,
          rest.length,
          Boolean(new URLSearchParams(search).get("agent")),
        ),
    marks,
  ])
  return [
    ...new Set([
      ...page,
      ...dialog,
      ...shellReads,
      ...(named ? [marksRead] : []),
    ]),
  ]
}

async function readsOf(
  deps: PageReadDeps,
  first: string | undefined,
  second: string | undefined,
  extra: number,
  namesAgent: boolean,
): Promise<string[]> {
  // The form that makes or changes an automation (automations spec 5.15):
  // the limits and the defaults, the run places, and the one that it changes.
  if (first === "automations" && (second === "new" || extra === 1)) {
    if (second === "new" ? extra > 0 : !uuidPattern.test(second ?? "")) {
      return []
    }
    return [
      "/v1/automations/settings",
      "/v1/runners",
      ...(second === "new"
        ? []
        : [`/v1/automations/${encodeURIComponent(second ?? "")}`]),
    ]
  }
  if (extra > 0) return []
  // The new thread page, at / and at /threads/new (the phone), starts a
  // thread on a paired Mac: the runners (useHubFacts of
  // web/src/api/new-thread-facts.ts). What the Mac can take is no read here:
  // the page picks the Mac from the thread list. With an agent in the
  // URL the page is the form of the agents in code: the schedule and the
  // newest runs of each agent of a chip (chipAgents of
  // web/src/api/new-thread-view.ts), an agent that can start by hand with no
  // text. An agent that picks its repository at each start adds its newest
  // runs, which name the repository of its last start, and the repository
  // list (newThreadLoader of web/src/router.tsx). "new" is no run id: as
  // one, it got a preload that returns 404.
  if (first === undefined || (first === "threads" && second === "new")) {
    if (!namesAgent) return ["/v1/runners"]
    const starts = deps.registry.list().flatMap((entry) => {
      if (entry.kind !== "agent") return []
      if ((deps.registry.missingEnv?.(entry.id) ?? []).length > 0) return []
      const manual = entry.triggers.find(
        (trigger): trigger is Extract<typeof trigger, { kind: "manual" }> =>
          trigger.kind === "manual",
      )
      if (manual === undefined) return []
      return [{ entry, manual }]
    })
    const pick = starts.filter(
      ({ entry }) =>
        entry.workspace !== undefined &&
        entry.workspace.repository === undefined,
    )
    const chips = starts.filter(({ manual }) => manual.input?.required !== true)
    const recent = [
      ...new Set([...chips, ...pick].map(({ entry }) => entry.id)),
    ]
    return [
      "/api/schedule",
      ...recent.map((id) => `${agentPath(id)}/runs?limit=${recentLimit}`),
      ...(pick.length > 0 ? ["/api/repositories"] : []),
    ]
  }
  // The Agents screen (desktop shell spec 5.13): the schedule and the newest
  // runs of each agent. The old /overview link lands there.
  if ((first === "agents" || first === "overview") && second === undefined) {
    return [
      "/api/schedule",
      ...deps.registry
        .list()
        .map((entry) => `${agentPath(entry.id)}/runs?limit=${recentLimit}`),
    ]
  }
  if (second === undefined) {
    const fixed: Record<string, string[]> = {
      runs: [feedReads],
      tickets: ticketReads,
      schedule: ["/api/schedule", "/api/reminders"],
      // The Automations page (automations spec 5.15). Its settings give the
      // limit of the count line. The runners give the Mac that a new one runs
      // on (loadNewAutomationDefaults of web/src/api/automation-defaults.ts).
      automations: [
        "/v1/automations",
        "/v1/automations/settings",
        "/v1/runners",
      ],
      "known-issues": ["/api/findings?state=open,known,fixed&limit=500"],
    }
    return fixed[first] ?? []
  }
  // The detail of an automation, with the first page of its history, the
  // limits of the owner, and the name of the Mac that it runs on.
  if (first === "automations") {
    const path = `/v1/automations/${encodeURIComponent(second)}`
    return uuidPattern.test(second)
      ? [path, `${path}/runs`, "/v1/automations/settings", "/v1/runners"]
      : []
  }
  if (first === "agents") {
    // The page opens on the Runs tab and loads the other tabs early. A link
    // to another tab makes the same reads.
    return [
      agentPath(second),
      `${agentPath(second)}/outcomes`,
      `${feedReads}&agent=${encodeURIComponent(second)}`,
      `${agentPath(second)}/store`,
      `${agentPath(second)}/source`,
      `${agentPath(second)}/runs?limit=${recentLimit}`,
      "/api/schedule",
      "/api/usage",
    ]
  }
  if (first === "runs" || first === "threads") {
    return runReads(deps, second, first === "threads")
  }
  return []
}

// The run. A thread page shows the tip of the thread (threadRunOf in
// web/src/routes/run.tsx). The composer takes its agent from the agent list
// of the shell.
//
// A page that shows a follow-up run also reads the runs of the chain before
// it (earlierRuns in web/src/api/chat.ts). That is a thread page opened at
// a thread with a follow-up, or a run page opened at a follow-up run.
async function runReads(
  deps: PageReadDeps,
  id: string,
  thread: boolean,
): Promise<string[]> {
  if (!uuidPattern.test(id)) return [runPath(id)]
  const found = await getRun(deps.db, id)
  if (found === null) return [runPath(id)]
  const [tip, chain] = await Promise.all([
    thread ? chainTip(deps.db, found.chain) : Promise.resolve(null),
    listChain(deps.db, found.chain),
  ])
  const shown = tip ?? id
  const at = chain.findIndex((entry) => entry.id === shown)
  const earlier = at === -1 ? [] : chain.slice(0, at).map((entry) => entry.id)
  return [runPath(id), runPath(shown), ...earlier.map(runPath)]
}

/** The value of the Link header that names these reads. */
export function preloadHeader(urls: readonly string[]): string {
  return urls
    .map((url) => `<${url}>; rel=preload; as=fetch; crossorigin`)
    .join(", ")
}
