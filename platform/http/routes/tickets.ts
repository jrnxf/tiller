// The ticket loop routes (ticket loop spec 5.1, 5.3, 5.4, 8): the lists, the
// owner's retry or release of a claim, and the blocker cards. The console uses
// them with the guards of every route: Host, Origin and Content-Type, in
// guards.ts. The four routes of section 8, marked `acceptsTicketToken`, also
// take the bearer token of the external status app.

import { z } from "zod"

import { getModelPicks, type StoredModelPick } from "../../db/model-picks"
import { listRunsById, type RunRecord } from "../../db/runs"
import {
  answerTicketCard,
  answerTicketList,
  listTicketCards,
  listTicketClaims,
  listRecentClosedLists,
  listTicketLists,
  listTicketRuns,
  pauseTicket,
  releasedBlockers,
  ticketCardRepository,
  ticketListRepository,
  type TicketCard,
  type TicketClaim,
  type TicketItem,
  type TicketList,
  type TicketKey,
  type TicketRun,
} from "../../db/tickets"
import { getWorkspaces, type RunWorkspace } from "../../db/workspaces"
import { efforts, runModels, type Agent, type Effort } from "../../define"
import { opensPullRequestWithoutCard } from "../../define/triggers"
import { stepUp } from "../../model-pick/step-up"
import { ticketAgentOf, type Registry } from "../../registry"
import { continueCause } from "../../runs/continue"
import { ticketBranch } from "../../tickets/claim-moves"
import { cardAnswerNotice, listAnswerNotice } from "../../tickets/notices"
import { proposeTicketList, TicketReadError } from "../../tickets/propose"
import {
  continueRefusalOf,
  MAX_RETRY_CAP_FACTOR,
  releaseTicket,
  retryTicket,
  RetryReadError,
  type ClaimAnswerOutcome,
} from "../../tickets/retry"
import { parseBody, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"
import { runModelFields, runModelOf } from "./runs"

import type { Db } from "../../db/pool"
import type { PickModel } from "../../model-pick/router"
import type { Notification, NotificationChannel } from "../../notify/channel"
import type { Executor } from "../../runs/executor"
import type { LimitName } from "../../runs/failure-cause"
import type { TicketReader } from "../../tickets/github"
import type {
  ApiFailedAttempt,
  AnswerTicketCardResponse,
  AnswerTicketListResponse,
  ApiTicket,
  PauseTicketResponse,
  ApiTicketCard,
  ApiTicketClaim,
  ApiTicketList,
  ProposeTicketListResponse,
  TicketCardsResponse,
  TicketClaimResponse,
  TicketListsResponse,
} from "../api-types"

const issueNumber = z.number().int().min(1)

const proposeBody = z.strictObject({
  repository: z.string(),
  specIssue: issueNumber,
  issues: z.array(issueNumber),
})

const answerBody = z
  .strictObject({
    answer: z.enum(["approve", "deny"]),
    version: z.number().int().min(1),
    note: z.string().max(2000).optional(),
    issues: z.array(issueNumber).max(500).optional(),
    // The owner's changed picks, by issue number (model pick spec 6).
    picks: z
      .record(
        z.string().regex(/^[1-9][0-9]{0,9}$/),
        z.strictObject({
          model: z.string().min(1).max(200),
          effort: z.enum(efforts),
        }),
      )
      .optional(),
  })
  .refine((body) => body.answer === "approve" || !body.issues, {
    message: "only an approval names its tickets",
    path: ["issues"],
  })
  .refine((body) => body.answer === "approve" || !body.picks, {
    message: "only an approval names picks",
    path: ["picks"],
  })

const claimBody = z.strictObject({
  repository: z.string().min(1).max(200),
  issue: issueNumber,
  attempt: z.number().int().min(1),
})

// A retry may name the model and the effort of its attempt (model pick
// spec 7), the spend cap of its new run (retry from a workspace spec 3.4),
// and whether it continues the failed attempt (retry from a workspace spec
// 4.1). `retryTicket` checks the cap against the cap of the agent.
const retryBody = claimBody.extend({
  ...runModelFields,
  maxUsd: z.number().positive().optional(),
  from: z.enum(["continue", "fresh"]).optional(),
})

const cardAnswerBody = z.strictObject({
  answer: z.enum(["release", "cancel"]),
  version: z.number().int().min(1),
  note: z.string().max(2000).optional(),
})

const pauseBody = z.strictObject({ paused: z.boolean() })

const pauseRefusals = {
  not_approved: "The list is not approved, so its tickets cannot pause.",
  cancelled: "The ticket is left out of the list.",
  stopped: "The ticket stopped, as it changed since approval.",
  claimed:
    "The ticket has a claim already. A pause holds only before the claim.",
} as const

const listStates = ["pending", "approved", "denied", "closed"] as const
const cardStates = ["pending", "answered", "closed"] as const

// The longest summary of a ticket, in characters.
const summaryLength = 280

/**
 * The first paragraph of a pinned body, for the open row of the card: the
 * first block of text that is not a heading, a comment or a rule. A long one
 * ends at a word with an ellipsis.
 */
export function ticketSummary(body: string): string {
  const paragraph =
    body
      .replace(/<!--[\s\S]*?-->/g, "")
      .split(/\n\s*\n/)
      .map((block) =>
        block
          .split("\n")
          .filter((line) => !/^\s*(#{1,6}\s|[-*_]{3,}\s*$)/.test(line))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find((block) => block !== "") ?? ""
  if (paragraph.length <= summaryLength) return paragraph
  const cut = paragraph.slice(0, summaryLength - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > summaryLength / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, "")}…`
}

// A ticket key for the runs. GitHub names a repository without case.
const runKey = (repository: string, issueNumber: number) =>
  `${repository.toLowerCase()}#${issueNumber}`

/** The runs of each ticket, keyed by `runKey`. */
async function runsByTicket(
  db: Db,
  tickets: readonly TicketKey[],
): Promise<Map<string, TicketRun[]>> {
  const byKey = new Map<string, TicketRun[]>()
  for (const run of await listTicketRuns(db, tickets)) {
    const key = runKey(run.repository, run.issueNumber)
    byKey.set(key, [...(byKey.get(key) ?? []), run])
  }
  return byKey
}

/**
 * A claim with its attempts. Each attempt made one run, so the last
 * `attempt` runs of the ticket are its attempts.
 */
export function toApiTicketClaim(
  claim: TicketClaim,
  runs: readonly TicketRun[] = [],
  agent?: Agent,
  last?: LastRun,
): ApiTicketClaim {
  const attempts = runs.slice(-claim.attempt)
  const first = claim.attempt - attempts.length + 1
  return {
    repository: claim.repository,
    issue: claim.issueNumber,
    state: claim.state,
    attempt: claim.attempt,
    runId: claim.runId,
    reason: claim.reason,
    prUrl: claim.prUrl,
    checks: claim.state === "pr_open" ? claim.prChecks : null,
    updatedAt: claim.updatedAt.toISOString(),
    attempts: attempts.map((run, index) => ({
      attempt: first + index,
      branch: ticketBranch(run.agentId, claim.issueNumber, first + index),
      run: {
        id: run.id,
        agentId: run.agentId,
        number: run.number,
        state: run.state,
        model: run.model,
        effort: run.effort,
        startedAt: run.startedAt?.toISOString() ?? null,
        endedAt: run.endedAt?.toISOString() ?? null,
      },
    })),
    stepUp: claimStepUp(claim, attempts.at(-1), agent),
    failed:
      claim.state === "needs_human" && last?.run.id === claim.runId
        ? failedAttempt(claim, last, agent)
        : null,
  }
}

/** The run of the current attempt of a claim, with its workspace row. */
type LastRun = { run: RunRecord; workspace: RunWorkspace | null }

const memoryLimits: readonly LimitName[] = [
  "run_memory",
  "sandbox_memory",
  "host_memory",
  "pool_memory",
]

const mib = 1024 * 1024

// The facts of the last attempt for the retry row of the card (retry from a
// workspace spec 5). The numbers come from the limit record of the failure
// first, then the run and the workspace rows.
function failedAttempt(
  claim: TicketClaim,
  { run, workspace }: LastRun,
  agent: Agent | undefined,
): ApiFailedAttempt {
  const cause = continueCause(run, workspace?.memory ?? null)
  const held = run.failureCause?.limits.find((limit) => limit.held)
  const heldOf = (names: readonly LimitName[]) =>
    held !== undefined && names.includes(held.limit) ? held.max : null
  const agentUsd = agent?.limits.maxUsd
  const limitBytes = workspace?.memory?.limitBytes ?? null
  const refusal = continueRefusalOf(run, workspace, claim.repository)
  return {
    costUsd: run.costUsd,
    maxUsd: heldOf(["run_spend"]) ?? run.maxUsd ?? agentUsd ?? null,
    retryCap:
      agentUsd === undefined
        ? null
        : { min: agentUsd, max: agentUsd * MAX_RETRY_CAP_FACTOR },
    cause,
    memoryMb:
      cause !== "memory"
        ? null
        : (heldOf(memoryLimits) ??
          (limitBytes === null ? null : Math.round(limitBytes / mib))),
    keepUntil:
      refusal === "workspace_gone"
        ? null
        : (workspace?.keepUntil?.toISOString() ?? null),
    noContinue: refusal,
  }
}

/** The run and the workspace row of each claim at `needs_human`, by run id. */
async function lastRuns(
  db: Db,
  claims: readonly TicketClaim[],
): Promise<Map<string, LastRun>> {
  const ids = claims
    .filter((claim) => claim.state === "needs_human")
    .map((claim) => claim.runId)
  const [runs, workspaces] = await Promise.all([
    listRunsById(db, ids),
    getWorkspaces(db, ids),
  ])
  return new Map(
    runs.map((run) => [
      run.id,
      { run, workspace: workspaces.get(run.id) ?? null },
    ]),
  )
}

// The step-up that the retry button preselects (model pick spec 7), at
// `needs_human` only. A run with no model used the default of its agent,
// and one with no effort ran at medium, as claude sends medium when the SDK
// sends none.
function claimStepUp(
  claim: TicketClaim,
  last: TicketRun | undefined,
  agent: Agent | undefined,
): { model: string; effort: Effort } | null {
  if (claim.state !== "needs_human" || agent === undefined) return null
  return stepUp(
    agent,
    last?.model ?? runModels(agent)[0] ?? agent.model,
    last?.effort ?? "medium",
  )
}

function toApiTicketCard(card: TicketCard): ApiTicketCard {
  return {
    id: card.id,
    listId: card.listId,
    repository: card.repository,
    blocker: {
      repository: card.blocker.repository,
      number: card.blocker.number,
    },
    closeReason: card.closeReason,
    state: card.state,
    version: card.version,
    answer: card.answer,
    note: card.answerNote,
    answeredAt: card.answeredAt?.toISOString() ?? null,
    createdAt: card.createdAt.toISOString(),
    dependents: card.dependents,
  }
}

// The lists with the claim of each ticket. A claim is keyed by repository
// and issue, so a ticket shows its claim in each list that holds it.
async function withClaims(
  db: Db,
  registry: Pick<Registry, "agents">,
  lists: readonly TicketList[],
): Promise<ApiTicketList[]> {
  const repositories = [...new Set(lists.map((list) => list.repository))]
  const pickIds = lists.flatMap((list) =>
    list.items.flatMap((item) =>
      item.modelPickId === null ? [] : [item.modelPickId],
    ),
  )
  const [claims, runs, released, picks] = await Promise.all([
    listTicketClaims(db, repositories),
    runsByTicket(
      db,
      lists.flatMap((list) =>
        list.items.map((item) => ({
          repository: list.repository,
          issueNumber: item.issueNumber,
        })),
      ),
    ),
    releasedBlockers(
      db,
      lists.map((list) => list.id),
    ),
    getModelPicks(db, pickIds),
  ])
  const byKey = new Map(
    claims.map((claim) => [`${claim.repository}#${claim.issueNumber}`, claim]),
  )
  const last = await lastRuns(db, claims)
  return lists.map((list) =>
    toApiTicketList(
      list,
      (number) => byKey.get(`${list.repository}#${number}`),
      (number) => runs.get(runKey(list.repository, number)),
      released.get(list.id),
      ticketAgentOf(registry, list.repository)?.agent,
      picks,
      last,
    ),
  )
}

// The answer of a retry or a release, or its HttpError.
async function claimAnswer(
  db: Db,
  registry: Pick<Registry, "agents">,
  outcome: ClaimAnswerOutcome<object>,
): Promise<Response> {
  if (outcome.applied) {
    const { repository, issueNumber } = outcome.claim
    const [runs, last] = await Promise.all([
      runsByTicket(db, [{ repository, issueNumber }]),
      lastRuns(db, [outcome.claim]),
    ])
    const body: TicketClaimResponse = {
      claim: toApiTicketClaim(
        outcome.claim,
        runs.get(runKey(repository, issueNumber)),
        ticketAgentOf(registry, repository)?.agent,
        last.get(outcome.claim.runId),
      ),
    }
    return json(body)
  }
  if (outcome.reason === "bad_model" || outcome.reason === "bad_cap") {
    throw new HttpError(400, "bad_request", outcome.message)
  }
  // A continue that cannot run names its reason (retry from a workspace
  // spec 4.1).
  if (outcome.code !== undefined) {
    throw new HttpError(409, outcome.code, outcome.message)
  }
  throw new HttpError(
    outcome.reason === "not_found" ? 404 : 409,
    outcome.reason === "not_found" ? "not_found" : "conflict",
    outcome.message,
  )
}

// The pinned pick of a ticket, with the reason of the router (model pick
// spec 10). An item from before model picks has none.
function itemPick(
  item: TicketItem,
  picks: ReadonlyMap<string, StoredModelPick>,
): ApiTicket["pick"] {
  if (item.model === null || item.effort === null) return null
  const stored =
    item.modelPickId === null ? undefined : picks.get(item.modelPickId)
  return {
    model: item.model,
    effort: item.effort,
    reason: stored?.reason ?? null,
    fallback: stored?.fallback ?? false,
  }
}

export function toApiTicketList(
  list: TicketList,
  claimOf: (issueNumber: number) => TicketClaim | undefined = () => undefined,
  runsOf: (issueNumber: number) => TicketRun[] | undefined = () => undefined,
  released: ReadonlySet<string> = new Set(),
  agent?: Agent,
  picks: ReadonlyMap<string, StoredModelPick> = new Map(),
  last: ReadonlyMap<string, LastRun> = new Map(),
): ApiTicketList {
  return {
    id: list.id,
    repository: list.repository,
    agentId: agent?.id ?? null,
    specIssue: list.specIssue,
    proposedBy: list.proposedBy,
    state: list.state,
    version: list.version,
    note: list.answerNote,
    answeredAt: list.answeredAt?.toISOString() ?? null,
    createdAt: list.createdAt.toISOString(),
    closedAt: list.closedAt?.toISOString() ?? null,
    specClose:
      list.specClose === null &&
      list.specCloseNote === null &&
      list.specReadFailedAt === null
        ? null
        : {
            state: list.specClose,
            note: list.specCloseNote,
            closedAt: list.specClosedAt?.toISOString() ?? null,
            failure: list.specCloseFailure,
            readFailed: list.specReadFailedAt !== null,
          },
    tickets: list.items.map((item) => ({
      number: item.issueNumber,
      title: item.title,
      summary: ticketSummary(item.body),
      blockers: item.blockedBy.map((blocker) => ({
        repository: blocker.repository,
        number: blocker.number,
        released: released.has(blocker.nodeId),
      })),
      cancelledAt: item.cancelledAt?.toISOString() ?? null,
      stoppedAt: item.stoppedAt?.toISOString() ?? null,
      stopReason: item.stopReason,
      claim: (() => {
        const claim = claimOf(item.issueNumber)
        return claim
          ? toApiTicketClaim(
              claim,
              runsOf(item.issueNumber),
              agent,
              last.get(claim.runId),
            )
          : null
      })(),
      pick: itemPick(item, picks),
      pausedAt: item.pausedAt?.toISOString() ?? null,
      dispatch:
        item.checkedAt === null
          ? null
          : {
              reason: item.waitReason,
              checkedAt: item.checkedAt.toISOString(),
            },
    })),
  }
}

// The ticket API token may not start runs on a cleared repository: the
// service opens the pull request of such a run with no card, so the token
// would then open pull requests with no answer of the owner (ticket loop spec
// 5.5, 12.1). A deny or a cancel stays open to it, as it starts nothing.
function refuseTokenOnCleared(
  registry: Registry,
  repository: string,
  what: string,
) {
  const cleared = registry
    .agents()
    .some((agent) => opensPullRequestWithoutCard(agent.triggers, repository))
  if (cleared) {
    throw new HttpError(
      403,
      "forbidden",
      `The ticket API token cannot ${what} on ${repository}, because pull requests of its runs open with no card. The owner answers in the console.`,
    )
  }
}

export function ticketRoutes(deps: {
  db: Db
  registry: Registry
  executor: Pick<Executor, "submitWith">
  /** The GitHub read. With none, the GitHub App is not set up. */
  ticketReader?: TicketReader
  /**
   * True when the dispatcher closes specs. With false, the closed lists
   * leave out the ones whose spec close is not settled.
   */
  closesSpecs?: boolean
  /** The router of the picks at propose (model pick spec 6). */
  pickModel?: PickModel
  channel?: NotificationChannel
  log?: (message: string) => void
}): Route[] {
  const log = deps.log ?? ((message: string) => console.warn(message))
  // Not awaited: a slow push service must not hold the answer, which stands.
  const push = (notice: Notification) => {
    deps.channel?.send(notice).catch((error: unknown) => {
      log(
        `The push "${notice.title}" failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    })
  }
  return [
    {
      method: "GET",
      path: "/api/ticket-lists",
      acceptsTicketToken: true,
      handler: async ({ url }) => {
        const state = url.searchParams.get("state")
        if (
          state !== null &&
          !(listStates as readonly string[]).includes(state)
        ) {
          throw new HttpError(
            400,
            "bad_request",
            `The state must be one of ${listStates.join(", ")}.`,
          )
        }
        const recent = url.searchParams.get("recent")
        if (recent !== null && (recent !== "true" || state !== "closed")) {
          throw new HttpError(
            400,
            "bad_request",
            "recent takes only true, with state=closed.",
          )
        }
        const lists =
          recent === null
            ? await listTicketLists(deps.db, {
                state: (state ?? undefined) as TicketList["state"] | undefined,
              })
            : await listRecentClosedLists(deps.db, {
                unsettled: deps.closesSpecs === true,
              })
        const body: TicketListsResponse = {
          lists: await withClaims(deps.db, deps.registry, lists),
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/ticket-lists",
      // `tiller tickets propose` sends the runs token (sign-in spec 5.13). A
      // proposal is not an owner control: the list waits for the answer.
      acceptsRunsToken: true,
      handler: async ({ request }) => {
        const proposal = parseBody(proposeBody, await readBody(request))
        const reader = deps.ticketReader
        if (reader === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "The GitHub App is not set up, so the service cannot read the issues.",
          )
        }
        let result
        try {
          result = await proposeTicketList({ ...deps, reader }, proposal)
        } catch (error) {
          if (error instanceof TicketReadError) {
            throw new HttpError(502, "unavailable", error.message)
          }
          throw error
        }
        if (!result.proposed) {
          throw new HttpError(400, "bad_request", result.reasons.join(" "))
        }
        const [list] = await withClaims(deps.db, deps.registry, [result.list])
        if (!list) throw new Error("The list is gone.")
        const body: ProposeTicketListResponse = { list }
        return json(body, { status: 201 })
      },
    },
    {
      method: "POST",
      path: "/api/ticket-lists/:id/answer",
      acceptsTicketToken: true,
      handler: async ({ params, request, byTicketToken }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(
            404,
            "not_found",
            `No ticket list with id "${id}".`,
          )
        }
        const { picks, ...answer } = parseBody(
          answerBody,
          await readBody(request),
        )
        const checked: Record<number, { model: string; effort: Effort }> = {}
        if (answer.answer === "approve") {
          // The agent file can change between propose and answer. An approval
          // closes the open list, so a list that no agent can run must not.
          const repository = await ticketListRepository(deps.db, id)
          const found =
            repository === null
              ? undefined
              : ticketAgentOf(deps.registry, repository)
          if (byTicketToken && repository !== null) {
            refuseTokenOnCleared(deps.registry, repository, "approve a list")
          }
          if (repository !== null && found === undefined) {
            throw new HttpError(
              409,
              "conflict",
              `No agent has a tickets trigger that names ${repository} now, so the list cannot run.`,
            )
          }
          // Each pick must name a model that the agent allows (model pick
          // spec 6.3). The stored model is the one of runModels.
          for (const [issue, pick] of Object.entries(picks ?? {})) {
            if (found === undefined) break
            const model = runModelOf(found.agent, pick.model)
            if (model === null) continue
            checked[Number(issue)] = { model, effort: pick.effort }
          }
        }
        const result = await answerTicketList(deps.db, {
          listId: id,
          ...answer,
          ...(Object.keys(checked).length > 0 && { picks: checked }),
        })
        if (result.answered) {
          push(listAnswerNotice(result.list))
          const [list] = await withClaims(deps.db, deps.registry, [result.list])
          if (!list) throw new Error("The list is gone.")
          const body: AnswerTicketListResponse = { list }
          return json(body)
        }
        switch (result.reason) {
          case "invalid":
            throw new HttpError(400, "bad_request", result.message)
          case "not_found":
            throw new HttpError(
              404,
              "not_found",
              `No ticket list with id "${id}".`,
            )
          case "answered":
            throw new HttpError(
              409,
              "conflict",
              `The list is ${result.state} already, so it takes no answer.`,
            )
          case "changed":
            throw new HttpError(
              409,
              "conflict",
              `The list is at version ${result.version}, not ${answer.version}. Read it again before you answer.`,
            )
        }
      },
    },
    {
      // The owner only: the route takes no ticket API token (spec 5.2).
      method: "POST",
      path: "/api/ticket-lists/:id/tickets/:issue/pause",
      handler: async ({ params, request }) => {
        const id = params.id ?? ""
        const issue = Number(params.issue)
        if (!uuidPattern.test(id) || !issueNumber.safeParse(issue).success) {
          throw new HttpError(
            404,
            "not_found",
            `No ticket ${params.issue ?? ""} in a list with id "${id}".`,
          )
        }
        const { paused } = parseBody(pauseBody, await readBody(request))
        const result = await pauseTicket(deps.db, {
          listId: id,
          issueNumber: issue,
          paused,
        })
        if (!result.applied) {
          if (result.reason === "not_found") {
            throw new HttpError(
              404,
              "not_found",
              `No ticket #${issue} in a list with id "${id}".`,
            )
          }
          throw new HttpError(409, "conflict", pauseRefusals[result.reason])
        }
        const [list] = await withClaims(deps.db, deps.registry, [result.list])
        if (!list) throw new Error("The list is gone.")
        const body: PauseTicketResponse = { list }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/ticket-claims/retry",
      handler: async ({ request }) => {
        const key = parseBody(retryBody, await readBody(request))
        const reader = deps.ticketReader
        if (reader === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "The GitHub App is not set up, so the service cannot check the ticket.",
          )
        }
        try {
          return await claimAnswer(
            deps.db,
            deps.registry,
            await retryTicket(
              { ...deps, reader },
              {
                repository: key.repository,
                issueNumber: key.issue,
                attempt: key.attempt,
              },
              {
                ...(key.model !== undefined && { model: key.model }),
                ...(key.effort !== undefined && { effort: key.effort }),
                ...(key.maxUsd !== undefined && { maxUsd: key.maxUsd }),
                ...(key.from !== undefined && { from: key.from }),
              },
            ),
          )
        } catch (error) {
          if (error instanceof RetryReadError) {
            throw new HttpError(502, "unavailable", error.message)
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/api/ticket-claims/release",
      handler: async ({ request }) => {
        const key = parseBody(claimBody, await readBody(request))
        return claimAnswer(
          deps.db,
          deps.registry,
          await releaseTicket(deps.db, {
            repository: key.repository,
            issueNumber: key.issue,
            attempt: key.attempt,
          }),
        )
      },
    },
    {
      method: "GET",
      path: "/api/ticket-cards",
      acceptsTicketToken: true,
      handler: async ({ url }) => {
        const state = url.searchParams.get("state")
        if (
          state !== null &&
          !(cardStates as readonly string[]).includes(state)
        ) {
          throw new HttpError(
            400,
            "bad_request",
            `The state must be one of ${cardStates.join(", ")}.`,
          )
        }
        const cards = await listTicketCards(deps.db, {
          state: (state ?? undefined) as TicketCard["state"] | undefined,
        })
        const body: TicketCardsResponse = { cards: cards.map(toApiTicketCard) }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/ticket-cards/:id/answer",
      acceptsTicketToken: true,
      handler: async ({ params, request, byTicketToken }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(
            404,
            "not_found",
            `No ticket card with id "${id}".`,
          )
        }
        const answer = parseBody(cardAnswerBody, await readBody(request))
        if (byTicketToken && answer.answer === "release") {
          const repository = await ticketCardRepository(deps.db, id)
          if (repository !== null) {
            refuseTokenOnCleared(deps.registry, repository, "release a blocker")
          }
        }
        const result = await answerTicketCard(deps.db, {
          cardId: id,
          ...answer,
        })
        if (result.answered) {
          push(cardAnswerNotice(result.card))
          const body: AnswerTicketCardResponse = {
            card: toApiTicketCard(result.card),
          }
          return json(body)
        }
        switch (result.reason) {
          case "not_found":
            throw new HttpError(
              404,
              "not_found",
              `No ticket card with id "${id}".`,
            )
          case "answered":
            throw new HttpError(
              409,
              "conflict",
              `The card is ${result.state} already, so it takes no answer.`,
            )
          case "changed":
            throw new HttpError(
              409,
              "conflict",
              `The card is at version ${result.version}, not ${answer.version}. Read it again before you answer.`,
            )
        }
      },
    },
  ]
}
