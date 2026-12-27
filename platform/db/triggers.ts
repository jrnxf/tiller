// The queries of the triggers (spec 5.5, 5.9): the heartbeat, the lock of the
// service, the worker ids of the queue and the claims of webhook deliveries.
// The queue keeps its own tables in the `graphile_worker` schema. This module
// reads only who holds its jobs (`listJobLockers`).

import { and, eq, isNull, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"

import { run, type Db } from "./pool"
import { serviceHeartbeat, webhookDeliveries } from "./schema"

const heartbeatRow = 1

// The advisory lock that one service process holds for its whole life. The
// number is the same for every start, so a second process cannot take it.
const SERVICE_LOCK_KEY = 7_204_190_113

function deliveryOf(agentId: string, deliveryId: string) {
  return and(
    eq(webhookDeliveries.agentId, agentId),
    eq(webhookDeliveries.deliveryId, deliveryId),
  )
}

export async function writeHeartbeat(db: Db, at: Date): Promise<void> {
  await run(
    db.orm
      .insert(serviceHeartbeat)
      .values({ id: heartbeatRow, beatAt: at })
      .onConflictDoUpdate({
        target: serviceHeartbeat.id,
        set: { beatAt: sql`excluded.beat_at` },
      }),
  )
}

export async function readHeartbeat(db: Db): Promise<Date | null> {
  const rows = await run(
    db.orm
      .select({ beatAt: serviceHeartbeat.beatAt })
      .from(serviceHeartbeat)
      .where(eq(serviceHeartbeat.id, heartbeatRow)),
  )
  return rows[0]?.beatAt ?? null
}

export type ServiceLock = { release: () => Promise<void> }

/**
 * Takes the single-process lock of the service on a connection of its own.
 * Postgres drops the lock when the connection ends, also after a kill, so a
 * held lock means that a live service holds it. Returns null when it is held.
 * `onLost` runs once when the connection ends before `release`: the lock is
 * gone, and a new start can take it while this process still runs.
 */
export async function tryServiceLock(
  databaseUrl: string,
  applicationName: string,
  onLost: () => void = () => undefined,
): Promise<ServiceLock | null> {
  const client = new Client({
    connectionString: databaseUrl,
    application_name: applicationName,
  })
  // A lost connection also drops the lock. The queue reports its own loss,
  // so the error here only needs a listener.
  client.on("error", () => undefined)
  await client.connect()
  try {
    const { rows } = await run(
      drizzle({ client }).execute<{ locked: boolean }>(
        sql`SELECT pg_try_advisory_lock(${SERVICE_LOCK_KEY}) AS locked`,
      ),
    )
    if (!rows[0]?.locked) {
      await client.end()
      return null
    }
  } catch (error) {
    await client.end().catch(() => undefined)
    throw error
  }
  let released = false
  client.once("end", () => {
    if (!released) onLost()
  })
  return {
    release: () => {
      released = true
      return client.end()
    },
  }
}

/**
 * The ids that hold a job of the queue. Call it only with the service lock
 * held: then each one is the worker pool of a process that is gone (spec
 * 5.5). A locked named queue is always locked by the pool of one of its
 * jobs, so these ids free the queues too.
 */
export async function listJobLockers(db: Db): Promise<string[]> {
  // The table belongs to the queue, so the schema does not describe it.
  const { rows } = await run(
    db.orm.execute<{ locked_by: string }>(
      sql`SELECT DISTINCT locked_by FROM graphile_worker.jobs
        WHERE locked_by IS NOT NULL ORDER BY locked_by`,
    ),
  )
  return rows.map((row) => row.locked_by)
}

export type DeliveryClaim =
  // `token` identifies this claim, for `releaseDelivery`.
  | { claimed: true; token: string }
  // The delivery is known: it has its run, or a start holds a young claim.
  | { claimed: false }

/** The age at which the next call takes over a delivery claim with no run. */
export const deliveryClaimExpiryMs = 5 * 60_000

/**
 * Takes a webhook delivery id of an agent. A claim that has no run id after
 * `deliveryClaimExpiryMs` is the trace of a crash between the claim and the
 * write of the run id, so the next call takes it over. The run can exist all
 * the same, so the caller looks for it before it starts one. A claim with a
 * run id is never taken over.
 */
export async function claimDelivery(
  db: Db,
  agentId: string,
  deliveryId: string,
): Promise<DeliveryClaim> {
  const taken = await run(
    db.orm
      .insert(webhookDeliveries)
      .values({ agentId, deliveryId })
      .onConflictDoUpdate({
        target: [webhookDeliveries.agentId, webhookDeliveries.deliveryId],
        set: { claimedAt: sql`now()`, claimToken: sql`gen_random_uuid()` },
        setWhere: sql`${webhookDeliveries.runId} IS NULL
          AND ${webhookDeliveries.claimedAt}
            < now() - make_interval(secs => ${deliveryClaimExpiryMs / 1000})`,
      })
      .returning({ claimToken: webhookDeliveries.claimToken }),
  )
  const token = taken[0]?.claimToken
  return token === undefined ? { claimed: false } : { claimed: true, token }
}

export async function setDeliveryRun(
  db: Db,
  agentId: string,
  deliveryId: string,
  runId: string,
): Promise<void> {
  await run(
    db.orm
      .update(webhookDeliveries)
      .set({ runId })
      .where(deliveryOf(agentId, deliveryId)),
  )
}

/**
 * Gives a claim back, for a start that failed, so the sender may retry. Only
 * the claim that `token` made, and only while it has no run.
 */
export async function releaseDelivery(
  db: Db,
  agentId: string,
  deliveryId: string,
  token: string,
): Promise<void> {
  await run(
    db.orm
      .delete(webhookDeliveries)
      .where(
        and(
          deliveryOf(agentId, deliveryId),
          eq(webhookDeliveries.claimToken, token),
          isNull(webhookDeliveries.runId),
        ),
      ),
  )
}
