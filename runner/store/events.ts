// What the runner remembers of its reads of GitHub (event triggers spec
// 5.6): which events it watches, and which ones start nothing more. It holds
// keys and times, and no title and no login.
import { and, eq, inArray, lt, notInArray } from "drizzle-orm"

import { run } from "./run"
import { eventReads, eventSeen, eventWatches } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/**
 * One thing that the runner watches in a repository. `place` says where a
 * failed check is looked for, and is empty for each other event.
 */
export type EventWatch = { event: string; place: string }

/** The place of the default branch. `:` and its name follow, when known. */
export const DEFAULT_PLACE = "default"

/** An event of a read, with each watch that finds it. */
export type FoundEvent = {
  key: string
  /** When it happened, in ms. Null for what is red now. */
  at: number | null
  watches: readonly EventWatch[]
}

/**
 * How far back the first read of a watch counts. The Mac can sleep between
 * the save of an automation and this read, and an event of that time must
 * start a run. The filter drops the ones from before the save, and an event
 * of 12h ago is too old to start a run (event triggers spec 5.8).
 */
export const FIRST_READ_BACK_MS = 12 * 60 * 60_000

export type EventRows = {
  /**
   * The keys of `found` that the clock must get. `watches` is each watch of
   * the repository, and `readAt` is when the read started.
   *
   * A watch with no row gets one, and this is its first read. An event from
   * more than `FIRST_READ_BACK_MS` before the first read is old, so its key
   * is written as seen, also when a later read finds it: a read holds only
   * what changed last, so an old pull request with a new comment comes in
   * late, and so does one that opens again.
   *
   * GitHub gives no time for a failed check, only that it is red now. So
   * what the first read finds red was red before. A red pull request that
   * comes back into a read has the time of its commit: from before the first
   * read, it is old.
   */
  unseen(
    repository: string,
    watches: readonly EventWatch[],
    found: readonly FoundEvent[],
    readAt: number,
  ): Set<string>
  /** Writes the keys that the clock took. */
  take(repository: string, keys: Iterable<string>): void
  /**
   * Removes the row of each watch that is not in `wanted`, and how the last
   * read went of a repository that is not. When the watch comes back, it
   * starts with a first read again. The keys stay, less the old ones of a
   * repository that nobody reads any more.
   */
  keep(wanted: ReadonlyMap<string, readonly EventWatch[]>): void
  /**
   * Removes the keys of a repository that are older than `KEEP_KEYS_MS`,
   * less the ones that its last read gave.
   */
  prune(repository: string, given: readonly string[]): void
}

/** How long a key stays that no read gives any more (spec 5.6, rule 5). */
export const KEEP_KEYS_MS = 90 * 24 * 60 * 60_000

const nameOf = ({ event, place }: EventWatch) => `${event}\n${place}`

/** The name of a watch, less the name of the default branch. */
const wantedName = ({ event, place }: EventWatch) =>
  nameOf({
    event,
    place: place.startsWith(`${DEFAULT_PLACE}:`) ? DEFAULT_PLACE : place,
  })

export function eventRows(
  orm: BunSQLiteDatabase,
  now: () => number,
): EventRows {
  function write(
    to: Pick<BunSQLiteDatabase, "insert">,
    repository: string,
    keys: Iterable<string>,
  ) {
    const seenAt = now()
    const rows = [...keys].map((key) => ({ key, repository, seenAt }))
    if (rows.length === 0) return
    run(() => to.insert(eventSeen).values(rows).onConflictDoNothing().run())
  }

  return {
    unseen(repository, watches, found, readAt) {
      return orm.transaction(
        (tx) => {
          const since = new Map(
            run(() =>
              tx
                .select()
                .from(eventWatches)
                .where(eq(eventWatches.repository, repository))
                .all(),
            ).map((row) => [nameOf(row), row.firstReadAt]),
          )
          const added = watches.filter((watch) => !since.has(nameOf(watch)))
          if (added.length > 0) {
            run(() =>
              tx
                .insert(eventWatches)
                .values(
                  added.map(({ event, place }) => ({
                    repository,
                    event,
                    place,
                    firstReadAt: readAt,
                  })),
                )
                .run(),
            )
          }
          const known = new Set(
            run(() =>
              tx
                .select({ key: eventSeen.key })
                .from(eventSeen)
                .where(
                  and(
                    eq(eventSeen.repository, repository),
                    inArray(
                      eventSeen.key,
                      found.map(({ key }) => key),
                    ),
                  ),
                )
                .all(),
            ).map(({ key }) => key),
          )
          const fresh = new Set<string>()
          const old = new Set<string>()
          for (const event of found) {
            if (known.has(event.key)) continue
            const isNew = event.watches.some((watch) => {
              const first = since.get(nameOf(watch))
              if (watch.event === "check.failed") {
                return (
                  first !== undefined &&
                  (event.at === null || event.at >= first)
                )
              }
              return (
                event.at === null ||
                event.at >= (first ?? readAt) - FIRST_READ_BACK_MS
              )
            })
            ;(isNew ? fresh : old).add(event.key)
          }
          write(tx, repository, old)
          return fresh
        },
        { behavior: "immediate" },
      )
    },

    take(repository, keys) {
      write(orm, repository, keys)
    },

    keep(wanted) {
      const names = new Map(
        [...wanted].map(([repository, watches]) => [
          repository,
          new Set(watches.map(wantedName)),
        ]),
      )
      orm.transaction(
        (tx) => {
          for (const row of run(() => tx.select().from(eventWatches).all())) {
            if (names.get(row.repository)?.has(wantedName(row))) continue
            run(() =>
              tx
                .delete(eventWatches)
                .where(
                  and(
                    eq(eventWatches.repository, row.repository),
                    eq(eventWatches.event, row.event),
                    eq(eventWatches.place, row.place),
                  ),
                )
                .run(),
            )
          }
          const repositories = [...wanted.keys()]
          run(() =>
            tx
              .delete(eventReads)
              .where(notInArray(eventReads.repository, repositories))
              .run(),
          )
          run(() =>
            tx
              .delete(eventSeen)
              .where(
                and(
                  notInArray(eventSeen.repository, repositories),
                  lt(eventSeen.seenAt, now() - KEEP_KEYS_MS),
                ),
              )
              .run(),
          )
        },
        { behavior: "immediate" },
      )
    },

    prune(repository, given) {
      run(() =>
        orm
          .delete(eventSeen)
          .where(
            and(
              eq(eventSeen.repository, repository),
              lt(eventSeen.seenAt, now() - KEEP_KEYS_MS),
              notInArray(eventSeen.key, [...given]),
            ),
          )
          .run(),
      )
    },
  }
}
