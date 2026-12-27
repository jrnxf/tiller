// A receiver of webhook deliveries that is no agent. The receive path is
// parked (docs/specs/remove-agents-in-code/spec.md, section 4), so its tests
// bring a receiver of their own: it takes each event but "push".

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

/** The table of what this receiver starts. A test makes it in its database. */
export async function createHookRuns(db: Db): Promise<void> {
  await db.query(
    `CREATE TABLE hook_runs (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       name text NOT NULL,
       delivery_id text NOT NULL
     )`,
  )
}

/** Stores a run of the delivery, with the delivery id in the same write. */
export async function insertHookRun(
  db: Db,
  name: string,
  deliveryId: string,
): Promise<HookRun> {
  const [row] = await db.query<HookRun>(
    "INSERT INTO hook_runs (name, delivery_id) VALUES ($1, $2) RETURNING id",
    [name, deliveryId],
  )
  if (row === undefined) throw new Error("The insert gave no row.")
  return row
}

export async function findHookRun(
  db: Db,
  name: string,
  deliveryId: string,
): Promise<HookRun | null> {
  const rows = await db.query<HookRun>(
    "SELECT id FROM hook_runs WHERE name = $1 AND delivery_id = $2",
    [name, deliveryId],
  )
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
            find: () => findHookRun(db, name, deliveryId),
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
