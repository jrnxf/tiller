// The work of each thread in its folder: the commits and the files that its
// turns left, so a restart of the runner does not forget what is not pushed.
// runner/work owns the rules.
import { eq } from "drizzle-orm"
import { z } from "zod"

import { run } from "./run"
import { threadWork } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** The work tree of a submodule, or absent for the repository of the folder. */
const repo = z.string().optional()

const workFacts = z.object({
  /** The start of the first turn that no read covers yet, in ms, or null. */
  since: z.number().nullable(),
  /** When the last read that changed something began, in ms, or 0. */
  readAt: z.number(),
  /** False: the folder is in no git work tree. */
  git: z.boolean(),
  /** The last turn ran in plan mode. */
  plan: z.boolean(),
  /** The commits of the thread, the oldest first. */
  commits: z.array(
    z.object({
      sha: z.string(),
      /** The author time and name, which an amend and a rebase keep. */
      author: z.string(),
      /**
       * `merged`: safe for ever. `remote`: a remote branch has it. `local`:
       * only this machine has it. `lost`: its remote branch was deleted with
       * no merge, and no branch here has it.
       */
      place: z.enum(["merged", "remote", "local", "lost"]),
      /** The remote ref that had it at the last read. */
      ref: z.string().optional(),
      /**
       * The push of the runner that brought it to the remote. That one writes
       * no remote ref, so it counts while `ref` is still at `was`, its commit
       * before the push, or null for no ref.
       */
      push: z
        .object({
          sha: z.string(),
          ref: z.string(),
          was: z.string().nullable(),
        })
        .optional(),
      repo,
      /** Another thread worked at the same time, so it can be of that one. */
      shared: z.boolean(),
    }),
  ),
  /**
   * The files with changes in no commit, as latin1 bytes: from the top of
   * the repository, or a full path for one in another work tree.
   */
  paths: z.array(z.object({ path: z.string(), repo, shared: z.boolean() })),
  /** The entries of the stash. */
  stashes: z.array(z.object({ sha: z.string(), repo, shared: z.boolean() })),
  /** The other work trees that the turns made or left work in. */
  sides: z.array(z.string()),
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
