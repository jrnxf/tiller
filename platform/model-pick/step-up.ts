// The step-up of a ticket retry (model pick spec 7). The order of strength is
// the input price of prices.ts: a higher price is a stronger model.

import { priceOf, resolveModel } from "../budget/prices"
import { runModels } from "../define/run-model"
import { efforts, type Effort } from "../effort"

import type { Agent } from "../define"

const price = (model: string) => priceOf(model)?.input ?? 0

/** The allowed models of the agent, from the weakest to the strongest. */
export function modelsByStrength(agent: Agent): string[] {
  // toSorted is stable, so two models of one price keep the order of
  // runModels.
  return runModels(agent).toSorted((a, b) => price(a) - price(b))
}

/**
 * The preselect of a retry after an attempt on `model` at `effort`: the next
 * stronger allowed model at the same effort. At the strongest model, the
 * same model at the next effort up, to `max`. A model that the agent no
 * longer allows counts as the weakest, so the retry gets the weakest allowed
 * one.
 */
export function stepUp(
  agent: Agent,
  model: string,
  effort: Effort,
): { model: string; effort: Effort } {
  const order = modelsByStrength(agent)
  const id = resolveModel(model)
  const index = order.findIndex((entry) => resolveModel(entry) === id)
  const next = order[index + 1]
  if (next !== undefined) return { model: next, effort }
  const top = order.at(-1) ?? model
  const up = efforts[Math.min(efforts.indexOf(effort) + 1, efforts.length - 1)]
  return { model: top, effort: up ?? effort }
}
