// The GitHub record of a chat and the write records of pr.open (interactive
// session 5.8, 6.3). The workspace row of a run keeps what the service last
// wrote on GitHub for its chat. A write record is stored before each move of
// a branch, so recovery after a crash compares the head of the branch with
// exact commits.

import { and, desc, eq, isNull, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { githubWrites, workspaces } from "./schema"
import { inTransaction, ormOf } from "./transaction"

/** What the service last wrote on GitHub for the chat of a run. */
export type GitHubRecord = {
  /** The repository of the chat. Null on a row from before migration 0043. */
  repository: string | null
  branch: string
  /** The number of the pull request of the chat, or null. */
  pullRequest: number | null
  /** The commit on GitHub that the service last wrote, or null. */
  branchHead: string | null
  /** The imported commit in the mirror whose tree `branchHead` holds. */
  pushedCommit: string | null
}

/** One call attempt of a run. */
export type WriteKey = { runId: string; toolUseId: string; attempt: number }

export type GitHubWrite = WriteKey & {
  repository: string
  branch: string
  importCommit: string
  /** Null when the create mode makes a new branch. */
  beforeOid: string | null
  afterOid: string
  done: boolean
}

/** The GitHub record of the workspace row of a run, or null with no row. */
export async function readGitHubRecord(
  db: Db,
  runId: string,
): Promise<GitHubRecord | null> {
  const rows = await run(
    db.orm
      .select({
        repository: workspaces.repository,
        branch: workspaces.branch,
        pullRequest: workspaces.pullRequest,
        branchHead: workspaces.branchHead,
        pushedCommit: workspaces.pushedCommit,
      })
      .from(workspaces)
      .where(eq(workspaces.runId, runId)),
  )
  return rows[0] ?? null
}

function toWrite(row: typeof githubWrites.$inferSelect): GitHubWrite {
  return {
    runId: row.runId,
    toolUseId: row.toolUseId,
    attempt: row.attempt,
    repository: row.repository,
    branch: row.branch,
    importCommit: row.importCommit,
    beforeOid: row.beforeOid,
    afterOid: row.afterOid,
    done: row.doneAt !== null,
  }
}

/** Stores the write record of a move before the move (step 7). */
export async function insertGitHubWrite(
  db: Db,
  write: Omit<GitHubWrite, "done">,
): Promise<void> {
  await run(
    db.orm.insert(githubWrites).values({
      runId: write.runId,
      toolUseId: write.toolUseId,
      attempt: write.attempt,
      repository: write.repository,
      branch: write.branch,
      importCommit: write.importCommit,
      beforeOid: write.beforeOid,
      afterOid: write.afterOid,
    }),
  )
}

/** The write record of one call attempt, or null. */
export async function getGitHubWrite(
  db: Db,
  key: WriteKey,
): Promise<GitHubWrite | null> {
  const rows = await run(
    db.orm
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.runId, key.runId),
          eq(githubWrites.toolUseId, key.toolUseId),
          eq(githubWrites.attempt, key.attempt),
        ),
      ),
  )
  return rows[0] === undefined ? null : toWrite(rows[0])
}

/**
 * The write record of the branch that is not done and whose head after is
 * `afterOid`: a move whose answer was lost, and which landed later (step 4).
 * The branch names its chat, so any run of the chat can find it.
 */
export async function findLateWrite(
  db: Db,
  target: { repository: string; branch: string; afterOid: string },
): Promise<GitHubWrite | null> {
  const rows = await run(
    db.orm
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.repository, target.repository),
          eq(githubWrites.branch, target.branch),
          eq(githubWrites.afterOid, target.afterOid),
          isNull(githubWrites.doneAt),
        ),
      )
      .orderBy(desc(githubWrites.createdAt))
      .limit(1),
  )
  return rows[0] === undefined ? null : toWrite(rows[0])
}

/**
 * Step 9, in one transaction: marks the write record done, and records its
 * head after and its imported commit in the workspace row of `runId`. With
 * `keepPushedCommit`, the row keeps its pushed commit. A row from before
 * migration 0043 gets the repository of the write too.
 */
export async function landGitHubWrite(
  db: Db,
  runId: string,
  write: GitHubWrite,
  options: { keepPushedCommit: boolean } = { keepPushedCommit: false },
): Promise<void> {
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    await run(
      tx
        .update(githubWrites)
        .set({ doneAt: sql`now()` })
        .where(
          and(
            eq(githubWrites.runId, write.runId),
            eq(githubWrites.toolUseId, write.toolUseId),
            eq(githubWrites.attempt, write.attempt),
            isNull(githubWrites.doneAt),
          ),
        ),
    )
    await run(
      tx
        .update(workspaces)
        .set({
          branchHead: write.afterOid,
          ...(options.keepPushedCommit
            ? {}
            : { pushedCommit: write.importCommit }),
          repository: sql`coalesce(${workspaces.repository}, ${write.repository})`,
        })
        .where(eq(workspaces.runId, runId)),
    )
  })
}

/** Records the number of the pull request of the chat in a workspace row. */
export async function setPullRequest(
  db: Db,
  runId: string,
  pullRequest: number,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ pullRequest })
      .where(eq(workspaces.runId, runId)),
  )
}
