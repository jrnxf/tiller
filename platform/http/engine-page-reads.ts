// The reads of the pages of the agents in code: a run and the start form
// (./page-reads.ts). Some depend on the agents of the registry, or on the
// tip of a run.

import { chainTip, listChain } from "../db/chains"
import { getRun } from "../db/runs"
import { agentOf, isNewThreadPage, type PageReader } from "./page-reads"
import { uuidPattern } from "./request"

import type { Db } from "../db/pool"
import type { Registry } from "../registry"

type EnginePageReadDeps = {
  registry: Pick<Registry, "list" | "missingEnv">
  db: Db
}

// What the agents in code add to the shell of each page: the agent list of the
// start form, the sidebar answer of the host (sidebarQuery of
// web/src/api/queries.ts: the need of a run page, the waits of the run
// profiles).
const shellReads = ["/api/agents", "/api/threads/sidebar"]

// The newest runs of each agent for the start form: RECENT_LIMIT of
// web/src/api/queries.ts.
const recentLimit = 20

const agentPath = (id: string) => `/api/agents/${encodeURIComponent(id)}`

const runPath = (id: string) => `/api/runs/${encodeURIComponent(id)}`

/** The reads that the agents in code add to a page. */
export function enginePageReads(deps: EnginePageReadDeps): PageReader {
  return async (segments, search) => {
    const [first] = segments
    // The phone approval page has no shell and loads its own data.
    if (first === "approve") return null
    return [...(await readsOf(deps, segments, search)), ...shellReads]
  }
}

async function readsOf(
  deps: EnginePageReadDeps,
  segments: readonly string[],
  search: string,
): Promise<string[]> {
  const [first, second, ...rest] = segments
  if (rest.length > 0) return []
  // The new thread page with an agent in its URL is the form of the agents in
  // code. With none, it starts a thread on a Mac (./page-reads.ts). The form
  // reads the schedule and the newest runs of each agent of a chip (chipAgents of
  // web/src/api/new-thread-view.ts), an agent that can start by hand with no
  // text. An agent that picks its repository at each start adds its newest
  // runs, which name the repository of its last start, and the repository
  // list (newThreadLoader of web/src/router.tsx). "new" is no run id: as
  // one, it got a preload that returns 404.
  if (first === undefined || isNewThreadPage(segments)) {
    if (agentOf(search) === null) return []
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
  if (second === undefined) return []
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
  deps: EnginePageReadDeps,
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
