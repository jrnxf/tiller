import { RunRejectedError, type Executor } from "../../runs/executor"
import {
  receiveForAgents,
  type AgentReceiveDeps,
} from "../../triggers/webhook-agents"
import { readRawBody } from "../request"
import { HttpError, json, type Route } from "../router"
import { toApiRun } from "./runs"

import type { Db } from "../../db/pool"
import type { RunRecord } from "../../db/runs"
import type { Registry } from "../../registry"
import type { ReceiveOutcome } from "../../triggers/webhook"
import type { IgnoredDeliveryResponse, RunResponse } from "../api-types"

// A run that the executor rejects as not startable answers like an unknown
// agent, as before. A broken agent and a closing service answer 503 instead:
// the same delivery can pass later, and only a signed one gets this far.
const notFound = () => new HttpError(404, "not_found", "Not found.")

function answer(outcome: ReceiveOutcome<RunRecord>): Response {
  switch (outcome.kind) {
    case "rejected":
      throw outcome.reason === "unauthorized"
        ? new HttpError(401, "unauthorized", outcome.message)
        : new HttpError(400, "bad_request", outcome.message)
    case "busy":
      throw new HttpError(
        409,
        "conflict",
        "This delivery is still being handled. Send it again in a moment.",
        { "Retry-After": "1" },
      )
    case "ignored": {
      const out: IgnoredDeliveryResponse = { ignored: true }
      return json(out, { status: 200 })
    }
    case "started":
    case "repeat": {
      // 202: the run is queued and has not run yet. 200: the delivery is
      // known, and nothing new started.
      const out: RunResponse = { run: toApiRun(outcome.run) }
      return json(out, { status: outcome.kind === "started" ? 202 : 200 })
    }
  }
}

export function hookRoutes(deps: {
  registry: Registry
  db: Db
  executor: Executor
  webhookSecrets: Readonly<Record<string, string>>
  ownerLogin?: string
  /** The ticket loop of the sub_issues event. With none, it is off. */
  tickets?: AgentReceiveDeps["tickets"]
  log?: (message: string) => void
}): Route[] {
  return [
    {
      method: "POST",
      path: "/hooks/:agent",
      // A sender is not a browser and has no Origin or credential. The
      // signature proves the sender, so the path is public (sign-in spec
      // 5.9). The Host check and the JSON content type still apply.
      public: true,
      exemptOrigin: true,
      handler: async ({ request, params }) => {
        const body = await readRawBody(request)
        try {
          return answer(
            await receiveForAgents(deps, {
              agentId: params.agent ?? "",
              headers: request.headers,
              body,
              receivedAt: new Date(),
            }),
          )
        } catch (error) {
          if (error instanceof RunRejectedError) {
            throw error.reason === "closed" ||
              error.reason === "missing_env" ||
              error.reason === "not_installed" ||
              error.reason === "unavailable"
              ? new HttpError(503, "unavailable", error.message)
              : notFound()
          }
          throw error
        }
      },
    },
  ]
}
