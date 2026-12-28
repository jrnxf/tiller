// How the reads of GitHub for the automations go (event triggers spec 5.11):
// the sign-in, and the last read of each repository. `toldAt` is the last
// news to the owner of a state that only the owner can end. `keep` of
// ./events.ts removes the repositories that nobody reads any more.
import { eq } from "drizzle-orm"

import { run } from "./run"
import { eventReads, eventSignIn } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

export type EventRead = typeof eventReads.$inferSelect
export type EventSignIn = Omit<typeof eventSignIn.$inferSelect, "id">

export type EventReadRows = {
  /** Null before the first word of the loop. */
  signIn(): EventSignIn | null
  setSignIn(signIn: EventSignIn): void
  /** The last read of a repository, or null with none. */
  get(repository: string): EventRead | null
  set(read: EventRead): void
}

export function eventReadRows(orm: BunSQLiteDatabase): EventReadRows {
  return {
    signIn: () => run(() => orm.select().from(eventSignIn).get()) ?? null,

    setSignIn(set) {
      run(() =>
        orm
          .insert(eventSignIn)
          .values({ id: 1, ...set })
          .onConflictDoUpdate({ target: eventSignIn.id, set })
          .run(),
      )
    },

    get: (repository) =>
      run(() =>
        orm
          .select()
          .from(eventReads)
          .where(eq(eventReads.repository, repository))
          .get(),
      ) ?? null,

    set(read) {
      run(() =>
        orm
          .insert(eventReads)
          .values(read)
          .onConflictDoUpdate({ target: eventReads.repository, set: read })
          .run(),
      )
    },
  }
}
