// The router's pick for the start form (model pick spec 6, 10). The form asks
// when the owner stops typing, so one agent gets at most 10 calls a minute:
// each call is one model call on the host.

import { z } from "zod"

import { repositoryPattern } from "../../define"
import { parseBody, readBody } from "../request"
import { HttpError, json, type Route } from "../router"

import type { PickModel } from "../../model-pick/router"
import type { Registry } from "../../registry"
import type { ModelPickResponse } from "../api-types"

const pickBody = z.strictObject({
  input: z.string().max(100_000).optional(),
  repository: z.string().regex(repositoryPattern).optional(),
})

const windowMs = 60_000
const callsPerWindow = 10

/**
 * A sliding window of call times per agent, in memory. A restart forgets
 * it, which lets at most one more window of calls through.
 */
export function createCallLimit(
  limit = callsPerWindow,
  now: () => number = Date.now,
): (key: string) => boolean {
  const calls = new Map<string, number[]>()
  return (key) => {
    const at = now()
    const recent = (calls.get(key) ?? []).filter((time) => at - time < windowMs)
    if (recent.length >= limit) {
      calls.set(key, recent)
      return false
    }
    calls.set(key, [...recent, at])
    return true
  }
}

export function modelPickRoutes(deps: {
  registry: Pick<Registry, "get">
  pickModel?: PickModel
}): Route[] {
  const allow = createCallLimit()
  return [
    {
      method: "POST",
      path: "/api/agents/:id/model-pick",
      handler: async ({ params, request }) => {
        const id = params.id ?? ""
        const entry = deps.registry.get(id)
        if (entry?.kind !== "agent" || entry.modelPick === undefined) {
          throw new HttpError(
            404,
            "not_found",
            `No agent with id "${id}" has a model pick.`,
          )
        }
        const body = parseBody(pickBody, await readBody(request))
        if (deps.pickModel === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "The service has no router for the model pick.",
          )
        }
        if (!allow(id)) {
          throw new HttpError(
            429,
            "too_many_requests",
            `The agent "${id}" had ${callsPerWindow} model picks in the last minute. Try again later.`,
          )
        }
        const repository = entry.workspace?.repository ?? body.repository
        const pick = await deps.pickModel(
          entry,
          {
            text: body.input ?? "",
            trigger: "manual",
            ...(repository === undefined ? {} : { repository }),
          },
          "start_form",
        )
        const answer: ModelPickResponse = { pick }
        return json(answer)
      },
    },
  ]
}
