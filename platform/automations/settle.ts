// The settle of an automation with an event trigger (event triggers spec
// 5.8): what becomes of the events that wait. The door calls it after a claim.

import type { Orm } from "../db/pool"

/** Work for after the commit, such as a push or a wake of the hub. */
export type AfterCommit = () => void | Promise<void>

/**
 * Settles the events of an automation that wait. The caller holds the lock of
 * the automation in `tx`. A throw takes the claim of the caller back too, so
 * the runner reports the events again.
 */
export type SettleEvents = (
  tx: Orm,
  automationId: string,
  now: Date,
) => Promise<AfterCommit | null>

/** Leaves each event as `waits`. The task "Fold and fire" replaces it. */
export const settleEventsIn: SettleEvents = () => Promise.resolve(null)
