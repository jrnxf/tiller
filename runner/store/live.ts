// The rows of the Live Activity of each phone (phone app spec 5.6): its token to
// start one, and the activity that is open. Each write about an activity names
// it, so a late answer about an old one changes nothing.
import { and, eq, ne } from "drizzle-orm"

import { run } from "./run"
import { devices, liveActivities } from "./schema"

import type { PhoneCounts } from "@jrnxf/tiller/chat/client/threads/phone-counts"
import type { SQL } from "drizzle-orm"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

export type LiveRow = typeof liveActivities.$inferSelect
export type LiveAddress = Pick<
  LiveRow,
  "device" | "startToken" | "environment" | "topic" | "madeAt"
>

export type LiveRows = {
  list(): LiveRow[]
  of(device: string): LiveRow | null
  /**
   * Writes the token to start of a phone. Its open activity stays, unless the
   * app is another build: that one cannot reach it. A phone that paired again
   * has the same token under a new device, so the old row goes. False when no
   * device has the id.
   */
  put(address: LiveAddress): boolean
  /** Deletes the row. With `startToken`, only while it still has this one. */
  remove(device: string, startToken?: string): void
  /** Claims a new activity, before its start goes out. */
  begin(
    device: string,
    activity: string,
    told: { counts: PhoneCounts; at: number },
  ): void
  /** False when the device has no such activity open. */
  setToken(
    device: string,
    activity: string,
    token: { token: string; at: number },
  ): boolean
  /** Forgets the token. With `token`, only while it is still this one. */
  dropToken(device: string, activity: string, token?: string): void
  /** Writes the counts that the phone has now. */
  tell(
    device: string,
    activity: string,
    told: { counts: PhoneCounts; at: number },
  ): void
  /** The activity is over. */
  end(device: string, activity: string): void
}

const NONE = {
  activity: null,
  token: null,
  tokenAt: null,
  startedAt: null,
  told: null,
  toldAt: null,
} satisfies Partial<LiveRow>

const one = (device: string, activity: string) =>
  and(eq(liveActivities.device, device), eq(liveActivities.activity, activity))

export function liveRows(orm: BunSQLiteDatabase): LiveRows {
  const set = (values: Partial<LiveRow>, where: SQL | undefined): boolean =>
    run(() =>
      orm
        .update(liveActivities)
        .set(values)
        .where(where)
        .returning({ device: liveActivities.device })
        .all(),
    ).length > 0

  return {
    list: () => run(() => orm.select().from(liveActivities).all()),

    of: (device) =>
      run(() =>
        orm
          .select()
          .from(liveActivities)
          .where(eq(liveActivities.device, device))
          .get(),
      ) ?? null,

    put(address) {
      const { device, environment, startToken, topic } = address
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
              .delete(liveActivities)
              .where(
                and(
                  eq(liveActivities.startToken, startToken),
                  ne(liveActivities.device, device),
                ),
              )
              .run(),
          )
          const old = run(() =>
            tx
              .select()
              .from(liveActivities)
              .where(eq(liveActivities.device, device))
              .get(),
          )
          const isSameApp =
            old?.environment === environment && old.topic === topic
          run(() =>
            tx
              .insert(liveActivities)
              .values(address)
              .onConflictDoUpdate({
                target: liveActivities.device,
                set: isSameApp ? address : { ...address, ...NONE },
              })
              .run(),
          )
          return true
        },
        { behavior: "immediate" },
      )
    },

    remove(device, startToken) {
      run(() =>
        orm
          .delete(liveActivities)
          .where(
            and(
              eq(liveActivities.device, device),
              startToken === undefined
                ? undefined
                : eq(liveActivities.startToken, startToken),
            ),
          )
          .run(),
      )
    },

    begin(device, activity, { at, counts }) {
      set(
        { ...NONE, activity, startedAt: at, told: counts, toldAt: at },
        eq(liveActivities.device, device),
      )
    },

    setToken: (device, activity, { at, token }) =>
      set({ token, tokenAt: at }, one(device, activity)),

    dropToken(device, activity, token) {
      set(
        { token: null, tokenAt: null },
        and(
          one(device, activity),
          token === undefined ? undefined : eq(liveActivities.token, token),
        ),
      )
    },

    tell(device, activity, { at, counts }) {
      set({ told: counts, toldAt: at }, one(device, activity))
    },

    end(device, activity) {
      set(NONE, one(device, activity))
    },
  }
}
