// The API reads that a page of the web app makes when it loads. The service
// names them in a `Link: rel=preload` header on the page, so the browser
// starts them with the script, not after it.
//
// Each URL must be the exact URL that the app fetches, or the browser fetches
// it two times. The browser test e2e/page-reads.spec.ts loads each page cold
// and fails on a read that this list does not name.
//
// The list lives here and not in the web app: some reads depend on data that
// only the service has at the time of the page request, such as the
// repositories that a thread names. The reads of the pages of the agents in
// code are in ./engine-page-reads.ts.

import { namesARepository } from "../db/repository-marks"
import { uuidPattern } from "./request"

import type { Db } from "../db/pool"

/**
 * The reads of another part for the page at these segments of its path and
 * this query, with the reads that it adds to the shell. Null for a page with no shell, which
 * then names no read.
 */
export type PageReader = (
  segments: readonly string[],
  search: string,
) => Promise<string[] | null>

export type PageReadDeps = {
  db: Db
  /** With none, only the pages of threads and automations name reads. */
  more?: PageReader
}

// The shell of each page: the push setting and the info of the hub source of
// the thread list (readInfo of chat/client/threads/wire.ts). The host threads
// of the list come with the list of the hub (hub copy issue 14), which no
// preload can read.
const shellReads = [
  "/api/push/key",
  // Not `/v1/threads`: a preload sends no `Protocol-Version`, so the hub
  // refuses it, and Chromium hands that refusal to the fetch of the list.
  // `/v1/info` takes any version.
  "/v1/info",
]

// The marks of the repositories: repositoryMarksQuery. The Workspace screens
// always read them, for the count of the Repositories row of their sidebar
// (RepositoriesMeta of web/src/components/workspace/section-sidebar.tsx).
// Another page reads them only for the mark of a repository that a thread
// names, so they are no read of its first render while no thread names one.
// The check counts each thread copy and automation that names one, also an
// archived thread that the sidebar no longer shows. A miss there costs an
// unused preload. The runs of the agents in code do not count, so a page
// where only a run names a repository reads the marks after the script.
export const marksRead = "/api/repository-marks"

// The machine of the host, the paired runners (runnersAccessQuery of
// web/src/api/access.ts) and the removed runners (hubRunnersQuery there).
const machinesReads = ["/api/machine", "/v1/runners/access", "/v1/runners"]

// The reads of each section of the settings dialog, which opens over any
// page at `?settings=<section>` (settings dialog spec 5.1). The other
// sections read nothing past the shell. The shell already names the read of
// the Usage section (./engine-page-reads.ts).
const settingsSectionReads: Record<string, readonly string[]> = {
  // The switch "Push when a thread ends".
  notifications: ["/api/push/settings"],
  machines: machinesReads,
  // The image of each repository (repositoryImagesQuery of
  // web/src/api/queries.ts) and the marks of the host.
  repositories: ["/api/repository-marks?images=1", marksRead],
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

/** The reads of the page at this path. An unknown path gets the shell reads. */
export async function pageReads(
  deps: PageReadDeps,
  pathname: string,
  search = "",
): Promise<string[]> {
  const segments = pathname
    .split("/")
    .filter((part) => part !== "")
    .map((part) => {
      try {
        return decodeURIComponent(part)
      } catch {
        return part
      }
    })
  const [first, second, ...rest] = segments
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
  const [more, named] = await Promise.all([
    deps.more?.(segments, search) ?? [],
    namesARepository(deps.db),
  ])
  if (more === null) return []
  return [
    ...new Set([
      ...automationReads(first, second, rest.length),
      ...newThreadReads(segments, search),
      ...dialog,
      ...more,
      ...shellReads,
      ...(named ? [marksRead] : []),
    ]),
  ]
}

/** True for the new thread page: / and /threads/new (the phone). */
export const isNewThreadPage = (segments: readonly string[]): boolean =>
  segments.length === 0 || segments.join("/") === "threads/new"

/** The agent that the URL of the new thread page names, or null. */
export const agentOf = (search: string): string | null =>
  new URLSearchParams(search).get("agent") || null

// The new thread page starts a thread on a paired Mac: the runners
// (useHubFacts of web/src/api/new-thread-facts.ts). What the Mac can take is
// no read here: the page picks the Mac from the thread list. With an agent in
// the URL, the page is the form of the agents in code (./engine-page-reads.ts).
function newThreadReads(segments: readonly string[], search: string): string[] {
  return isNewThreadPage(segments) && agentOf(search) === null
    ? ["/v1/runners"]
    : []
}

function automationReads(
  first: string | undefined,
  second: string | undefined,
  extra: number,
): string[] {
  if (first !== "automations") return []
  // The form that makes or changes an automation (automations spec 5.15):
  // the limits and the defaults, the run places, and the one that it changes.
  if (second === "new" || extra === 1) {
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
  // The Automations page (automations spec 5.15). Its settings give the limit
  // of the count line. The runners give the Mac that a new one runs on
  // (loadNewAutomationDefaults of web/src/api/automation-defaults.ts).
  if (second === undefined) {
    return ["/v1/automations", "/v1/automations/settings", "/v1/runners"]
  }
  // The detail of an automation, with the first page of its history, the
  // limits of the owner, and the name of the Mac that it runs on.
  const path = `/v1/automations/${encodeURIComponent(second)}`
  return uuidPattern.test(second)
    ? [path, `${path}/runs`, "/v1/automations/settings", "/v1/runners"]
    : []
}

/** The value of the Link header that names these reads. */
export function preloadHeader(urls: readonly string[]): string {
  return urls
    .map((url) => `<${url}>; rel=preload; as=fetch; crossorigin`)
    .join(", ")
}
