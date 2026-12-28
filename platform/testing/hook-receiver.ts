// A receiver of webhook deliveries that is no agent. The receive path is
// parked (docs/specs/remove-agents-in-code/spec.md, section 4), so its tests
// bring a receiver of their own: it takes each event but "push".

import { insertRunRow } from "./run-row"
import {
  outcomeLine,
  receiveDelivery,
  startOnce,
  type Delivery,
  type ReceiveOutcome,
  type Receiver,
} from "@/platform/triggers/webhook"

import type { Db } from "@/platform/db/pool"

export type HookRun = { id: string }

/**
 * Stores a run of the delivery. The column `run_id` of `webhook_deliveries`
 * points at the table `runs`, so the run of this receiver is a row of it.
 */
export async function insertHookRun(
  db: Db,
  name: string,
  deliveryId: string,
): Promise<HookRun> {
  return {
    id: await insertRunRow(db, {
      agentId: name,
      trigger: "webhook",
      detail: { deliveryId },
    }),
  }
}

export async function findHookRun(db: Db, id: string): Promise<HookRun | null> {
  const rows = await db.query<HookRun>("SELECT id FROM runs WHERE id = $1", [
    id,
  ])
  return rows[0] ?? null
}

export function hookReceiver(
  db: Db,
  name: string,
  log: (line: string) => void,
): Receiver<HookRun> {
  return {
    signatureHeader: "x-signature-256",
    deliveryIdHeader: "x-delivery-id",
    eventHeader: "x-github-event",
    async receive({ deliveryId, event }) {
      let outcome: ReceiveOutcome<HookRun>
      if (event === "push") outcome = { kind: "ignored" }
      else {
        try {
          outcome = await startOnce({
            db,
            name,
            deliveryId,
            start: () => insertHookRun(db, name, deliveryId),
            find: (id) => findHookRun(db, id),
            log,
          })
        } catch (error) {
          log(outcomeLine(name, deliveryId, "error"))
          throw error
        }
      }
      log(outcomeLine(name, deliveryId, outcome.kind))
      return outcome
    },
  }
}

/** The receive steps, with a `hookReceiver` on each route that has a secret. */
export function receiveHooks(
  deps: {
    db: Db
    webhookSecrets: Readonly<Record<string, string>>
    log: (line: string) => void
  },
  delivery: Delivery,
): Promise<ReceiveOutcome<HookRun>> {
  return receiveDelivery(
    {
      ...deps,
      receiverOf: (name) => hookReceiver(deps.db, name, deps.log),
    },
    delivery,
  )
}
