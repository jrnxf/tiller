// The thread feed of the Runs screen and the agent page, and the open of a
// thread. A thread is a first run and its follow-ups (interactive session
// 5.1). The feed pages by thread, and each count counts threads by the state
// of the newest run.

import { RENAME_MAX } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { listRunsById } from "../../db/runs"
import { readTitleSubject, renameThread } from "../../db/thread-titles"
import {
  compareGroups,
  facetThreads,
  groupThreads,
  listThreads,
  markThreadSeen,
  settleThread,
  sidebarThreads,
  snoozeThread,
  threadSections,
  threadStatuses,
  wakeThread,
  type FieldFilter,
  type ThreadCursor,
  type ThreadGroupBy,
  type ThreadGroupStats,
  type ThreadOrder,
  type ThreadRow,
  type ThreadSection,
  type ThreadStatus,
  type ThreadView,
} from "../../db/threads"
import { listAllMissedSlots } from "../../db/triggers"
import { agentHue } from "../../define/agent"
import { type ProfileHeads, subscribeProfileChanges } from "../../profile/heads"
import { missedReason, queuedReason } from "../../runs/feed"
import { pullKey, type PullStates } from "../../runs/pull-states"
import {
  facetsOf,
  isTimeZone,
  missedPlace,
  missedShows,
  pageOfMissed,
  type FeedShape,
  type Place,
  type StatusFilter,
} from "../../runs/thread-feed"
import {
  publishThreadChange,
  subscribeThreadChanges,
} from "../../threads/changes"
import { createHostFeed, readHostSummaries } from "../../threads/host-summaries"
import { TitleCallError, type Titler } from "../../threads/titles"
import { parseBody, positiveInteger, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"
import { toApiMissed, triggerKinds } from "./runs"

import type { Db } from "../../db/pool"
import type { WaitingProfile } from "../../db/profile-heads"
import type { TriggerKind } from "../../db/runs"
import type { HandoffDefinition } from "../../define/agent"
import type { HostFeed, HostProfileWait } from "../../hub/host-threads"
import type { Registry } from "../../registry"
import type { Executor } from "../../runs/executor"
import type {
  ApiMissedSlots,
  ApiThread,
  ApiThreadEntry,
  ApiThreadGroup,
  ApiThreadGroupBy,
  ApiThreadNeed,
  ApiThreadOrder,
  ApiThreadStatus,
  ApiThreadView,
  ThreadFeedResponse,
  ThreadSectionResponse,
  ThreadSeenResponse,
  ThreadSettleResponse,
  ThreadSidebarResponse,
  ThreadSnoozeResponse,
  ThreadTitleResponse,
} from "../api-types"
import type { RunExtras } from "./run-extras"

const views = [
  "all",
  "needs-you",
  "failed",
  "pull-request",
] as const satisfies readonly ApiThreadView[] & readonly ThreadView[]

const statuses = [
  ...threadStatuses,
  "missed",
] as const satisfies readonly ApiThreadStatus[]

const groupings = [
  "status",
  "day",
  "agent",
  "none",
] as const satisfies readonly ApiThreadGroupBy[] & readonly ThreadGroupBy[]

const orders = [
  "newest",
  "oldest",
] as const satisfies readonly ApiThreadOrder[] & readonly ThreadOrder[]

// The trigger of the first run. A retry and a follow-up are never first.
const firstTriggers = triggerKinds.filter(
  (kind) => kind !== "retry" && kind !== "followup",
)

const filterFields = ["status", "agent", "trigger"] as const

// The longest snooze: about a month. Past it, the owner means settle.
const maxSnoozeMs = 31 * 24 * 60 * 60 * 1000

const snoozeBody = z.strictObject({ until: z.iso.datetime({ offset: true }) })

// A rename: one line of 1 to 60 characters, as a title call writes.
const titleBody = z.strictObject({
  title: z
    .string()
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1).max(RENAME_MAX)),
})

function notFound(chain: string): HttpError {
  return new HttpError(404, "not_found", `No thread with id "${chain}".`)
}

function badRequest(message: string): HttpError {
  return new HttpError(400, "bad_request", message)
}

function oneOf<T extends string>(
  name: string,
  value: string | null,
  allowed: readonly T[],
  fallback: T,
): T {
  if (value === null || value === "") return fallback
  const found = allowed.find((item) => item === value)
  if (found === undefined) {
    throw badRequest(`The query "${name}" must be ${allowed.join(", ")}.`)
  }
  return found
}

/** The values of a repeated query field, each one checked. */
function valuesOf<T extends string>(
  params: URLSearchParams,
  name: string,
  check: (value: string) => value is T,
  allowed: string,
): FieldFilter<T> | undefined {
  const raw = params.getAll(name).filter((value) => value !== "")
  if (raw.length === 0) return undefined
  const values: T[] = []
  for (const value of raw) {
    if (!check(value)) {
      throw badRequest(`The query "${name}" must be ${allowed}.`)
    }
    if (!values.includes(value)) values.push(value)
  }
  return { values, not: params.getAll("not").includes(name) }
}

// The cursor is `<ms>_<chain>_<group>`: the time of the newest run, the
// chain and the group of the last thread of the page before.
function parseCursor(value: string | null): ThreadCursor | undefined {
  if (value === null) return undefined
  const match = /^(\d{1,15})_([0-9a-f-]{36})_(.*)$/is.exec(value)
  if (match === null || !uuidPattern.test(match[2] ?? "")) {
    throw badRequest('The query "before" is not a cursor of this list.')
  }
  return { ms: Number(match[1]), chain: match[2] ?? "", group: match[3] ?? "" }
}

function cursorOf(cursor: ThreadCursor): string {
  return `${cursor.ms}_${cursor.chain}_${cursor.group}`
}

/** The groups of the database with the missed entries added, in order. */
function withMissed(
  shape: FeedShape,
  groups: readonly ThreadGroupStats[],
  missed: readonly ApiMissedSlots[],
): ApiThreadGroup[] {
  const found = new Map<string, ApiThreadGroup>(
    groups.map((group) => [
      group.key,
      {
        key: group.key,
        count: group.threads,
        costUsd: group.costUsd,
        medianMs: group.medianMs,
      },
    ]),
  )
  for (const entry of missed) {
    const { group } = missedPlace(entry, shape)
    const known = found.get(group)
    if (known) known.count += 1
    else found.set(group, { key: group, count: 1, costUsd: 0, medianMs: null })
  }
  return [...found.values()].toSorted((a, b) =>
    compareGroups(shape.groupBy, shape.order, a.key, b.key),
  )
}

/** A waiting run profile as the API gives it (`ApiProfileNeed`). */
function profileNeedOf(profile: WaitingProfile): HostProfileWait {
  return {
    repository: profile.repository,
    state: profile.state,
    changed: profile.changed,
    since: profile.since.toISOString(),
  }
}

// The button of an offer and the agent that takes it, from the handoff of
// the agent of the offering run.
function offerOf(
  runId: string,
  handoff: HandoffDefinition | undefined,
): NonNullable<ApiThreadNeed["offer"]> {
  return {
    runId,
    label: handoff?.label ?? null,
    agentId: handoff?.agent ?? null,
  }
}

export function runThreadRoutes(deps: {
  db: Db
  registry: Registry
  executor: Executor
  runExtras: RunExtras
  pullStates: PullStates
  /** The title calls. With none, Generate a new title answers 503. */
  titles?: Titler
  /** The run profiles. With none, Needs you lists no profile. */
  profiles?: Pick<ProfileHeads, "waiting">
}): Route[] {
  /** The API threads of the rows, with their newest runs and pull requests. */
  async function toApiThreads(
    rows: readonly ThreadRow[],
  ): Promise<{ group: string; ms: number; api: ApiThread }[]> {
    const records = await listRunsById(
      deps.db,
      rows.map((row) => row.newest),
    )
    const runs = new Map(
      (await deps.runExtras(records)).map((run) => [run.id, run]),
    )
    const states = await deps.pullStates.states(
      rows.flatMap((row) => (row.pullRequest ? [row.pullRequest] : [])),
    )
    return rows.flatMap((row) => {
      const run = runs.get(row.newest)
      // A run that a delete removed after the list read.
      if (run === undefined) return []
      const pull = row.pullRequest
      const api: ApiThread = {
        chain: row.chain,
        title: row.title,
        titlePending: deps.titles?.pending(row.chain) ?? false,
        run,
        // An agent that left the registry keeps the hash of its id.
        agentHue: agentHue(
          deps.registry.getAgent(run.agentId) ?? { id: run.agentId },
        ),
        runs: row.runs,
        costUsd: row.costUsd,
        endedMs: row.endedMs,
        needsYou: row.needsYou,
        need:
          row.need === null
            ? null
            : {
                kind: row.need.kind,
                since: row.need.since.toISOString(),
                words: row.need.words,
                host: row.need.host,
                offer:
                  row.need.offer === null
                    ? null
                    : offerOf(
                        row.need.offer.runId,
                        deps.registry.getAgent(row.need.offer.agentId)?.handoff,
                      ),
              },
        section: row.section,
        snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
        where: row.where,
        pullRequest:
          pull === null
            ? null
            : {
                number: pull.number,
                url: `https://github.com/${pull.repository}/pull/${pull.number}`,
                branch: pull.branch,
                repository: pull.repository,
                state: states.get(pullKey(pull)) ?? null,
              },
        queuedReason:
          run.state === "queued"
            ? (deps.executor.holdReason(run.id) ?? queuedReason)
            : null,
      }
      return [{ group: row.group, ms: row.ms, api }]
    })
  }

  const toApi = async (rows: readonly ThreadRow[]) =>
    (await toApiThreads(rows)).map((thread) => thread.api)

  /** The threads of one section, newest first: GET /api/threads?section=. */
  async function sectionPage(
    section: ThreadSection,
    limit: number,
    before: ThreadCursor | undefined,
  ): Promise<ThreadSectionResponse> {
    const page = await listThreads(deps.db, {
      sections: [section],
      groupBy: "none",
      limit,
      ...(before === undefined ? {} : { before }),
    })
    return {
      threads: await toApi(page.threads),
      nextCursor: page.nextCursor === null ? null : cursorOf(page.nextCursor),
    }
  }

  return [
    {
      method: "GET",
      path: "/api/threads/sidebar",
      handler: async () => {
        const [sidebar, profiles] = await Promise.all([
          sidebarThreads(deps.db),
          deps.profiles?.waiting() ?? [],
        ])
        const [openThreads, settledThreads] = await Promise.all([
          toApi(sidebar.open),
          toApi(sidebar.settled),
        ])
        const of = (section: ThreadSection) =>
          openThreads.filter((thread) => thread.section === section)
        const body: ThreadSidebarResponse = {
          needsYou: of("needs-you"),
          profiles: profiles.map(profileNeedOf),
          working: of("working"),
          snoozed: of("snoozed"),
          settled: settledThreads,
          totals: sidebar.totals,
          settledCursor:
            sidebar.settledCursor === null
              ? null
              : cursorOf(sidebar.settledCursor),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/threads",
      handler: async ({ url }) => {
        const params = url.searchParams
        const limit = positiveInteger("limit", params.get("limit"), 200) ?? 50
        const before = parseCursor(params.get("before"))
        const section = params.get("section")
        if (section !== null) {
          return json(
            await sectionPage(
              oneOf("section", section, threadSections, "settled"),
              limit,
              before,
            ),
          )
        }
        for (const field of params.getAll("not")) {
          if (!filterFields.some((name) => name === field)) {
            throw badRequest(
              `The query "not" must be ${filterFields.join(", ")}.`,
            )
          }
        }
        const timeZone = params.get("tz") ?? "UTC"
        if (!isTimeZone(timeZone)) {
          throw badRequest('The query "tz" must be an IANA time zone.')
        }
        const status: StatusFilter | undefined = valuesOf(
          params,
          "status",
          (value): value is ApiThreadStatus =>
            statuses.some((item) => item === value),
          statuses.join(", "),
        )
        const agent = valuesOf(
          params,
          "agent",
          (value): value is string => value.length <= 200,
          "the id of an agent",
        )
        const trigger = valuesOf(
          params,
          "trigger",
          (value): value is TriggerKind =>
            firstTriggers.some((item) => item === value),
          firstTriggers.join(", "),
        )
        const shape: FeedShape = {
          view: oneOf("view", params.get("view"), views, "all"),
          groupBy: oneOf("group", params.get("group"), groupings, "status"),
          order: oneOf("order", params.get("order"), orders, "newest"),
          timeZone,
          filters: {
            // The database knows no missed status, so it filters without it.
            ...(status === undefined
              ? {}
              : {
                  status: {
                    not: status.not,
                    values: status.values.filter(
                      (value): value is ThreadStatus => value !== "missed",
                    ),
                  },
                }),
            ...(agent === undefined ? {} : { agent }),
            ...(trigger === undefined ? {} : { trigger }),
          },
        }
        // The missed slots of the agents of the filter. A list of one agent
        // reads that agent only.
        const one =
          agent !== undefined && !agent.not && agent.values.length === 1
            ? agent.values[0]
            : undefined
        const allMissed =
          shape.view === "all"
            ? (await listAllMissedSlots(deps.db, one)).map(toApiMissed)
            : []
        const missed = allMissed.filter((entry) =>
          missedShows(entry, shape.view, shape.filters, status),
        )
        const [page, groups, facetRows] = await Promise.all([
          listThreads(deps.db, {
            ...shape,
            limit,
            ...(before === undefined ? {} : { before }),
          }),
          groupThreads(deps.db, shape),
          facetThreads(deps.db, shape.view),
        ])
        const threads = await toApiThreads(page.threads)
        const placed = pageOfMissed(
          shape,
          threads.map((thread): { place: Place; entry: ApiThreadEntry } => ({
            place: { group: thread.group, ms: thread.ms },
            entry: { kind: "thread", group: thread.group, thread: thread.api },
          })),
          missed.map((entry): { place: Place; entry: ApiThreadEntry } => {
            const place = missedPlace(entry, shape)
            return {
              place,
              entry: {
                kind: "missed",
                group: place.group,
                missed: entry,
                reason: missedReason(entry),
              },
            }
          }),
          before === undefined
            ? undefined
            : { group: before.group, ms: before.ms },
          page.nextCursor === null,
        )
        const body: ThreadFeedResponse = {
          feed: placed.map((item) => item.entry),
          groups: withMissed(shape, groups, missed),
          facets: facetsOf(facetRows, allMissed, shape.filters, status),
          nextCursor:
            page.nextCursor === null ? null : cursorOf(page.nextCursor),
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/threads/:chain/seen",
      handler: async ({ params }) => {
        const chain = params.chain ?? ""
        const found =
          uuidPattern.test(chain) && (await markThreadSeen(deps.db, chain))
        if (!found) {
          throw new HttpError(404, "not_found", `No thread with id "${chain}".`)
        }
        // A seen failure leaves Needs you, so the other tabs read again.
        publishThreadChange(chain)
        const body: ThreadSeenResponse = { chain }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/threads/:chain/snooze",
      handler: async ({ params, request }) => {
        const chain = params.chain ?? ""
        if (!uuidPattern.test(chain)) throw notFound(chain)
        const { until } = parseBody(snoozeBody, await readBody(request))
        const at = new Date(until)
        const ahead = at.getTime() - Date.now()
        if (ahead <= 0 || ahead > maxSnoozeMs) {
          throw badRequest(
            "The body is not valid (until): it must be in the future, at most 31d ahead.",
          )
        }
        if (!(await snoozeThread(deps.db, chain, at))) throw notFound(chain)
        publishThreadChange(chain)
        const body: ThreadSnoozeResponse = {
          chain,
          snoozedUntil: at.toISOString(),
        }
        return json(body)
      },
    },
    {
      method: "DELETE",
      path: "/api/threads/:chain/snooze",
      handler: async ({ params }) => {
        const chain = params.chain ?? ""
        const found =
          uuidPattern.test(chain) && (await wakeThread(deps.db, chain))
        if (!found) throw notFound(chain)
        publishThreadChange(chain)
        const body: ThreadSnoozeResponse = { chain, snoozedUntil: null }
        return json(body)
      },
    },
    {
      method: "PUT",
      path: "/api/threads/:chain/title",
      handler: async ({ params, request }) => {
        const chain = params.chain ?? ""
        if (!uuidPattern.test(chain)) throw notFound(chain)
        const { title } = parseBody(titleBody, await readBody(request))
        if (!(await renameThread(deps.db, chain, title))) throw notFound(chain)
        deps.titles?.named(chain)
        publishThreadChange(chain)
        const body: ThreadTitleResponse = { chain, title }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/threads/:chain/title/generate",
      handler: async ({ params }) => {
        const chain = params.chain ?? ""
        if (!uuidPattern.test(chain)) throw notFound(chain)
        const titles = deps.titles
        if (titles === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "The service makes no title calls.",
          )
        }
        if ((await readTitleSubject(deps.db, chain)) === null) {
          throw notFound(chain)
        }
        let title: string | null
        try {
          title = await titles.generate(chain)
        } catch (error) {
          if (!(error instanceof TitleCallError)) throw error
          throw new HttpError(
            502,
            "unavailable",
            `The title call failed: ${error.message}. The title stays.`,
          )
        }
        if (title === null) {
          throw new HttpError(
            409,
            "conflict",
            `The thread ${chain} has no task or result to name it from.`,
          )
        }
        const body: ThreadTitleResponse = { chain, title }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/threads/:chain/settle",
      handler: async ({ params }) => {
        const chain = params.chain ?? ""
        if (!uuidPattern.test(chain)) throw notFound(chain)
        const result = await settleThread(deps.db, chain)
        if (result === "missing") throw notFound(chain)
        if (result === "answer") {
          throw new HttpError(
            409,
            "conflict",
            `The thread ${chain} waits for an answer. Answer it on its page.`,
          )
        }
        publishThreadChange(chain)
        const body: ThreadSettleResponse = { chain }
        return json(body)
      },
    },
  ]
}

/**
 * The host threads ride in the list of the hub (hub copy spec 5.14). A
 * run that changes state, a workspace row that changes (a pull request
 * number), and a write of a thread (a snooze, a seen mark, a settle, a
 * title, a title call) change the list.
 * The run profiles that wait for the owner ride beside them, so the
 * browser build counts them in Needs you (desktop shell spec 5.10).
 */
export function hostThreads(deps: {
  db: Db
  executor: Pick<Executor, "subscribeAll">
  /** The run profiles. With none, the list names no waiting profile. */
  profiles?: Pick<ProfileHeads, "waiting">
}): HostFeed {
  return createHostFeed({
    read: async () => {
      const [threads, waits] = await Promise.all([
        readHostSummaries(deps.db),
        deps.profiles?.waiting() ?? [],
      ])
      return { threads, profiles: waits.map(profileNeedOf) }
    },
    follow: (changed) => {
      const offRuns = deps.executor.subscribeAll((notice) => {
        if (notice.type === "state" || notice.type === "workspace") changed()
      })
      const offThreads = subscribeThreadChanges(() => changed())
      // A run profile that starts or stops waiting moves a thread in or
      // out of the waiting set of the sidebar.
      const offProfiles = subscribeProfileChanges(() => changed())
      return () => {
        offRuns()
        offThreads()
        offProfiles()
      }
    },
  })
}
