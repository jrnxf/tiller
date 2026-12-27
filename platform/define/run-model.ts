// The model and the effort of a run (interactive session spec 5.6). The
// start, the follow-up and the retry routes pick them, and the executor
// stores them on the run row, so every query of the run uses them.

import { resolveModel } from "../budget/prices"

import type { Agent } from "./agent"

/**
 * The models that a run of `agent` may use, the default first. For an agent
 * with a workspace: the model of the agent and `workspace.models`, as ids.
 * `defineAgent` checked that each has a price (`assertPricedModel`), so the
 * model proxy allows each one. An agent with no workspace has no proxy, and
 * its runs use its own model only, as it is written.
 */
export function runModels(agent: Agent): string[] {
  if (agent.workspace === undefined) return [agent.model]
  return [...new Set([resolveModel(agent.model), ...agent.workspace.models])]
}

export class RunModelError extends Error {
  /**
   * `not_allowed`: the request named a model that the agent does not allow.
   * `no_longer_allowed`: the run before used a model that the agent no
   * longer allows, and the request named none.
   */
  readonly reason: "not_allowed" | "no_longer_allowed"

  constructor(reason: RunModelError["reason"], message: string) {
    super(message)
    this.name = "RunModelError"
    this.reason = reason
  }
}

// The entry of `allowed` that names the same model as `name`. An alias and
// its id match, so "sonnet" and "claude-sonnet-5-5" are one model.
function allowedEntry(allowed: string[], name: string): string | undefined {
  const id = resolveModel(name)
  return allowed.find((entry) => resolveModel(entry) === id)
}

/**
 * The model of a new run. `requested` comes from the body of the route.
 * `previous` is the model of the run that a follow-up continues or that a
 * retry retries: the default when the body names none. With neither, it
 * returns null: the run did not pick a model, so each stream of it uses the
 * model that its agent has then. Throws RunModelError for a model that the
 * agent does not allow.
 */
export function pickRunModel(
  agent: Agent,
  requested: string | undefined,
  previous: string | null = null,
): string | null {
  const allowed = runModels(agent)
  const list = allowed.join(", ")
  if (requested !== undefined) {
    const model = allowedEntry(allowed, requested)
    if (model === undefined) {
      throw new RunModelError(
        "not_allowed",
        `The agent "${agent.id}" does not allow the model ${JSON.stringify(requested.slice(0, 100))}. It allows: ${list}.`,
      )
    }
    return model
  }
  if (previous === null) return null
  const model = allowedEntry(allowed, previous)
  if (model === undefined) {
    throw new RunModelError(
      "no_longer_allowed",
      `The run before used the model ${previous}, which the agent "${agent.id}" no longer allows. Pick one of: ${list}.`,
    )
  }
  return model
}

/**
 * The model of a stream of a run. A run that picked no model (null) uses
 * the model that its agent has now. A run that picked one keeps it, so the
 * start of each stream checks it again: the definition of the agent can
 * change while the run is queued or waits. Throws RunModelError when the
 * agent no longer allows it.
 */
export function assertRunModel(agent: Agent, model: string | null): string {
  const allowed = runModels(agent)
  if (model === null) return allowed[0] ?? agent.model
  const entry = allowedEntry(allowed, model)
  if (entry === undefined) {
    throw new RunModelError(
      "no_longer_allowed",
      `The run uses the model ${model}, which the agent "${agent.id}" no longer allows. It allows: ${allowed.join(", ")}.`,
    )
  }
  return entry
}
