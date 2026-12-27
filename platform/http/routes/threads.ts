// The thread feed of the Runs screen and the agent page, and the open of a
// thread. A thread is a first run and its follow-ups (interactive session
// 5.1). The feed pages by thread, and each count counts threads by the state
// of the newest run.

import {
  type ArchivedFilter,
  COMMANDS_HEADER,
  COMMANDS_ON_CHANGE,
  commandsOnChange,
  type Entry,
  formatCursor,
  type LogCursor,
  matchesArchived,
  MAX_BATCH_BYTES,
  NO_SUMMARY_FACTS,
  parseCursor as parseLogCursor,
  readArchived,
  wantsHostThreads,
  readRequestVersion,
  RENAME_MAX,
  seenBodySchema,
  type SummaryFacts,
  type ThreadOwner,
  type ThreadState,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import DataLoader from "dataloader"
import { z } from "zod"

import { connections } from "../../access/connections"
import { raiseSeen, readPurgedChange } from "../../db/copy"
import {
  type CopyListRow,
  type ListKey,
  readCopyChanges,
  readRunnerCopies,
  readCopyPage,
  readCopyRow,
  readEntryPage,
  readEntryRange,
  readLastChange,
  readLastEntry,
  readRangeBytes,
  readTurnStarts,
} from "../../db/copy-reads"
import { readLineChangedRunners, readRunnerName } from "../../db/hub-line"
import {
  countWaiting,
  type HeldCreate,
  readHeldCreate,
  readThreadMailbox,
} from "../../db/mailbox"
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
import {
  createLiveQueue,
  createWake,
  KEEPALIVE_TEXT,
  pullStream,
  sseText,
} from "../../hub/bus"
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
import {
  createHostFeed,
  type HostFeed,
  type HostProfileWait,
  readHostSummaries,
} from "../../threads/host-summaries"
import { TitleCallError, type Titler } from "../../threads/titles"
import { HttpError, json, type Route, type RouteContext } from "../router"
import {
  parseBody,
  positiveInteger,
  readBody,
  toApiMissed,
  triggerKinds,
  uuidPattern,
} from "./runs"

import type { Db } from "../../db/pool"
import type { WaitingProfile } from "../../db/profile-heads"
import type { TriggerKind } from "../../db/runs"
import type { HandoffDefinition } from "../../define/agent"
import type { LineServer } from "../../hub/line"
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

export function threadRoutes(deps: {
  db: Db
  registry: Registry
  executor: Executor
  runExtras: RunExtras
  pullStates: PullStates
  /** The title calls. With none, Generate a new title answers 503. */
  titles?: Titler
  /** The run profiles. With none, Needs you lists no profile. */
  profiles?: Pick<ProfileHeads, "waiting">
  /** The line of the runners. With none, the hub serves no copy route. */
  line?: LineServer
  /** The timing of the copy streams. Tests make it short. */
  copyStreams?: CopyStreamTiming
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

  // The host threads ride in the list of the hub (hub copy spec 5.14). A
  // run that changes state, a workspace row that changes (a pull request
  // number), and a write of a thread (a snooze, a seen mark, a settle, a
  // title, a title call) change the list.
  // The run profiles that wait for the owner ride beside them, so the
  // browser build counts them in Needs you (desktop shell spec 5.10).
  const host = createHostFeed({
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
  const copy =
    deps.line === undefined
      ? []
      : copyRoutes({ db: deps.db, line: deps.line, host, ...deps.copyStreams })
  return [
    ...copy,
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

// --- The copy routes of the hub (hub copy spec 5.7, protocol 5.11) ----------
//
// The hub serves the paths of a source from its copy of each runner thread.
// Each path needs a device credential: the guard gives a runner credential
// 403 `credential_kind`, and no credential 401. An error answers with the
// `{ code, message }` of protocol 5.11, as a runner does.

/** The summaries of one page of `GET /v1/threads`. */
export const COPY_LIST_PAGE = 200

/** The rows of one read of the list changes. */
const COPY_CHANGE_PAGE = 100

/** The most turns that `tail=` reads. A larger value reads this many. */
export const COPY_TAIL_MAX = 1000

/** The turns of a history page (protocol 5.14): 1 to 20, and 5 when left out. */
const HISTORY_TURNS_DEFAULT = 5
const HISTORY_TURNS_MAX = 20

/** A quiet stream sends a comment this often, so a proxy keeps it open. */
const COPY_KEEPALIVE_MS = 15_000

/**
 * A stream ends at its first quiet tick after this age, plus a random part
 * of up to `COPY_MAX_AGE_SPREAD_MS`, so the streams of one restart do not
 * all end at once. The reader reads again from its cursor. A quiet tick
 * comes only after `COPY_KEEPALIVE_MS` with no frame, so the end never cuts
 * live text. Mercure ends a stream at 10 minutes, Kubernetes ends a watch
 * at a random time.
 */
const COPY_MAX_AGE_MS = 10 * 60_000
const COPY_MAX_AGE_SPREAD_MS = 2 * 60_000

/**
 * The most copy streams of one credential at once. Past it, a new one gets
 * 429 with `Retry-After` of 5 to 10 seconds, as Mercure answers. A page
 * opens at most 6, so 32 covers 5 open tabs of one device.
 */
export const COPY_STREAMS_MAX = 32
const COPY_RETRY_AFTER_MIN_SECONDS = 5
const COPY_RETRY_AFTER_SPREAD_SECONDS = 5

/** The timing of the copy streams. Each value has a default. */
export type CopyStreamTiming = {
  /** The milliseconds between two quiet ticks. */
  keepaliveMs?: number
  /** The age of one new stream, in milliseconds. */
  maxAgeMs?: () => number
}

function defaultMaxAgeMs(): number {
  return COPY_MAX_AGE_MS + Math.random() * COPY_MAX_AGE_SPREAD_MS
}

/** The most bytes of a seen body. `{ "seq": n }` takes about 30. */
const SEEN_BODY_MAX_BYTES = 1024

export const noStoreHeaders = { "Cache-Control": "no-store" }

export function problem(
  status: number,
  code: string,
  message: string,
): Response {
  return Response.json({ code, message }, { status, headers: noStoreHeaders })
}

export const threadUnknown = () =>
  problem(404, "thread_unknown", "The hub holds no copy of this thread.")

const wholeNumber = /^(0|[1-9]\d*)$/

/** A whole number from 0 that is a safe integer, or null for any other text. */
function readWhole(text: string): number | null {
  if (!wholeNumber.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * A whole number from 0, at most `max`: a larger one, of any length, gives
 * `max`. Null for any other text.
 */
function readCapped(text: string, max: number): number | null {
  if (!wholeNumber.test(text)) return null
  // A text past the safe integers gives a large number or Infinity.
  return Math.min(Number(text), max)
}

/**
 * The refusal of a request whose `Protocol-Version` the hub does not speak
 * (protocol 5.10), as a runner gives it, or null.
 */
export function versionRefusal(context: RouteContext): Response | null {
  const version = readRequestVersion(context.request.headers)
  return version.ok
    ? null
    : problem(400, `version_${version.update}`, version.message)
}

/** The cursor of a stream: `after=`, else the `Last-Event-ID` header. */
function streamCursorOf(context: RouteContext): string | null {
  return (
    context.url.searchParams.get("after") ??
    context.request.headers.get("last-event-id")
  )
}

// The cursor of the next page of `GET /v1/threads`: the key of the last
// summary of the page, as base64url JSON. Only the hub reads it.
const listKeySchema = z.tuple([z.number().nullable(), z.uuid()])

function formatListKey(key: ListKey): string {
  return Buffer.from(JSON.stringify([key.lastAt, key.thread])).toString(
    "base64url",
  )
}

function parseListKey(text: string): ListKey | null {
  // A key is about 70 characters: a longer text is no key.
  if (text.length > 200) return null
  try {
    const parsed = listKeySchema.safeParse(
      JSON.parse(Buffer.from(text, "base64url").toString("utf8")),
    )
    if (!parsed.success) return null
    const [lastAt, thread] = parsed.data
    return { lastAt, thread }
  } catch {
    return null
  }
}

function listKeyOf(row: CopyListRow): ListKey {
  const { lastAt } = row.copy.summary as { lastAt?: unknown }
  return {
    lastAt: typeof lastAt === "number" ? lastAt : null,
    thread: row.copy.threadId,
  }
}

function ownerOf(row: CopyListRow, open: boolean): ThreadOwner {
  return {
    runner: row.copy.runnerId,
    ...(row.runnerName === null ? {} : { name: row.runnerName }),
    open,
    heardAt: row.heardAt?.getTime() ?? null,
    ...(row.removed === true ? { removed: true } : {}),
  }
}

/**
 * How long the stream of a thread that waits for its Mac waits for the copy,
 * after the runner took the `thread.create`. The copy comes right after the
 * receipt, on the same line.
 */
const NEW_COPY_WAIT_MS = 10_000

/**
 * What a thread can do before its runner made it: its messages wait with the
 * first one. The runner alone knows the rest.
 */
const HELD_CAN: ThreadState["can"] = {
  send: { whileBusy: "queue", interrupt: false },
  cancel: false,
  approvals: false,
  attachments: false,
}

/** The gap fields as a copy row holds them: a fold from before the spend has none. */
type StoredGaps = Omit<SummaryFacts, "spent"> & {
  spent?: SummaryFacts["spent"]
}

/**
 * The summary of a copy for a client of the hub. The gap fields come from
 * the fold of the copy (spec 5.6), and not from the summary of the runner,
 * which may hold another part of the log. A copy that no batch reached
 * since the hub began to fold keeps the fields of the runner.
 */
export function copySummary(
  row: CopyListRow,
  waiting: number,
  open: boolean,
): ThreadSummary {
  const { copy } = row
  const summary = copy.summary as ThreadSummary
  const gaps =
    (copy.gaps as StoredGaps | null) ??
    (copy.seq === 0 ? NO_SUMMARY_FACTS : null)
  return {
    ...summary,
    ...(gaps === null
      ? {}
      : {
          latestEvent: gaps.latestEvent,
          lastResult: gaps.lastResult,
          lastCardAnswer: gaps.lastCardAnswer,
          limit: gaps.limit,
          // A fold from before the spend has none: the runner's stays.
          ...(gaps.spent === undefined ? {} : { spent: gaps.spent }),
        }),
    ...(copy.stateSince === null ? {} : { stateSince: copy.stateSince }),
    seenSeq: Math.max(row.seen ?? 0, summary.seenSeq ?? 0),
    owner: ownerOf(row, open),
    mailboxWaiting: waiting,
  }
}

/** The SSE message of an entry of a copy, as a runner sends it. */
function entryText(log: string, entry: Entry): string {
  return sseText(
    entry.event.type,
    {
      ...entry.event,
      seq: entry.seq,
      loggedAt: entry.at,
      ...(entry.turn === undefined ? {} : { turnId: entry.turn }),
    },
    formatCursor({ log, seq: entry.seq }),
  )
}

/**
 * A stream of the copy. It joins the map of open connections, so a
 * removal of its credential ends it at once (sign-in spec 5.10). It takes
 * a place in `held`, the count of the copy streams of each credential, and
 * gives it back when it closes, for any cause. A credential that holds
 * `COPY_STREAMS_MAX` gets 429 and no stream. A request with no credential
 * counts under the key `null`. These routes take only a device credential
 * today, so none comes. A `null` key never equals the string id of a
 * credential, so it cannot take the places of a real one.
 */
function open(
  context: RouteContext,
  held: Map<string | null, number>,
  what: string,
  frames: (
    signal: AbortSignal,
    close: () => void,
  ) => AsyncGenerator<string, void>,
): Response {
  const { credentialId } = context
  const count = held.get(credentialId) ?? 0
  if (count >= COPY_STREAMS_MAX) {
    const seconds =
      COPY_RETRY_AFTER_MIN_SECONDS +
      Math.floor(Math.random() * (COPY_RETRY_AFTER_SPREAD_SECONDS + 1))
    return Response.json(
      {
        code: "stream_limit",
        message: `This device holds ${COPY_STREAMS_MAX} streams of the hub already.`,
      },
      {
        status: 429,
        headers: { ...noStoreHeaders, "Retry-After": String(seconds) },
      },
    )
  }
  const stream = pullStream(
    context.request,
    context.server,
    frames,
    logError(what),
  )
  held.set(credentialId, count + 1)
  stream.onClose(() => {
    const left = (held.get(credentialId) ?? 1) - 1
    if (left > 0) held.set(credentialId, left)
    else held.delete(credentialId)
  })
  if (credentialId !== null) {
    stream.onClose(connections.join(credentialId, () => stream.close()))
  }
  return stream.response
}

function logError(what: string) {
  return (error: unknown) => {
    console.error(`${what}: ${String(error)}`)
  }
}

type ChangePage = {
  rows: CopyListRow[]
  /** The highest change that a purge removed. */
  purged: number
  summaries: ThreadSummary[]
}

const resetText = () => sseText("reset", { type: "reset" })

/**
 * How long a list stream waits after a line event before it sends the
 * copies of the runner again, so the events of a flapping line become one
 * send. A guess, not a measure: short enough that a phone shows a sleeping
 * Mac within a second.
 */
const LINE_COALESCE_MS = 250
const liveText = () => sseText("live", { type: "live" })

function copyRoutes(
  deps: {
    db: Db
    line: LineServer
    /** The host threads, which the list gives after the copies. */
    host: HostFeed
  } & CopyStreamTiming,
): Route[] {
  const { db, line, host } = deps
  const { bus } = line
  const keepaliveMs = deps.keepaliveMs ?? COPY_KEEPALIVE_MS
  const maxAgeMs = deps.maxAgeMs ?? defaultMaxAgeMs
  /** The open copy streams of each credential of this server. */
  const held = new Map<string | null, number>()

  async function summariesOf(
    rows: readonly CopyListRow[],
  ): Promise<ThreadSummary[]> {
    const waiting = await countWaiting(
      db,
      rows
        .filter((row) => row.copy.goneAt === null)
        .map((row) => ({
          thread: row.copy.threadId,
          runner: row.copy.runnerId,
        })),
    )
    return rows.map((row) =>
      copySummary(
        row,
        waiting.get(row.copy.threadId) ?? 0,
        line.isOpen(row.copy.runnerId),
      ),
    )
  }

  /**
   * The changes after one position, with the last purge and the summaries
   * of the rows: what a list stream reads after a wake.
   */
  async function readChangePage(position: number): Promise<ChangePage> {
    const rows = await readCopyChanges(db, position, COPY_CHANGE_PAGE)
    // After the rows (spec 5.5), as `listFrames` checks it.
    const purged = await readPurgedChange(db.orm)
    return { rows, purged, summaries: await summariesOf(rows) }
  }
  // A write wakes every open list stream at once, and most of them hold
  // the same position, so the streams that ask in the same tick share one
  // read. The read starts after each of them asked, so no stream gets rows
  // from before its wake.
  const changeReads = new DataLoader<number, ChangePage>(
    (positions) => {
      const reads = new Map<number, Promise<ChangePage | Error>>()
      return Promise.all(
        positions.map((position) => {
          let read = reads.get(position)
          if (read === undefined) {
            read = readChangePage(position).catch((error: unknown) =>
              error instanceof Error ? error : new Error(String(error)),
            )
            reads.set(position, read)
          }
          return read
        }),
      )
    },
    { cache: false },
  )

  /**
   * The frames of `GET /v1/threads/events`. With no cursor: each copy that
   * is not gone and matches `archived`, then `live`. After a cursor: each
   * change after it, gone copies as `thread.gone`, then `live`. Then each
   * change as a write wakes the stream. When the line of a runner opens or
   * closes, each copy of that runner that the stream sent already goes
   * again with the new `owner.open`, with no id: the line takes no
   * `change`, so the cursor stays (issue 13). It ends at a quiet tick past
   * its age.
   */
  async function* listFrames(
    signal: AbortSignal,
    start: { cursor: number | null; archived: ArchivedFilter; host: boolean },
  ): AsyncGenerator<string, void> {
    const endsAt = Date.now() + maxAgeMs()
    const wake = createWake()
    // The runners whose line opened or closed since the last send of their
    // rows.
    const lineRunners = new Set<string>()
    // Before the first read, so no write falls between the read and the wait.
    const off = bus.onList(() => wake.wake())
    const offLine = bus.onLine((runner) => {
      lineRunners.add(runner)
      wake.wake()
    })
    // The host threads are never archived, so only the default list holds
    // them. They have no change of the copy, so their frames carry no id:
    // each connect sends each one again before `live`, also after a cursor,
    // and a change sends what differs from what this stream sent. At `live`
    // the reader drops each host row that the connect did not send: it left
    // while the reader was away (list-stream.ts of the client). Only a
    // reader that asks gets them, so a shell's stream wakes on no host tick.
    const hosts = start.host && start.archived !== "only"
    const offHost = hosts ? host.onChange(() => wake.wake()) : null
    /** The host summaries that this stream sent, as their JSON, by id. */
    let hostSent = new Map<string, string>()
    let hostVersion: number | null = null
    /** The profile waits that this stream sent, as their JSON. */
    let profilesSent: string | null = null
    /** The stream sent `live`: the reader shows its changes as they come. */
    let live = false
    async function* hostFrames(): AsyncGenerator<string, void> {
      if (!hosts || hostVersion === host.version) return
      hostVersion = host.version
      let read: Awaited<ReturnType<HostFeed["read"]>>
      try {
        read = await host.read()
      } catch (error) {
        // The copies still come, and so does `live`. The stream sends no
        // host frame, so a reader keeps the host rows it has: it drops a
        // host row at `live` only after a `profiles` frame, which ends each
        // host read (list-stream.ts of the client). The stream reads again
        // at the next change or tick.
        console.error(`The host threads of the list stream: ${String(error)}`)
        hostVersion = null
        return
      }
      const next = new Map<string, string>()
      for (const summary of read.threads) {
        const text = JSON.stringify(summary)
        next.set(summary.id, text)
        if (hostSent.get(summary.id) !== text) {
          yield sseText("thread", { type: "thread", summary })
        }
      }
      for (const id of hostSent.keys()) {
        if (!next.has(id)) {
          yield sseText("thread.gone", { type: "thread.gone", thread: id })
        }
      }
      hostSent = next
      // The waits come whole, each connect before `live` and at a change.
      // Each connect sends them, so the frame also marks the end of a host
      // read that worked.
      const profiles = JSON.stringify(read.profiles)
      if (profiles !== profilesSent) {
        yield sseText("profiles", { type: "profiles", profiles: read.profiles })
        profilesSent = profiles
      }
    }
    try {
      let fresh = start.cursor === null
      let position = start.cursor ?? 0
      // A cursor past each change is not one of this hub.
      if (!fresh && position > (await readLastChange(db))) {
        yield resetText()
        fresh = true
        position = 0
      }
      // A line that opened or closed while the reader was away took no
      // `change` of a copy, so the copies of its runner go again. After
      // `onLine`, so a line event between this read and the wait wakes it.
      if (!fresh) {
        for (const runner of await readLineChangedRunners(db, position)) {
          lineRunners.add(runner)
        }
      }
      for (;;) {
        if (signal.aborted) return
        const { rows, purged, summaries } = await changeReads.load(position)
        // After the rows (spec 5.5): a purge that removed a gone copy after
        // the cursor took its `thread.gone`. The reader starts again.
        if (!fresh && purged > position) {
          yield resetText()
          fresh = true
          position = 0
          live = false
          hostSent = new Map()
          profilesSent = null
          hostVersion = null
          continue
        }
        for (const [index, row] of rows.entries()) {
          position = row.copy.change
          const id = String(row.copy.change)
          const summary = summaries[index]
          if (row.copy.goneAt !== null) {
            if (!fresh) {
              yield sseText(
                "thread.gone",
                { type: "thread.gone", thread: row.copy.threadId },
                id,
              )
            }
          } else if (
            summary !== undefined &&
            (!fresh || matchesArchived(summary, start.archived))
          ) {
            yield sseText("thread", { type: "thread", summary }, id)
          }
        }
        if (rows.length === COPY_CHANGE_PAGE) continue
        yield* hostFrames()
        if (!live) {
          yield liveText()
          live = true
          fresh = false
        }
        // A row after `position` goes with the next read of the changes.
        const runners = [...lineRunners]
        lineRunners.clear()
        let after: string | null = null
        for (;;) {
          if (signal.aborted) return
          const page = await readRunnerCopies(db, {
            runners,
            upTo: position,
            after,
            limit: COPY_CHANGE_PAGE,
          })
          const sent = await summariesOf(page)
          for (const summary of sent) {
            yield sseText("thread", { type: "thread", summary })
          }
          after = page.at(-1)?.copy.threadId ?? after
          if (page.length < COPY_CHANGE_PAGE) break
        }
        if (lineRunners.size > 0) continue
        while (!(await wake.wait(keepaliveMs, signal))) {
          if (signal.aborted) return
          if (Date.now() >= endsAt) return
          yield KEEPALIVE_TEXT
        }
        // A line that flaps sends its copies once for each short window,
        // not once for each open and close.
        if (lineRunners.size > 0) await Bun.sleep(LINE_COALESCE_MS)
      }
    } finally {
      off()
      offLine()
      offHost?.()
    }
  }

  /**
   * Where a tail read starts (protocol 5.13): the start of the turn `tail`
   * turns before the last one, with its `gap`, or `seq` 1 with none.
   */
  async function tailOf(
    thread: string,
    log: string,
    seq: number,
    tail: number,
  ): Promise<{ from: number; gap: string | null }> {
    const { starts, earlier } = await readTurnStarts(
      db,
      thread,
      seq + 1,
      tail + 1,
    )
    const first = starts[0]
    if (first === undefined || starts.length < tail + 1 || first <= 1) {
      return { from: 1, gap: null }
    }
    const gap = sseText("gap", {
      type: "gap",
      before: formatCursor({ log, seq: first - 1 }),
      turns: earlier,
    })
    return { from: first, gap }
  }

  /**
   * The `session` frame of a copy, and the key that says whether it changed
   * (the frame less the time that the hub last heard the runner). Null
   * while the copy holds no state.
   */
  async function sessionOf(
    row: CopyListRow,
  ): Promise<{ state: ThreadState; key: string } | null> {
    const { copy } = row
    if (copy.state === null) return null
    const last = await readLastEntry(db, copy.threadId, copy.seq)
    const mailbox = await readThreadMailbox(db, copy.runnerId, copy.threadId)
    const owner = ownerOf(row, line.isOpen(copy.runnerId))
    const state: ThreadState = {
      ...(copy.state as ThreadState),
      owner,
      copy: last,
      mailbox: [...mailbox],
    }
    const key = JSON.stringify([
      copy.state,
      owner.name,
      owner.open,
      owner.removed,
      last,
      mailbox,
    ])
    return { state, key }
  }

  /**
   * The frames of `GET /v1/threads/:thread/events`: `clock`, the state, the
   * entries after the cursor (or the tail, or the whole log), `live`, then
   * each new entry, state, delta and snapshot. The stream ends when the
   * copy goes, and at a quiet tick past its age. `onChange`: the reader asked
   * for the slash command list only when it changes (`COMMANDS_HEADER`).
   */
  async function* threadFrames(
    signal: AbortSignal,
    close: () => void,
    start: {
      thread: string
      cursor: LogCursor | null
      tail: number | null
      onChange: boolean
    },
  ): AsyncGenerator<string, void> {
    const endsAt = Date.now() + maxAgeMs()
    const { thread, tail } = start
    const commands = start.onChange ? commandsOnChange() : null
    const sessionText = (state: ThreadState) =>
      sseText("session", {
        ...(commands === null ? state : commands.next(state)),
        type: "session",
      })
    const wake = createWake()
    let written = true
    const queue = createLiveQueue()
    // Before the first read, so no write falls between the read and the wait.
    const offBus = bus.onThread(thread, () => {
      written = true
      wake.wake()
    })
    // The first stream of the thread sends `watch` to its runner, and the
    // last one to close sends `watched: false` (spec 5.6).
    const unwatch = line.watch(thread, (frame) => {
      if (signal.aborted) return
      const text =
        frame.type === "delta"
          ? sseText(frame.event.type, frame.event)
          : sseText("snapshot", { type: "snapshot", open: frame.open })
      // A reader that lets its queue pass the bound loses its stream now,
      // and reads again from its last cursor. A flag for the next pull is
      // not enough: a reader that never reads again never pulls, and its
      // stream would keep the watch on for good.
      if (!queue.push(text)) {
        close()
        return
      }
      wake.wake()
    })
    try {
      yield sseText("clock", { type: "clock", now: Date.now() })
      let log: string | null = null
      // The last `seq` that the reader holds, and the last one that this
      // stream sent.
      let position = 0
      let sent = 0
      let session: string | null = null
      let live = false
      for (;;) {
        if (signal.aborted) return
        if (written) {
          written = false
          const row = await readCopyRow(db, thread)
          if (row === null || row.copy.goneAt !== null) return
          const { copy } = row
          // A new log, or a log shorter than what this stream sent.
          const dropped =
            log !== null && (log !== copy.logId || copy.seq < sent)
          if (log === null || dropped) {
            const cursor: LogCursor | null = log === null ? start.cursor : null
            if (dropped || (cursor !== null && cursor.log !== copy.logId)) {
              yield resetText()
              session = null
              commands?.forget()
            }
            sent = 0
            if (cursor !== null && cursor.log === copy.logId) {
              // A cursor wins over `tail`. The copy can lag the log of the
              // runner: the entries after a cursor past the copy come when
              // the copy has them.
              position = cursor.seq
            } else if (tail === null) {
              position = 0
            } else {
              const found = await tailOf(thread, copy.logId, copy.seq, tail)
              if (found.gap !== null) yield found.gap
              position = found.from - 1
            }
            log = copy.logId
          }
          const state = await sessionOf(row)
          const changed = state !== null && state.key !== session
          // Before the entries in the replay, as a runner sends it.
          if (changed && !live) {
            session = state.key
            yield sessionText(state.state)
          }
          while (position < copy.seq) {
            const page = await readEntryPage(db, thread, position + 1, copy.seq)
            if (page.length === 0) break
            for (const entry of page) {
              yield entryText(copy.logId, entry)
              position = entry.seq
              sent = entry.seq
            }
            if (signal.aborted) return
          }
          if (changed && live) {
            session = state.key
            yield sessionText(state.state)
          }
          if (!live) {
            yield liveText()
            live = true
          }
        }
        for (const text of queue.take()) yield text
        if (written) continue
        if (!(await wake.wait(keepaliveMs, signal))) {
          if (signal.aborted) return
          if (!written && queue.size === 0) {
            if (Date.now() >= endsAt) return
            yield KEEPALIVE_TEXT
          }
        }
      }
    } finally {
      unwatch()
      offBus()
    }
  }

  /** The owner of a thread that waits for its Mac. */
  async function heldOwner({ runner }: HeldCreate): Promise<ThreadOwner> {
    const name = await readRunnerName(db, runner)
    return {
      runner,
      ...(name === null ? {} : { name }),
      open: line.isOpen(runner),
      heardAt: null,
    }
  }

  /**
   * The summary of a thread that waits for its Mac (protocol 5.28): what
   * its `thread.create` says. It has no log yet.
   */
  async function heldSummary(create: HeldCreate): Promise<ThreadSummary> {
    const { command, runner, at } = create
    const waiting = await countWaiting(db, [{ thread: command.thread, runner }])
    return {
      id: command.thread,
      runner,
      ...(command.title === undefined ? {} : { title: command.title }),
      state: "idle",
      needsYou: false,
      place: command.place,
      provider: command.provider,
      model: command.model,
      ...(command.parent === undefined ? {} : { parent: command.parent }),
      firstAt: null,
      lastAt: at,
      seq: 0,
      archived: false,
      owner: await heldOwner(create),
      mailboxWaiting: waiting.get(command.thread) ?? 0,
    }
  }

  /**
   * The frames of a thread whose `thread.create` waits in the mailbox
   * (protocol 5.28): the state with the mailbox, then `live`. Once the copy
   * is there, the stream goes on as the one of a copy. It ends when the
   * owner takes the command back.
   */
  async function* heldFrames(
    signal: AbortSignal,
    close: () => void,
    start: Parameters<typeof threadFrames>[2],
  ): AsyncGenerator<string, void> {
    const { thread } = start
    const endsAt = Date.now() + maxAgeMs()
    const wake = createWake()
    const offBus = bus.onThread(thread, () => wake.wake())
    // The line writes no copy, and no thread wakes when it opens.
    const offLine = bus.onLine(() => wake.wake())
    let session: string | null = null
    let copyBy: number | null = null
    try {
      yield sseText("clock", { type: "clock", now: Date.now() })
      for (;;) {
        if (signal.aborted) return
        // The mailbox first: the copy of a command that left it since is
        // then in the second read.
        const create = await readHeldCreate(db, thread)
        const row = await readCopyRow(db, thread)
        if (row !== null) break
        if (create === null) {
          copyBy ??= Date.now() + NEW_COPY_WAIT_MS
          if (Date.now() >= copyBy) return
        } else {
          copyBy = null
          const state: ThreadState = {
            state: "idle",
            can: HELD_CAN,
            options: [],
            queued: [],
            owner: await heldOwner(create),
            copy: null,
            mailbox: [...(await readThreadMailbox(db, create.runner, thread))],
          }
          const text = JSON.stringify(state)
          if (text !== session) {
            const first = session === null
            session = text
            yield sseText("session", { ...state, type: "session" })
            if (first) yield liveText()
          }
        }
        const wait = copyBy === null ? keepaliveMs : copyBy - Date.now()
        if (!(await wake.wait(Math.min(wait, keepaliveMs), signal))) {
          if (signal.aborted) return
          if (Date.now() >= endsAt) return
          yield KEEPALIVE_TEXT
        }
      }
    } finally {
      offBus()
      offLine()
    }
    // The reader holds a state and `live` of a thread with no log.
    yield resetText()
    yield* threadFrames(signal, close, start)
  }

  /**
   * A history page (protocol 5.14): whole turns back from `before`, at
   * most `turns` of them, that stop at a turn start once they pass
   * 1,000,000 bytes. The page holds the entry of `before`.
   */
  async function history(
    thread: string,
    before: LogCursor | null,
    turns: number,
  ): Promise<Response> {
    const row = await readCopyRow(db, thread)
    if (row === null || row.copy.goneAt !== null) return threadUnknown()
    const log = row.copy.logId
    if (before !== null && before.log !== log) {
      return problem(
        400,
        "cursor_invalid",
        "The cursor is of another log of this thread.",
      )
    }
    const to = Math.min(before?.seq ?? row.copy.seq, row.copy.seq)
    if (to < 1) {
      return Response.json(
        { entries: [], before: null, turns: 0 },
        { headers: noStoreHeaders },
      )
    }
    const { starts, earlier } = await readTurnStarts(db, thread, to + 1, turns)
    // From the newest turn back: the page stops at the first turn start
    // where it passes the bytes, and holds at least one.
    let oldest = starts.length
    let bytes = 0
    let end = to
    for (let index = starts.length - 1; index >= 0; index -= 1) {
      const startSeq = starts[index] ?? 1
      bytes += await readRangeBytes(db, thread, startSeq, end)
      end = startSeq - 1
      oldest = index
      if (bytes > MAX_BATCH_BYTES) break
    }
    // No turn start before the cursor, or the oldest turn of the log: the
    // page reaches `seq` 1, with the entries before the first turn.
    const first = starts[oldest]
    const reachesStart = first === undefined || (oldest === 0 && earlier === 0)
    const from = reachesStart ? 1 : first
    const entries = await readEntryRange(db, thread, from, to)
    return Response.json(
      {
        entries,
        before: from > 1 ? formatCursor({ log, seq: from - 1 }) : null,
        turns: reachesStart ? 0 : earlier + oldest,
      },
      { headers: noStoreHeaders },
    )
  }

  /**
   * `PUT /v1/threads/:thread/seen` (protocol 5.16): the larger mark wins. A
   * mark of a client of the hub goes no further than the copy. A raise goes
   * to the runner on the line, and to the list streams.
   */
  async function seen(request: Request, thread: string): Promise<Response> {
    let body: unknown
    try {
      body = await readBody(request, SEEN_BODY_MAX_BYTES)
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) {
        return problem(400, "body_invalid", "The body is not JSON.")
      }
      throw error
    }
    const parsed = seenBodySchema.safeParse(body)
    if (!parsed.success) {
      return problem(
        400,
        "body_invalid",
        "The body must be { seq }, a whole number from 0.",
      )
    }
    const held = await raiseSeen(db, thread, parsed.data.seq)
    if (held === null) return threadUnknown()
    // Only the write that raised the mark sends it. A read of the mark
    // before the write lets two writes at once both send it.
    if (held.raised) {
      line.sendSeen(thread, held.seq)
      bus.publish(thread)
    }
    return Response.json({ seq: held.seq }, { headers: noStoreHeaders })
  }

  return [
    {
      method: "GET",
      path: "/v1/threads",
      handler: async (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const { url } = context
        const archived = readArchived(url.searchParams.get("archived"))
        if (archived === null) {
          return problem(
            400,
            "query_invalid",
            "archived must be exclude or only.",
          )
        }
        const afterText = url.searchParams.get("after")
        const after = afterText === null ? null : parseListKey(afterText)
        if (afterText !== null && after === null) {
          return problem(
            400,
            "cursor_invalid",
            "The cursor is not one of this list.",
          )
        }
        const rows = await readCopyPage(db, {
          archived: archived === "only",
          after,
          limit: COPY_LIST_PAGE + 1,
        })
        const page = rows.slice(0, COPY_LIST_PAGE)
        const last = page.at(-1)
        const next =
          rows.length > COPY_LIST_PAGE && last !== undefined
            ? formatListKey(listKeyOf(last))
            : null
        // The host threads come once, on the first page of the default
        // list: they are never archived, and the cursor pages the copies.
        const [copies, hostRead] = await Promise.all([
          summariesOf(page),
          wantsHostThreads(url.searchParams) &&
          archived !== "only" &&
          after === null
            ? host.read().catch((error: unknown) => {
                // The copies still come: a failed read of the host leaves
                // out the host threads and profile waits, and the list
                // stream sends them.
                console.error(`The host threads of the list: ${String(error)}`)
                return null
              })
            : null,
        ])
        return Response.json(
          {
            threads: [...copies, ...(hostRead?.threads ?? [])],
            next,
            // The host's profile waits (hub copy spec 5.14). A page with no
            // host read leaves them out, so the reader keeps its own.
            ...(hostRead === null ? {} : { profiles: hostRead.profiles }),
          },
          { headers: noStoreHeaders },
        )
      },
    },
    {
      method: "GET",
      path: "/v1/threads/events",
      handler: (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const archived = readArchived(context.url.searchParams.get("archived"))
        if (archived === null) {
          return problem(
            400,
            "query_invalid",
            "archived must be exclude or only.",
          )
        }
        const text = streamCursorOf(context)
        const cursor = text === null ? null : readWhole(text)
        if (text !== null && cursor === null) {
          return problem(
            400,
            "cursor_invalid",
            "The cursor is not one of this list.",
          )
        }
        return open(context, held, "copy list stream", (signal) =>
          listFrames(signal, {
            cursor,
            archived,
            host: wantsHostThreads(context.url.searchParams),
          }),
        )
      },
    },
    {
      method: "GET",
      path: "/v1/threads/:thread/events",
      handler: async (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const thread = context.params.thread ?? ""
        if (!uuidPattern.test(thread)) return threadUnknown()
        const text = streamCursorOf(context)
        const cursor = text === null ? null : parseLogCursor(text)
        if (
          text !== null &&
          (cursor === null || !Number.isSafeInteger(cursor.seq))
        ) {
          return problem(
            400,
            "cursor_invalid",
            "The cursor is not one of a log.",
          )
        }
        const tailText = context.url.searchParams.get("tail")
        const tail =
          tailText === null ? null : readCapped(tailText, COPY_TAIL_MAX)
        if (tailText !== null && tail === null) {
          return problem(
            400,
            "query_invalid",
            "tail must be a whole number from 0.",
          )
        }
        const row = await readCopyRow(db, thread)
        if (row !== null && row.copy.goneAt !== null) return threadUnknown()
        if (row === null && (await readHeldCreate(db, thread)) === null) {
          return threadUnknown()
        }
        const frames = row === null ? heldFrames : threadFrames
        return open(context, held, "copy thread stream", (signal, close) =>
          frames(signal, close, {
            thread,
            cursor,
            tail,
            onChange:
              context.request.headers.get(COMMANDS_HEADER) ===
              COMMANDS_ON_CHANGE,
          }),
        )
      },
    },
    {
      // One summary (protocol 5.28): a page that opens a thread by its id
      // finds it past the first page of the list, and before its Mac made it.
      method: "GET",
      path: "/v1/threads/:thread",
      handler: async (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const thread = context.params.thread ?? ""
        if (!uuidPattern.test(thread)) return threadUnknown()
        const create = await readHeldCreate(db, thread)
        const row = await readCopyRow(db, thread)
        if (row !== null) {
          if (row.copy.goneAt !== null) return threadUnknown()
          const [summary] = await summariesOf([row])
          return json({ thread: summary }, { headers: noStoreHeaders })
        }
        if (create === null) return threadUnknown()
        return json(
          { thread: await heldSummary(create) },
          { headers: noStoreHeaders },
        )
      },
    },
    {
      method: "GET",
      path: "/v1/threads/:thread/history",
      handler: async (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const { params, url } = context
        const thread = params.thread ?? ""
        if (!uuidPattern.test(thread)) return threadUnknown()
        const beforeText = url.searchParams.get("before")
        const before = beforeText === null ? null : parseLogCursor(beforeText)
        if (
          beforeText !== null &&
          (before === null || !Number.isSafeInteger(before.seq))
        ) {
          return problem(
            400,
            "cursor_invalid",
            "The cursor is not one of a log.",
          )
        }
        const turnsText = url.searchParams.get("turns")
        const turns =
          turnsText === null ? HISTORY_TURNS_DEFAULT : readWhole(turnsText)
        if (turns === null || turns < 1 || turns > HISTORY_TURNS_MAX) {
          return problem(
            400,
            "query_invalid",
            `turns must be a whole number from 1 to ${HISTORY_TURNS_MAX}.`,
          )
        }
        return history(thread, before, turns)
      },
    },
    {
      // The own folder of a thread with no folder: the hub asks its runner
      // (no-folder threads spec 4.3).
      method: "GET",
      path: "/v1/threads/:thread/home",
      handler: async (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const thread = context.params.thread ?? ""
        if (!uuidPattern.test(thread)) return threadUnknown()
        const row = await readCopyRow(db, thread)
        if (row === null || row.copy.goneAt !== null) return threadUnknown()
        return json(await line.askHome(thread))
      },
    },
    {
      method: "PUT",
      path: "/v1/threads/:thread/seen",
      handler: async (context) => {
        const refused = versionRefusal(context)
        if (refused !== null) return refused
        const { params, request } = context
        const thread = params.thread ?? ""
        if (!uuidPattern.test(thread)) return threadUnknown()
        return seen(request, thread)
      },
    },
  ]
}
