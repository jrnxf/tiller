// The rows of the push (no server spec 5.6): the subscription of each device,
// the facts that a push told, and what the push rule reads of a log.
import { and, desc, eq, inArray, lt, ne, notInArray, sql } from "drizzle-orm"

import {
  PUSH_ENTRY_ROWS,
  PUSH_ENTRY_TYPES,
} from "../../shared/notify/thread-push"
import { run } from "./run"
import {
  devices,
  entries,
  pushClaims,
  pushRetries,
  pushSubscriptions,
  receipts,
  threads,
} from "./schema"

import type { Entry } from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect
export type PushRetry = typeof pushRetries.$inferSelect

/** What the push rule reads of the log of a thread. */
export type PushLog = {
  /** The id of the log. */
  id: string
  /** The `seq` of the newest entry. */
  seq: number
  /** The `seq` of the newest entry that can be the fact of a host stop. */
  stopSeq: number
  /** The newest cards and results, in order. */
  entries: Entry[]
}

export type PushRows = {
  /** Each subscription. */
  list(): PushSubscriptionRow[]
  /** The subscription of a device, or null. */
  of(device: string): PushSubscriptionRow | null
  /**
   * Writes the subscription of a device in place of its old one. A browser
   * that paired again has the same endpoint under a new device: the row of
   * the old device goes, or the browser would show each push two times.
   * False when no device has the id.
   */
  put(
    subscription: Omit<PushSubscriptionRow, "reportedAt" | "threadEndsSince">,
  ): boolean
  /** Deletes the subscription of a device, when its endpoint is still this one. */
  remove(device: string, endpoint?: string): void
  /** Sets since when a thread end pushes. False with no subscription. */
  setThreadEnds(device: string, since: number | null): boolean
  /** Writes when the device got a push. False with no subscription. */
  setReported(device: string, at: number): boolean
  /**
   * Claims a fact. False when it was claimed before. The time of an old claim
   * moves on, so a fact that comes again and again keeps its claim.
   */
  claim(key: string, at: number): boolean
  /** Writes how the push of a reminder to a device ended. */
  settle(key: string, sent: boolean, at: number): void
  /** How it ended, or null while a try is to come. */
  settled(key: string): boolean | null
  /** The pushes that wait for their next try. */
  retries(): PushRetry[]
  addRetry(retry: PushRetry): void
  /**
   * Takes a push that waits, before its next try. False when it was taken
   * before, so no push goes out two times.
   */
  takeRetry(id: string): boolean
  /**
   * Whether the runner itself settled a thread at `at` (thread sections spec
   * 4.6). Only its command names a time, so one of the owner has none.
   */
  settledByItself(thread: string, at: number): boolean
  /** Deletes the claims from before `at`. */
  prune(at: number): void
  /** The part of a log that the push rule reads, or null for no thread. */
  log(thread: string): PushLog | null
}

// The body of an entry is JSON text, and the type of its event is in it.
const type = sql<string>`json_extract(${entries.body}, '$.event.type')`

export function pushRows(orm: BunSQLiteDatabase): PushRows {
  return {
    list: () => run(() => orm.select().from(pushSubscriptions).all()),

    of(device) {
      const row = run(() =>
        orm
          .select()
          .from(pushSubscriptions)
          .where(eq(pushSubscriptions.device, device))
          .get(),
      )
      return row ?? null
    },

    put(subscription) {
      const { device, endpoint } = subscription
      return orm.transaction(
        (tx) => {
          const known = run(() =>
            tx
              .select({ id: devices.id })
              .from(devices)
              .where(eq(devices.id, device))
              .get(),
          )
          if (known === undefined) return false
          run(() =>
            tx
              .delete(pushSubscriptions)
              .where(
                and(
                  eq(pushSubscriptions.endpoint, endpoint),
                  ne(pushSubscriptions.device, device),
                ),
              )
              .run(),
          )
          // The switch and the last report of the device stay.
          run(() =>
            tx
              .insert(pushSubscriptions)
              .values(subscription)
              .onConflictDoUpdate({
                target: pushSubscriptions.device,
                set: subscription,
              })
              .run(),
          )
          return true
        },
        { behavior: "immediate" },
      )
    },

    remove(device, endpoint) {
      run(() =>
        orm
          .delete(pushSubscriptions)
          .where(
            and(
              eq(pushSubscriptions.device, device),
              endpoint === undefined
                ? undefined
                : eq(pushSubscriptions.endpoint, endpoint),
            ),
          )
          .run(),
      )
    },

    setThreadEnds(device, since) {
      const rows = run(() =>
        orm
          .update(pushSubscriptions)
          .set({ threadEndsSince: since })
          .where(eq(pushSubscriptions.device, device))
          .returning({ device: pushSubscriptions.device })
          .all(),
      )
      return rows.length === 1
    },

    setReported(device, at) {
      const rows = run(() =>
        orm
          .update(pushSubscriptions)
          .set({ reportedAt: at })
          .where(eq(pushSubscriptions.device, device))
          .returning({ device: pushSubscriptions.device })
          .all(),
      )
      return rows.length === 1
    },

    claim(key, at) {
      return orm.transaction(
        (tx) => {
          const made = run(() =>
            tx
              .insert(pushClaims)
              .values({ key, at })
              .onConflictDoNothing()
              .returning({ key: pushClaims.key })
              .all(),
          )
          if (made.length === 1) return true
          run(() =>
            tx
              .update(pushClaims)
              .set({ at })
              .where(eq(pushClaims.key, key))
              .run(),
          )
          return false
        },
        { behavior: "immediate" },
      )
    },

    settle(key, sent, at) {
      run(() =>
        orm
          .insert(pushClaims)
          .values({ key, at, sent })
          .onConflictDoUpdate({ target: pushClaims.key, set: { at, sent } })
          .run(),
      )
    },

    settled(key) {
      const row = run(() =>
        orm
          .select({ sent: pushClaims.sent })
          .from(pushClaims)
          .where(eq(pushClaims.key, key))
          .get(),
      )
      return row?.sent ?? null
    },

    retries: () => run(() => orm.select().from(pushRetries).all()),

    addRetry(retry) {
      run(() => orm.insert(pushRetries).values(retry).run())
    },

    takeRetry(id) {
      const rows = run(() =>
        orm
          .delete(pushRetries)
          .where(eq(pushRetries.id, id))
          .returning({ id: pushRetries.id })
          .all(),
      )
      return rows.length === 1
    },

    settledByItself(thread, at) {
      const row = run(() =>
        orm
          .select({ command: receipts.command })
          .from(receipts)
          .where(
            and(
              eq(receipts.thread, thread),
              eq(
                sql`json_extract(${receipts.body}, '$.type')`,
                "thread.settle",
              ),
              eq(sql`json_extract(${receipts.body}, '$.at')`, at),
            ),
          )
          .limit(1)
          .get(),
      )
      return row !== undefined
    },

    prune(at) {
      run(() => orm.delete(pushClaims).where(lt(pushClaims.at, at)).run())
    },

    log(thread) {
      const head = run(() =>
        orm
          .select({ id: threads.logId, seq: threads.lastSeq })
          .from(threads)
          .where(eq(threads.id, thread))
          .get(),
      )
      if (head === undefined) return null
      const stop = run(() =>
        orm
          .select({ seq: entries.seq })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              notInArray(type, ["thread.update", "reminder"]),
            ),
          )
          .orderBy(desc(entries.seq))
          .limit(1)
          .get(),
      )
      const newest = run(() =>
        orm
          .select({ body: entries.body })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              inArray(type, [...PUSH_ENTRY_TYPES]),
            ),
          )
          .orderBy(desc(entries.seq))
          .limit(PUSH_ENTRY_ROWS)
          .all(),
      )
      return {
        ...head,
        stopSeq: stop?.seq ?? head.seq,
        entries: newest
          .toReversed()
          .map(({ body }) => JSON.parse(body) as Entry),
      }
    },
  }
}
