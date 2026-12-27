// The queries of the Web Push subscriptions (spec 5.12).

import { asc, eq, lt, max, sql } from "drizzle-orm"

import { run, type Db, type Orm } from "./pool"
import { pushSettings, pushSubscriptions, threadPushClaims } from "./schema"

export type PushSubscriptionRecord = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/**
 * Stores a subscription. The same endpoint again replaces its keys and its
 * device. `deviceId` names the credential of the device that sent it, so the
 * removal of that device deletes the row.
 */
export async function addPushSubscription(
  db: Db,
  subscription: PushSubscriptionRecord,
  deviceId: string | null,
): Promise<void> {
  await run(
    db.orm
      .insert(pushSubscriptions)
      .values({
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        deviceId,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          p256dh: sql`excluded.p256dh`,
          auth: sql`excluded.auth`,
          deviceId: sql`excluded.device_id`,
        },
      }),
  )
}

/** Removes a subscription. Returns true when there was one. */
export async function removePushSubscription(
  db: Db,
  endpoint: string,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint))
      .returning({ endpoint: pushSubscriptions.endpoint }),
  )
  return rows.length > 0
}

/** How many devices have notifications on. */
export async function countPushSubscriptions(db: Db): Promise<number> {
  return run(db.orm.$count(pushSubscriptions))
}

export async function listPushSubscriptions(
  db: Db,
): Promise<PushSubscriptionRecord[]> {
  const rows = await run(
    db.orm
      .select({
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .orderBy(asc(pushSubscriptions.createdAt)),
  )
  return rows.map((row) => ({
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  }))
}

/**
 * When the owner turned on "Push when a thread ends", or null while it is
 * off, as it is by default.
 */
export async function readThreadEndSince(db: Db): Promise<Date | null> {
  const [row] = await run(
    db.orm.select({ since: pushSettings.threadEndSince }).from(pushSettings),
  )
  return row?.since ?? null
}

/**
 * Turns "Push when a thread ends" on from `at`, or off. A switch that is on
 * already keeps its time, so a second write loses no push.
 */
export async function setThreadEndPush(
  db: Db,
  on: boolean,
  at: Date,
): Promise<void> {
  const threadEndSince = on ? at : null
  await run(
    db.orm
      .insert(pushSettings)
      .values({ threadEndSince })
      .onConflictDoUpdate({
        target: pushSettings.id,
        set: {
          threadEndSince: on
            ? sql`coalesce(${pushSettings.threadEndSince}, excluded.thread_end_since)`
            : null,
        },
      }),
  )
}

/**
 * Claims one push about a runner thread (hub copy spec 5.11). Returns true
 * when this call claimed it, and false when a claim of the same key holds
 * already: a batch that came again, or a check after a restart.
 */
export async function claimThreadPush(
  db: Pick<Db, "orm">,
  claim: { thread: string; key: string; at: Date },
): Promise<boolean> {
  const rows = await run(
    db.orm
      .insert(threadPushClaims)
      .values({ threadId: claim.thread, key: claim.key, at: claim.at })
      .onConflictDoNothing()
      .returning({ key: threadPushClaims.key }),
  )
  return rows.length > 0
}

/** When the newest push about a runner thread was claimed. Null for none. */
export async function readLastPushAt(
  tx: Orm,
  thread: string,
): Promise<Date | null> {
  const [row] = await run(
    tx
      .select({ at: max(threadPushClaims.at) })
      .from(threadPushClaims)
      .where(eq(threadPushClaims.threadId, thread)),
  )
  return row?.at ?? null
}

/** Deletes each claim of a push from before `before`. */
export async function pruneThreadPushClaims(
  db: Db,
  before: Date,
): Promise<void> {
  await run(
    db.orm.delete(threadPushClaims).where(lt(threadPushClaims.at, before)),
  )
}
