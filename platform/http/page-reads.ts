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
// repositories that a thread names.

import { namesARepository } from "../db/repository-marks"

import type { Db } from "../db/pool"

// The shell of each page: the push setting, the info of the hub source of the
// thread list (readInfo of chat/client/threads/wire.ts) and the runners, whose
// last plan limits are the quota of the sidebar foot (hubRunnersQuery of
// web/src/api/access.ts). The new thread page reads the runners too
// (useHubFacts of web/src/api/new-thread-facts.ts).
const shellReads = [
  "/api/push/key",
  // Not `/v1/threads`: a preload sends no `Protocol-Version`, so the hub
  // refuses it, and Chromium hands that refusal to the fetch of the list.
  // `/v1/info` takes any version.
  "/v1/info",
  "/v1/runners",
]

// The marks of the repositories: repositoryMarksQuery. A page reads them only
// for the mark of a repository that a thread names, so they are no read of its
// first render while no thread names one.
// The check counts each thread copy and automation that names one, also an
// archived thread that the sidebar no longer shows. A miss there costs an
// unused preload.
const marksRead = "/api/repository-marks"

// The machine of the host, the paired runners (runnersAccessQuery of
// web/src/api/access.ts). The shell names the read of the removed runners.
const machinesReads = ["/api/machine", "/v1/runners/access"]

// The reads of each section of the settings dialog, which opens over any
// page at `?settings=<section>` (settings dialog spec 5.1). The other
// sections read nothing past the shell. The shell already names the read of
// the Usage section.
const settingsSectionReads: Record<string, readonly string[]> = {
  // The switch "Push when a thread ends".
  notifications: ["/api/push/settings"],
  machines: machinesReads,
  // The marks of the host.
  repositories: [marksRead],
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
  db: Db,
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
    return pageReads(db, "/", `?${new URLSearchParams({ settings: moved })}`)
  }
  if (
    first === "repositories" &&
    second !== undefined &&
    rest.length === 2 &&
    rest[1] === "settings"
  ) {
    const place = `repositories/${second}/${rest[0] ?? ""}`
    return pageReads(db, "/", `?${new URLSearchParams({ settings: place })}`)
  }
  const dialog = settingsReadsOf(search)
  const named = await namesARepository(db)
  return [...new Set([...dialog, ...shellReads, ...(named ? [marksRead] : [])])]
}

/** The value of the Link header that names these reads. */
export function preloadHeader(urls: readonly string[]): string {
  return urls
    .map((url) => `<${url}>; rel=preload; as=fetch; crossorigin`)
    .join(", ")
}
