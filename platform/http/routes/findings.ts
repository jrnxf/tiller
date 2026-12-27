// The findings API for the Known issues screen (findings spec 5.8). Each
// route takes the runs token, so a Claude session of the owner can read the
// list and change a state too. A refused change answers 400 with the words
// of the check that the tools use, and an unknown id 404.

import { z } from "zod"

import { getFinding, listFindings, updateFinding } from "../../db/findings"
import { countFindingsByState } from "../../db/findings-view"
import { handoffTakers } from "../../db/handoffs"
import { listRunsById, type RunRecord } from "../../db/runs"
import {
  checkFindingUpdate,
  FindingError,
  findingStates,
  type FindingState,
} from "../../findings/check"
import { parseBody, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"
import { handoffOf } from "./run-extras"

import type {
  FindingRecord,
  FindingWithSightings,
  SightingRecord,
} from "../../db/findings"
import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type {
  ApiFinding,
  ApiFindingSighting,
  FindingResponse,
  FindingsResponse,
} from "../api-types"

/** The findings of one list when the caller names no limit. */
const DEFAULT_LIMIT = 200
/** The most findings of one list. */
const MAX_LIMIT = 500

const updateBody = z
  .object({
    state: z.string().optional(),
    note: z.string().nullable().optional(),
    link: z.string().nullable().optional(),
  })
  .strict()

type Deps = {
  db: Db
  registry: Pick<Registry, "getAgent" | "missingEnv">
  now?: () => Date
}

function notFound(id: string): HttpError {
  return new HttpError(404, "not_found", `No finding has the id ${id}.`)
}

function badQuery(message: string): HttpError {
  return new HttpError(400, "bad_request", message)
}

/** The states of the `state` query: a comma list, default open and known. */
function statesOf(value: string | null): FindingState[] {
  if (value === null || value.trim() === "") return ["open", "known"]
  const states: FindingState[] = []
  for (const part of value.split(",")) {
    const state = findingStates.find((known) => known === part.trim())
    if (state === undefined) {
      throw badQuery(
        `The state ${JSON.stringify(part)} is not one of "open", "known" or "fixed".`,
      )
    }
    if (!states.includes(state)) states.push(state)
  }
  return states
}

function limitOf(value: string | null): number {
  if (value === null) return DEFAULT_LIMIT
  const limit = Number(value)
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_LIMIT) {
    throw badQuery(`The limit must be a whole number from 0 to ${MAX_LIMIT}.`)
  }
  return limit
}

/** The repository of the query: "none" names the findings of no repository. */
function repositoryOf(value: string | null): string | null | undefined {
  if (value === null || value === "") return undefined
  return value === "none" ? null : value
}

/**
 * The open handoff offer of the newest sighting run of each finding, by
 * finding id (findings spec 5.8). A run that is gone, or whose offer is
 * taken, dismissed or old, offers none.
 */
async function offersOf(
  deps: Deps,
  list: readonly FindingWithSightings[],
): Promise<Map<string, ApiFinding["offer"]>> {
  const newest = new Map<string, string>()
  for (const { finding, sightings } of list) {
    const first = sightings[0]
    if (first !== undefined) newest.set(finding.id, first.runId)
  }
  const runs = await listRunsById(deps.db, [...new Set(newest.values())])
  const offering = runs.filter(
    (run) => run.state === "succeeded" && run.handoff !== null,
  )
  const takers = await handoffTakers(
    deps.db,
    offering.map((run) => run.id),
  )
  const nowMs = (deps.now?.() ?? new Date()).getTime()
  const byRun = new Map<string, ApiFinding["offer"]>()
  for (const run of offering) {
    const handoff = handoffOf(run, deps.registry, {
      taker: takers.get(run.id),
      nowMs,
    })
    if (handoff?.state !== "open") continue
    byRun.set(run.id, {
      from: { runId: run.id, agentId: run.agentId, number: run.number },
      handoff,
    })
  }
  const offers = new Map<string, ApiFinding["offer"]>()
  for (const [findingId, runId] of newest) {
    offers.set(findingId, byRun.get(runId) ?? null)
  }
  return offers
}

function toApiFinding(
  finding: FindingRecord,
  offer: ApiFinding["offer"],
): ApiFinding {
  return {
    id: finding.id,
    kind: finding.kind,
    repository: finding.repository,
    signature: finding.signature,
    title: finding.title,
    state: finding.state,
    count: finding.count,
    firstSeenAt: finding.firstSeenAt.toISOString(),
    lastSeenAt: finding.lastSeenAt.toISOString(),
    stateChangedAt: finding.stateChangedAt.toISOString(),
    stateNote: finding.stateNote,
    link: finding.link,
    reopenedCount: finding.reopenedCount,
    offer,
  }
}

function toApiSighting(
  sighting: SightingRecord,
  runs: ReadonlyMap<string, RunRecord>,
): ApiFindingSighting {
  return {
    runId: sighting.runId,
    runNumber: runs.get(sighting.runId)?.number ?? null,
    agentId: sighting.agentId,
    seenAt: sighting.seenAt.toISOString(),
    outcome: sighting.outcome,
    pullRequest: sighting.pullRequest,
    commit: sighting.commit,
    url: sighting.url,
    detail: sighting.detail,
  }
}

/** One finding with all its sightings, as GET and PATCH answer it. */
async function detailOf(deps: Deps, id: string): Promise<FindingResponse> {
  const found = await getFinding(deps.db, id)
  if (found === null) throw notFound(id)
  const offers = await offersOf(deps, [found])
  const runs = await listRunsById(
    deps.db,
    found.sightings.map((sighting) => sighting.runId),
  )
  const byId = new Map(runs.map((run) => [run.id, run]))
  return {
    finding: toApiFinding(found.finding, offers.get(id) ?? null),
    sightings: found.sightings.map((sighting) => toApiSighting(sighting, byId)),
  }
}

/** The id of the path. An id that is not a UUID names no finding. */
function idOf(params: Record<string, string>): string {
  const id = params.id ?? ""
  if (!uuidPattern.test(id)) throw notFound(id)
  return id
}

export function findingRoutes(deps: Deps): Route[] {
  return [
    {
      method: "GET",
      path: "/api/findings",
      acceptsRunsToken: true,
      handler: async ({ url }) => {
        const query = url.searchParams
        const kind = query.get("kind")
        const repository = repositoryOf(query.get("repository"))
        const list = await listFindings(deps.db, {
          states: statesOf(query.get("state")),
          ...(kind === null || kind === "" ? {} : { kind }),
          ...(repository === undefined ? {} : { repository }),
          limit: limitOf(query.get("limit")),
          // The newest one gives the handoff of the row.
          sightings: 1,
        })
        const offers = await offersOf(deps, list)
        const body: FindingsResponse = {
          findings: list.map(({ finding }) =>
            toApiFinding(finding, offers.get(finding.id) ?? null),
          ),
          counts: await countFindingsByState(deps.db),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/findings/:id",
      acceptsRunsToken: true,
      handler: async ({ params }) => json(await detailOf(deps, idOf(params))),
    },
    {
      method: "PATCH",
      path: "/api/findings/:id",
      acceptsRunsToken: true,
      handler: async ({ request, params }) => {
        const id = idOf(params)
        const body = parseBody(updateBody, await readBody(request))
        let checked
        try {
          checked = checkFindingUpdate(body)
        } catch (error) {
          if (error instanceof FindingError) {
            throw new HttpError(400, "bad_request", error.message)
          }
          throw error
        }
        const updated = await updateFinding(deps.db, id, checked)
        if (updated === null) throw notFound(id)
        return json(await detailOf(deps, id))
      },
    },
  ]
}
