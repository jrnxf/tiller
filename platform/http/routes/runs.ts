import { z } from "zod"

import { AttachmentError, type Attachments } from "../../attachments/service"
import { chainTip, listChain } from "../../db/chains"
import { dismissHandoff, listOfferRuns } from "../../db/handoffs"
import { getModelPick, markPickOverridden } from "../../db/model-picks"
import { readModelRequest, type ModelRequestRow } from "../../db/model-requests"
import {
  countAllRunsByState,
  countRunsByState,
  createRunIn,
  getRun,
  getRunWithSteps,
  listAllRuns,
  listRetries,
  listRuns,
  type AllRunsCursor,
  type RunRecord,
  type TriggerKind,
  type StepRecord,
} from "../../db/runs"
import { inTransaction } from "../../db/transaction"
import {
  listAllMissedSlots,
  listMissedSlots,
  type MissedSlots,
} from "../../db/triggers"
import {
  efforts,
  pickRunModel,
  repositoryPattern,
  RunModelError,
  type Agent,
} from "../../define"
import { reminderOfRun } from "../../reminders/note"
import {
  RunRejectedError,
  type Executor,
  type SubmitInput,
} from "../../runs/executor"
import { failureClass, type FailureCause } from "../../runs/failure-cause"
import { buildFeed, emptyCounts, parseFeedFilter } from "../../runs/feed"
import { HANDOFF_OFFER_MS } from "../../runs/handoff-offer"
import { safeResultUrl } from "../../runs/result-url"
import { ManualStartError, manualInput } from "../../triggers/manual"
import { parseBody, positiveInteger, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"
import { toolOutputFormat } from "../tool-output"
import { attachmentHttpError, toApiAttachment } from "./run-attachments"
import { handoffOf, type RunExtras } from "./run-extras"

import type { AttachmentRecord } from "../../db/attachments"
import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type {
  AllRunsResponse,
  ApiFailedRequest,
  ApiFailureCause,
  ApiMissedSlots,
  ApiRun,
  ApiRunReminder,
  ApiStep,
  HandoffsResponse,
  RunDetailResponse,
  RunListResponse,
  RunResponse,
} from "../api-types"

// The most offers that GET /api/handoffs reads. Home shows 5 rows at most.
const OFFERS_LIMIT = 50

// The run number is an integer column.
const maxRunNumber = 2_147_483_647

/**
 * The model and the effort of a start, a follow-up or a retry body
 * (interactive session spec 5.6). The model is checked against the agent
 * with `runModelOf`.
 */
export const runModelFields = {
  model: z.string().min(1).max(200).optional(),
  effort: z.enum(efforts).optional(),
}

/**
 * The model of a new run (`pickRunModel`), with its errors as HTTP errors:
 * 400 for a model that the body named and the agent does not allow, 409 for
 * the model of the run before (`previous`) when the agent no longer allows
 * it.
 */
export function runModelOf(
  agent: Agent,
  requested: string | undefined,
  previous: string | null = null,
): string | null {
  try {
    return pickRunModel(agent, requested, previous)
  } catch (error) {
    throw runModelHttpError(error)
  }
}

/**
 * The HTTP error of a RunModelError: a 400 for a model of the body, a 409
 * for a model of an earlier run. Any other error stays as it is.
 */
export function runModelHttpError(error: unknown): unknown {
  if (!(error instanceof RunModelError)) return error
  return error.reason === "not_allowed"
    ? new HttpError(400, "bad_request", error.message)
    : new HttpError(409, "conflict", error.message)
}

const inputField = z.string()
const startBody = z.strictObject({
  agentId: z.string().min(1),
  input: inputField.optional(),
  // Uploads for the first message (interactive session spec 5.5).
  attachments: z.array(z.uuid()).optional(),
  // The repository of an agent with no fixed one, as "owner/name" (M4 6.15).
  repository: z.string().regex(repositoryPattern).optional(),
  // The run whose handoff button opened the form (M4 6.16). The new run
  // keeps it, and its prompt names that run.
  handoffFrom: z.uuid().optional(),
  ...runModelFields,
  // The router's pick that the form showed (model pick spec 6). The model
  // and the effort of the body win over it.
  modelPickId: z.uuid().optional(),
})

/** A cause with its status class, which the service computes. */
export function toApiCause(
  cause: FailureCause | null | undefined,
): ApiFailureCause | null {
  if (cause === null || cause === undefined) return null
  return { ...cause, class: failureClass(cause) }
}

/** The reminder that started a wake run, for its page (reminders spec 4.9). */
async function runReminder(
  db: Db,
  run: Pick<RunRecord, "trigger">,
): Promise<ApiRunReminder | null> {
  const found = await reminderOfRun(db, run)
  if (found === null) return null
  const { reminder, from } = found
  return {
    id: reminder.id,
    text: reminder.text,
    note: reminder.note,
    from:
      typeof from === "string" ? from : { runId: from.id, number: from.number },
  }
}

function toApiFailedRequest(
  row: ModelRequestRow | null,
): ApiFailedRequest | null {
  if (row === null) return null
  return { ...row, at: row.at.toISOString() }
}

export function toApiRun(run: RunRecord): ApiRun {
  // Named fields only. The session and the mapper state stay on the server.
  return {
    id: run.id,
    agentId: run.agentId,
    number: run.number,
    state: run.state,
    trigger: run.trigger,
    retryOf: run.retryOf,
    continues: run.continues,
    chain: run.chain,
    input: run.input,
    title: run.title,
    pool: run.pool,
    resultSentence: run.resultSentence,
    label: run.label,
    model: run.model,
    effort: run.effort,
    maxUsd: run.maxUsd,
    resultLevel: run.resultLevel,
    // Only a run that passed links its result. The model wrote the link, so
    // it is checked on each read too: old rows came from the events as-is.
    resultUrl: run.state === "succeeded" ? safeResultUrl(run.resultUrl) : null,
    // `createRunExtras` fills these for a list and for a detail.
    pullRequest: null,
    handoff: null,
    handoffFrom: run.handoffFrom,
    // `createRunExtras` fills this for a list and for a detail.
    modelPick: null,
    workspace: null,
    attachments: [],
    failedStep: run.failedStep,
    failureMessage: run.failureMessage,
    failureKind: run.failureKind,
    failureDetail: run.failureDetail,
    failureCause: toApiCause(run.failureCause),
    // `createRunExtras` fills this for a list and for a detail.
    hold: null,
    costUsd: run.costUsd,
    tokens: { ...run.tokens },
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    endedAt: run.endedAt?.toISOString() ?? null,
  }
}

export function toApiMissed(entry: MissedSlots): ApiMissedSlots {
  return {
    id: entry.id,
    agentId: entry.agentId,
    cause: entry.cause,
    from: entry.from.toISOString(),
    to: entry.to.toISOString(),
    slotCount: entry.slotCount,
    firstSlot: entry.firstSlot,
    lastSlot: entry.lastSlot,
  }
}

function toApiStep(step: StepRecord, agent: Agent | undefined): ApiStep {
  return {
    step: step.step,
    kind: step.kind,
    status: step.status,
    toolName: step.toolName,
    toolUseId: step.toolUseId,
    parentToolUseId: step.parentToolUseId,
    output:
      step.kind === "tool"
        ? toolOutputFormat(agent, step.toolName ?? "")
        : null,
    durationMs: step.durationMs,
    tokens: step.tokens && { ...step.tokens },
    costUsd: step.costUsd,
  }
}

export const triggerKinds: readonly TriggerKind[] = [
  "schedule",
  "webhook",
  "manual",
  "retry",
  "ticket",
  "followup",
  "reminder",
  "finding",
]

// The cursor is `<ms>_<run id>`: the time and the id of the last run of the
// page before.
function parseCursor(value: string | null): AllRunsCursor | undefined {
  if (value === null) return undefined
  const match = /^(\d{1,15})_([0-9a-f-]{36})$/i.exec(value)
  if (match === null || !uuidPattern.test(match[2] ?? "")) {
    throw new HttpError(
      400,
      "bad_request",
      'The query "before" is not a cursor of this list.',
    )
  }
  return { ms: Number(match[1]), id: match[2] ?? "" }
}

function parseFilterQuery(url: URL) {
  const filter = parseFeedFilter(url.searchParams.get("filter"))
  if (filter === null) {
    throw new HttpError(
      400,
      "bad_request",
      'The query "filter" must be all, queued, running, waiting, succeeded, failed, cancelled or missed.',
    )
  }
  return filter
}

export function runRoutes(deps: {
  registry: Registry
  db: Db
  executor: Executor
  /** Adds the result link and the workspace of each run. */
  runExtras: RunExtras
  /**
   * The claim of the uploads that a start names. With none, a start that
   * names one is refused.
   */
  attachments?: Pick<Attachments, "claimIn">
}): Route[] {
  // A start that names uploads claims them in the transaction of its run
  // (spec 5.5). A refused claim rolls the run back, and nothing queues.
  async function submit(
    input: Pick<
      SubmitInput,
      | "agentId"
      | "input"
      | "model"
      | "effort"
      | "repository"
      | "handoffFrom"
      | "modelPickId"
    >,
    ids: readonly string[],
  ): Promise<{ run: RunRecord; claimed: AttachmentRecord[] }> {
    if (ids.length === 0) {
      const run = await deps.executor.submit({
        ...input,
        trigger: { kind: "manual" },
      })
      return { run, claimed: [] }
    }
    const { attachments } = deps
    if (attachments === undefined) {
      throw new HttpError(
        400,
        "bad_request",
        "This service takes no attachments.",
      )
    }
    let claimed: AttachmentRecord[] = []
    const run = await deps.executor.submitWith(input, (prepared) =>
      inTransaction(deps.db, async (client) => {
        const created = await createRunIn(client, {
          ...prepared,
          trigger: { kind: "manual" },
        })
        claimed = await attachments.claimIn(client, ids, {
          run: created,
          steerId: null,
        })
        return created
      }),
    )
    if (run === null) throw new Error("The start stored no run.")
    return { run, claimed }
  }

  async function start(body: z.infer<typeof startBody>): Promise<Response> {
    const { agentId, input } = body
    const entry = deps.registry.get(agentId)
    if (entry === undefined) {
      throw new HttpError(404, "not_found", `No agent with id "${agentId}".`)
    }
    // The request is well formed, but this agent cannot take a run yet.
    if (entry.kind !== "agent") {
      throw new HttpError(
        409,
        "conflict",
        `The agent "${agentId}" is a placeholder and cannot run yet.`,
      )
    }
    let text: string | undefined
    try {
      text = manualInput(entry, input)
    } catch (error) {
      if (error instanceof ManualStartError) {
        throw new HttpError(400, "bad_request", error.message)
      }
      throw error
    }
    const model = runModelOf(entry, body.model)
    const pick =
      body.modelPickId === undefined
        ? undefined
        : await getModelPick(deps.db, body.modelPickId)
    if (body.modelPickId !== undefined && pick?.agentId !== agentId) {
      throw new HttpError(
        400,
        "bad_request",
        `The agent "${agentId}" has no model pick ${body.modelPickId}.`,
      )
    }
    // A run names a source run only when that run offers a handoff to this
    // agent now, so no start can claim a suggestion that no run made.
    if (body.handoffFrom !== undefined) {
      const source = await getRun(deps.db, body.handoffFrom)
      const offer = source && handoffOf(source, deps.registry)
      if (!offer || offer.agentId !== agentId) {
        throw new HttpError(
          409,
          "conflict",
          `The run ${body.handoffFrom} offers no handoff to the agent "${agentId}".`,
        )
      }
      // The prompt of the new run names the source run, so the new run must
      // work on the repository that the source run named. A refusal here is
      // about the source run, not the task, so it is a 409: the start form
      // shows it below the form, not at the task.
      if (
        offer.repository !== null &&
        body.repository?.toLowerCase() !== offer.repository.toLowerCase()
      ) {
        throw new HttpError(
          409,
          "conflict",
          `The run ${body.handoffFrom} offers a handoff for the repository ${offer.repository}, not for ${body.repository ?? "no repository"}.`,
        )
      }
    }
    try {
      const { run, claimed } = await submit(
        {
          agentId,
          input: text,
          ...(model === null ? {} : { model }),
          ...(body.effort === undefined ? {} : { effort: body.effort }),
          ...(body.repository === undefined
            ? {}
            : { repository: body.repository }),
          ...(body.handoffFrom === undefined
            ? {}
            : { handoffFrom: body.handoffFrom }),
          ...(pick === undefined ? {} : { modelPickId: pick.id }),
        },
        body.attachments ?? [],
      )
      // The owner changed the pick before the start (model pick spec 6).
      if (
        pick !== undefined &&
        !pick.overridden &&
        (run.model !== pick.model || run.effort !== pick.effort)
      ) {
        await markPickOverridden(deps.db, pick.id)
      }
      const created: RunResponse = {
        run: { ...toApiRun(run), attachments: claimed.map(toApiAttachment) },
      }
      return json(created, { status: 201 })
    } catch (error) {
      if (error instanceof AttachmentError) throw attachmentHttpError(error)
      // The agent changed after the check of runModelOf.
      if (error instanceof RunModelError) throw runModelHttpError(error)
      // The registry check above makes this a race at most.
      if (error instanceof RunRejectedError) {
        if (error.reason === "no_repository") {
          throw new HttpError(400, "bad_request", error.message)
        }
        const later =
          error.reason === "closed" || error.reason === "unavailable"
        throw new HttpError(
          error.reason === "unknown_agent" ? 404 : later ? 503 : 409,
          error.reason === "unknown_agent"
            ? "not_found"
            : later
              ? "unavailable"
              : "conflict",
          error.message,
        )
      }
      throw error
    }
  }

  return [
    {
      method: "POST",
      path: "/api/runs",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ request }) => {
        return start(parseBody(startBody, await readBody(request)))
      },
    },
    {
      method: "GET",
      path: "/api/runs",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ url }) => {
        const limit = positiveInteger(
          "limit",
          url.searchParams.get("limit"),
          200,
        )
        const before = parseCursor(url.searchParams.get("before"))
        const filter = parseFilterQuery(url)
        const agentId = url.searchParams.get("agent") ?? undefined
        if (agentId !== undefined && deps.registry.get(agentId) === undefined) {
          throw new HttpError(
            404,
            "not_found",
            `No agent with id "${agentId}".`,
          )
        }
        const triggerQuery = url.searchParams.get("trigger")
        const trigger =
          triggerQuery === null
            ? undefined
            : triggerKinds.find((kind) => kind === triggerQuery)
        if (triggerQuery !== null && trigger === undefined) {
          throw new HttpError(
            400,
            "bad_request",
            'The query "trigger" must be schedule, webhook, manual, retry or ticket.',
          )
        }
        const page = await listAllRuns(deps.db, {
          agentId,
          trigger,
          limit,
          before,
        })
        // A missed slot is a slot of a schedule, so another trigger hides it.
        const allMissed =
          trigger === undefined || trigger === "schedule"
            ? (await listAllMissedSlots(deps.db, agentId)).map(toApiMissed)
            : []
        const missed = before === undefined ? allMissed : []
        const runs = await deps.runExtras(page.runs)
        const states = await countAllRunsByState(deps.db, { agentId, trigger })
        const counts = {
          ...emptyCounts(),
          ...states,
          all: Object.values(states).reduce((sum, n) => sum + n, 0),
          missed: allMissed.length,
        }
        const feed = buildFeed({
          runs,
          missed,
          filter,
          counts,
          queuedReasonOf: (id) => deps.executor.holdReason(id),
        })
        const body: AllRunsResponse = {
          runs,
          nextCursor: page.nextCursor
            ? `${page.nextCursor.ms}_${page.nextCursor.id}`
            : null,
          missed,
          feed: feed.entries,
          counts: feed.counts,
        }
        return json(body)
      },
    },
    {
      // The open handoff offers for "Waiting for you" on Home (findings
      // spec 5.9). An offer whose target cannot take it now shows no button,
      // so it is left out too.
      method: "GET",
      path: "/api/handoffs",
      handler: async () => {
        const rows = await listOfferRuns(deps.db, {
          since: new Date(Date.now() - HANDOFF_OFFER_MS),
          limit: OFFERS_LIMIT,
        })
        const runs = await deps.runExtras(rows)
        const body: HandoffsResponse = {
          runs: runs.filter((run) => run.handoff?.state === "open"),
        }
        return json(body)
      },
    },
    {
      // "Dismiss" of a handoff offer (findings spec 5.9). The run page still
      // shows the button, so the owner can take it later.
      method: "POST",
      path: "/api/runs/:id/handoff/dismiss",
      handler: async ({ params }) => {
        const id = params.id ?? ""
        const found = uuidPattern.test(id) ? await getRun(deps.db, id) : null
        if (found === null) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        const dismissed = await dismissHandoff(deps.db, id)
        if (dismissed === null) {
          throw new HttpError(
            409,
            "conflict",
            `The run ${id} offers no handoff.`,
          )
        }
        const [run] = await deps.runExtras([dismissed])
        const body: RunResponse = { run: run ?? toApiRun(dismissed) }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/runs/:id",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ params }) => {
        const id = params.id ?? ""
        const found = uuidPattern.test(id)
          ? await getRunWithSteps(deps.db, id)
          : null
        if (found === null) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        const reminder = runReminder(deps.db, found.run)
        const [run] = await deps.runExtras([found.run])
        const body: RunDetailResponse = {
          run: run ?? toApiRun(found.run),
          steps: found.steps.map((step) =>
            toApiStep(step, deps.registry.getAgent(found.run.agentId)),
          ),
          retries: await listRetries(deps.db, id),
          chain: (await listChain(deps.db, found.run.chain)).map((entry) => ({
            ...entry,
            createdAt: entry.createdAt.toISOString(),
          })),
          tip: await chainTip(deps.db, found.run.chain),
          reminder: await reminder,
          failedRequest:
            found.run.failureCause?.requestId == null
              ? null
              : toApiFailedRequest(
                  await readModelRequest(
                    deps.db,
                    found.run.failureCause.requestId,
                  ),
                ),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/agents/:id/runs",
      handler: async ({ params, url }) => {
        const id = params.id ?? ""
        if (deps.registry.get(id) === undefined) {
          throw new HttpError(404, "not_found", `No agent with id "${id}".`)
        }
        const limit = positiveInteger(
          "limit",
          url.searchParams.get("limit"),
          200,
        )
        const before = positiveInteger(
          "before",
          url.searchParams.get("before"),
          maxRunNumber,
        )
        const filter = parseFilterQuery(url)
        const page = await listRuns(deps.db, id, { limit, before })
        const allMissed = (await listMissedSlots(deps.db, id)).map(toApiMissed)
        // The missed entries show on the first page only.
        const missed = before === undefined ? allMissed : []
        const runs = await deps.runExtras(page.runs)
        // The counts cover all runs of the agent, not this page.
        const states = await countRunsByState(deps.db, id)
        const counts = {
          ...emptyCounts(),
          ...states,
          all: Object.values(states).reduce((sum, n) => sum + n, 0),
          missed: allMissed.length,
        }
        const feed = buildFeed({
          runs,
          missed,
          filter,
          counts,
          queuedReasonOf: (id) => deps.executor.holdReason(id),
        })
        const body: RunListResponse = {
          runs,
          nextCursor: page.nextCursor,
          missed,
          feed: feed.entries,
          counts: feed.counts,
        }
        return json(body)
      },
    },
  ]
}
