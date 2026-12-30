// The work of each thread in its folder: the commits and the files that its
// turns left, so a restart of the runner does not forget what is not pushed.
// runner/work owns the rules.
import { eq } from "drizzle-orm"
import { z } from "zod"

import { run } from "./run"
import { threadWork } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

const workFacts = z.object({
  /** The start of the first turn that no read covers yet, in ms, or null. */
  since: z.number().nullable(),
  /** When the last read that changed something began, in ms, or 0. */
  readAt: z.number(),
  /** False: the folder is in no git work tree. */
  git: z.boolean(),
  /** The last turn ran in plan mode. */
  plan: z.boolean(),
  /** The commits of the thread that a branch still holds, the oldest first. */
  commits: z.array(
    z.object({
      sha: z.string(),
      /** The author time and name, which an amend and a rebase keep. */
      author: z.string(),
      /** It never turns false again: a pushed commit cannot get lost. */
      pushed: z.boolean(),
      /** A turn of another thread ran in the folder at the same time. */
      shared: z.boolean(),
    }),
  ),
  /** The files with changes in no commit, as latin1 bytes. */
  paths: z.array(z.object({ path: z.string(), shared: z.boolean() })),
})
export type WorkFacts = z.infer<typeof workFacts>

export type ThreadWorkRows = {
  /** The facts of each thread that has some. A damaged row is left out. */
  list(): Map<string, WorkFacts>
  save(thread: string, facts: WorkFacts): void
  remove(thread: string): void
}

export function threadWorkRows(orm: BunSQLiteDatabase): ThreadWorkRows {
  return {
    list() {
      const found = new Map<string, WorkFacts>()
      for (const row of run(() => orm.select().from(threadWork).all())) {
        const facts = parsed(row.facts)
        if (facts !== null) found.set(row.thread, facts)
      }
      return found
    },
    save(thread, facts) {
      const row = { facts: JSON.stringify(facts) }
      run(() =>
        orm
          .insert(threadWork)
          .values({ thread, ...row })
          .onConflictDoUpdate({ target: threadWork.thread, set: row })
          .run(),
      )
    },
    remove(thread) {
      run(() =>
        orm.delete(threadWork).where(eq(threadWork.thread, thread)).run(),
      )
    },
  }
}

function parsed(text: string): WorkFacts | null {
  try {
    return workFacts.parse(JSON.parse(text))
  } catch {
    return null
  }
}
