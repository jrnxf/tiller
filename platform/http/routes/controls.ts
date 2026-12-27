import { z } from "zod"

import { AttachmentError, type Attachments } from "../../attachments/service"
import { ApprovalError, createApprovals } from "../../controls/approvals"
import { createCanceller, CancelError } from "../../controls/cancel"
import {
  ChatRefusedError,
  createFollowUps,
  FollowUpError,
} from "../../controls/follow-up"
import { createRetrier, RetryError } from "../../controls/retry"
import { createSteerer, SteerError } from "../../controls/steer"
import { readApprovalChanges, type ApprovalRecord } from "../../db/approvals"
import { RunRejectedError, type Executor } from "../../runs/executor"
import { parseBody, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"
import { attachmentHttpError } from "./run-attachments"
import { runModelFields, toApiRun } from "./runs"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { Sandbox } from "../../sandbox"
import type {
  AnswerApprovalResponse,
  ApiApproval,
  ApprovalChangesResponse,
  BudgetOverrideResponse,
  CancelRunResponse,
  FollowUpResponse,
  RemoveSteerResponse,
  RetryRunResponse,
  SendNowResponse,
  SteerRunResponse,
} from "../api-types"

const steerBody = z.strictObject({
  text: z.string(),
  // Uploads for the message (interactive session spec 5.5).
  attachments: z.array(z.uuid()).optional(),
})
const followUpBody = z.strictObject({
  text: z.string(),
  // Uploads for the first message of the follow-up (spec 5.5).
  attachments: z.array(z.uuid()).optional(),
  ...runModelFields,
})
const retryBody = z.strictObject({
  from: z.enum(["step", "start"]),
  ...runModelFields,
})
const answerBody = z.strictObject({
  decision: z.enum(["approve", "deny"]),
  note: z.string().optional(),
})

function toApiApproval(approval: ApprovalRecord): ApiApproval {
  return {
    id: approval.id,
    runId: approval.runId,
    wait: approval.wait,
    step: approval.step,
    toolName: approval.toolName,
    toolUseId: approval.toolUseId,
    input: approval.input,
    reason: approval.reason,
    question: approval.question,
    effect: approval.effect,
    fields: approval.fields.map((field) => ({ ...field })),
    body: approval.body,
    pullRequest: approval.pullRequest,
    changes: approval.changes,
    calls: approval.calls,
    uses: approval.uses,
    state: approval.state,
    note: approval.note,
    createdAt: approval.createdAt.toISOString(),
    answeredAt: approval.answeredAt?.toISOString() ?? null,
  }
}

function runId(params: Record<string, string>): string {
  const id = params.id ?? ""
  if (!uuidPattern.test(id)) {
    throw new HttpError(404, "not_found", `No run with id "${id}".`)
  }
  return id
}

function steerHttpError(error: SteerError): HttpError {
  switch (error.reason) {
    case "bad_request":
      return new HttpError(400, "bad_request", error.message)
    case "not_found":
      return new HttpError(404, "not_found", error.message)
    case "not_live":
    case "read":
    case "removed":
    case "dropped":
    case "in_flight":
    case "files_gone":
      return new HttpError(409, "conflict", error.message)
  }
}

// A new steer and Send now name the conflict, so the page can tell the owner
// why (interactive session spec 6.1), and send a message to a run that just
// ended as a follow-up.
function namedSteerHttpError(error: SteerError): HttpError {
  switch (error.reason) {
    case "not_live":
    case "read":
    case "removed":
    case "dropped":
    case "in_flight":
    case "files_gone":
      return new HttpError(409, error.reason, error.message)
    case "bad_request":
    case "not_found":
      return steerHttpError(error)
  }
}

function steerIdOf(params: Record<string, string>): string {
  const steerId = params.steerId ?? ""
  if (!uuidPattern.test(steerId)) {
    throw new HttpError(404, "not_found", `No steer with id "${steerId}".`)
  }
  return steerId
}

// A refusal of a follow-up or of a retry of a run of a chat names its check
// (interactive session 6.1).
function chatHttpError(error: ChatRefusedError): HttpError {
  return new HttpError(409, error.code, error.message)
}

// The controls of a run (spec 5.7, 5.8, 5.14): approve, cancel, steer,
// retry and follow-up.
// The Origin and Content-Type checks of every POST and DELETE are in
// guards.ts.
export function controlRoutes(deps: {
  db: Db
  executor: Executor
  registry: Registry
  sandbox?: Sandbox
  attachments?: Attachments
}): Route[] {
  const canceller = createCanceller(deps)
  const steerer = createSteerer(deps)
  const approvals = createApprovals(deps)
  const retrier = createRetrier(deps)
  const followUps = createFollowUps(deps)
  return [
    {
      // The review of a card loads its files only when the owner opens it.
      method: "GET",
      path: "/api/approvals/:id/changes",
      handler: async ({ params }) => {
        const id = params.id ?? ""
        const found = uuidPattern.test(id)
          ? await readApprovalChanges(deps.db, id)
          : null
        if (found === null) {
          throw new HttpError(404, "not_found", `No approval with id "${id}".`)
        }
        const body: ApprovalChangesResponse = { files: found.files }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/approvals/:id",
      handler: async ({ params, request }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(404, "not_found", `No approval with id "${id}".`)
        }
        const answer = parseBody(answerBody, await readBody(request))
        try {
          const { approval, run } = await approvals.answer(id, answer)
          const body: AnswerApprovalResponse = {
            approval: toApiApproval(approval),
            run: toApiRun(run),
          }
          return json(body)
        } catch (error) {
          if (error instanceof ApprovalError) {
            throw error.reason === "not_found"
              ? new HttpError(404, "not_found", error.message)
              : new HttpError(409, "conflict", error.message)
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/api/runs/:id/cancel",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ params }) => {
        const id = runId(params)
        try {
          const run = await canceller.cancel(id)
          const body: CancelRunResponse = { run: toApiRun(run) }
          return json(body)
        } catch (error) {
          if (error instanceof CancelError) {
            throw error.reason === "not_found"
              ? new HttpError(404, "not_found", error.message)
              : new HttpError(409, "conflict", error.message)
          }
          throw error
        }
      },
    },
    {
      // "Start past the limit" (docs/specs/run-failure.md 4.3). The service
      // has no user identity, so the owner made it.
      method: "POST",
      path: "/api/runs/:id/budget-override",
      handler: async ({ params }) => {
        const id = runId(params)
        const answer = await deps.executor.overrideBudget(id, "owner")
        if (answer.kind === "not_found") {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        if (answer.kind === "not_held") {
          throw new HttpError(
            409,
            "conflict",
            "The run is not queued, or no budget limit holds it now.",
          )
        }
        const body: BudgetOverrideResponse = { run: toApiRun(answer.run) }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/runs/:id/retry",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ params, request }) => {
        const id = runId(params)
        const { from, ...choice } = parseBody(
          retryBody,
          await readBody(request),
        )
        try {
          const run = await retrier.retry(id, from, choice)
          const body: RetryRunResponse = { run: toApiRun(run) }
          return json(body, { status: 201 })
        } catch (error) {
          if (error instanceof ChatRefusedError) throw chatHttpError(error)
          if (error instanceof RetryError) {
            if (error.reason === "unavailable") {
              throw new HttpError(503, "unavailable", error.message)
            }
            if (error.reason === "bad_request") {
              throw new HttpError(400, "bad_request", error.message)
            }
            throw error.reason === "not_found"
              ? new HttpError(404, "not_found", error.message)
              : new HttpError(409, "conflict", error.message)
          }
          if (error instanceof RunRejectedError) {
            throw new HttpError(503, "unavailable", error.message)
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/api/runs/:id/follow-up",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ params, request }) => {
        const id = runId(params)
        const { text, attachments, ...choice } = parseBody(
          followUpBody,
          await readBody(request),
        )
        try {
          const run = await followUps.followUp(
            id,
            text,
            choice,
            attachments ?? [],
          )
          const body: FollowUpResponse = { run: toApiRun(run) }
          return json(body, { status: 201 })
        } catch (error) {
          if (error instanceof ChatRefusedError) throw chatHttpError(error)
          if (error instanceof AttachmentError) {
            throw attachmentHttpError(error)
          }
          if (error instanceof FollowUpError) {
            switch (error.reason) {
              case "not_found":
                throw new HttpError(404, "not_found", error.message)
              case "bad_request":
                throw new HttpError(400, "bad_request", error.message)
              case "conflict":
                throw new HttpError(409, "conflict", error.message)
              case "unavailable":
                throw new HttpError(503, "unavailable", error.message)
            }
          }
          if (error instanceof RunRejectedError) {
            throw new HttpError(503, "unavailable", error.message)
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/api/runs/:id/steer",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async ({ params, request }) => {
        const id = runId(params)
        const { text, attachments } = parseBody(
          steerBody,
          await readBody(request),
        )
        try {
          const body: SteerRunResponse = await steerer.steer(
            id,
            text,
            attachments,
          )
          return json(body)
        } catch (error) {
          if (error instanceof SteerError) throw namedSteerHttpError(error)
          if (error instanceof AttachmentError) throw attachmentHttpError(error)
          throw error
        }
      },
    },
    {
      // The steer id is in the path, because one run can hold several
      // queued steers and a DELETE has no body to name one.
      method: "DELETE",
      path: "/api/runs/:id/steer/:steerId",
      handler: async ({ params }) => {
        const id = runId(params)
        const steerId = steerIdOf(params)
        try {
          await steerer.remove(id, steerId)
          const body: RemoveSteerResponse = { id: steerId, state: "removed" }
          return json(body)
        } catch (error) {
          if (error instanceof SteerError) throw steerHttpError(error)
          throw error
        }
      },
    },
    {
      // Send now (interactive session spec 5.3). No body.
      method: "POST",
      path: "/api/runs/:id/steer/:steerId/now",
      handler: async ({ params }) => {
        const id = runId(params)
        const steerId = steerIdOf(params)
        try {
          await steerer.sendNow(id, steerId)
          const body: SendNowResponse = { id: steerId, state: "sending" }
          return json(body)
        } catch (error) {
          if (error instanceof SteerError) throw namedSteerHttpError(error)
          throw error
        }
      },
    },
  ]
}
