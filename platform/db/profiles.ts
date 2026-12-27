// The approved run profiles of the repositories (docs/specs/run-profile/spec.md
// 3.2). 0078_profiles.sql has the tables. Only the owner approves a profile,
// through the web app. No tool and no run can.

import { and, eq, inArray } from "drizzle-orm"

import {
  profileHash,
  PROFILE_FILE_NAMES,
  type ProfileFileName,
  type ProfileFiles,
} from "../profile/load"
import { run, type Db } from "./pool"
import { repositoryKey } from "./repository-key"
import { profiles, repositoryProfiles } from "./schema"
import { inTransaction, ormOf } from "./transaction"

/** An approved content of the profile files of a repository. */
export type ApprovedProfile = ProfileFiles & {
  repository: string
  hash: string
  approvedBy: string
  approvedAt: Date
}

/**
 * Stores the approval of the owner and makes it the current profile of the
 * repository, in one transaction. The hash must be the hash of the files: it
 * is the hash that the page showed, and the caller checks it against the
 * default branch first. An approval of content that was approved before
 * keeps its first row and makes it current again.
 */
export async function approveProfile(
  db: Db,
  approval: {
    repository: string
    hash: string
    files: ProfileFiles
    approvedBy: string
  },
): Promise<void> {
  const { files, hash } = approval
  if (profileHash(files) !== hash) {
    throw new Error("The hash of the approval is not the hash of its files.")
  }
  const repository = repositoryKey(approval.repository)
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    await run(
      tx
        .insert(profiles)
        .values({
          repository,
          hash,
          fileName: files.fileName,
          profile: files.profile,
          containerfile: files.containerfile,
          approvedBy: approval.approvedBy,
        })
        .onConflictDoNothing(),
    )
    const updatedAt = new Date()
    await run(
      tx
        .insert(repositoryProfiles)
        .values({ repository, hash, updatedAt })
        .onConflictDoUpdate({
          target: repositoryProfiles.repository,
          set: { hash, updatedAt },
        }),
    )
  })
}

/**
 * Ends the current approval of a repository, so its runs use the platform
 * defaults: the owner approved the removal of its profile files. Only when
 * the current approval still has this hash, the hash that the page showed:
 * one statement compares and deletes, so a newer approval is never lost.
 * The `profiles` rows stay, as workspaces name them. True when the approval
 * ended.
 */
export async function clearApprovedProfile(
  db: Db,
  repository: string,
  hash: string,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .delete(repositoryProfiles)
      .where(
        and(
          eq(repositoryProfiles.repository, repositoryKey(repository)),
          eq(repositoryProfiles.hash, hash),
        ),
      )
      .returning({ hash: repositoryProfiles.hash }),
  )
  return rows.length > 0
}

/** The current approved profile of a repository, or null for none. */
export async function getApprovedProfile(
  db: Db,
  repository: string,
): Promise<ApprovedProfile | null> {
  const [row] = await run(
    db.orm
      .select({ profile: profiles })
      .from(repositoryProfiles)
      .innerJoin(
        profiles,
        and(
          eq(profiles.repository, repositoryProfiles.repository),
          eq(profiles.hash, repositoryProfiles.hash),
        ),
      )
      .where(eq(repositoryProfiles.repository, repositoryKey(repository))),
  )
  return row === undefined ? null : approvedOf(row.profile)
}

/**
 * The current approved profile of each repository that has one, or of only
 * the given repositories, with the time it became current. The limits of the
 * runs and the room of the machine read them (spec 3.4), and the sidebar
 * checks each one against the pool.
 */
export async function listApprovedProfiles(
  db: Db,
  repositories?: readonly string[],
): Promise<(ApprovedProfile & { currentSince: Date })[]> {
  if (repositories !== undefined && repositories.length === 0) return []
  const rows = await run(
    db.orm
      .select({ profile: profiles, since: repositoryProfiles.updatedAt })
      .from(repositoryProfiles)
      .innerJoin(
        profiles,
        and(
          eq(profiles.repository, repositoryProfiles.repository),
          eq(profiles.hash, repositoryProfiles.hash),
        ),
      )
      .where(
        repositories === undefined
          ? undefined
          : inArray(repositoryProfiles.repository, [
              ...new Set(repositories.map(repositoryKey)),
            ]),
      ),
  )
  return rows.map((row) => ({
    ...approvedOf(row.profile),
    currentSince: row.since,
  }))
}

/**
 * An approved profile of a repository by its hash, current or not. A resume
 * reads the profile of its run with it, and the image build reads the
 * content of a swept image.
 */
export async function getProfile(
  db: Db,
  repository: string,
  hash: string,
): Promise<ApprovedProfile | null> {
  const [row] = await run(
    db.orm
      .select()
      .from(profiles)
      .where(
        and(
          eq(profiles.repository, repositoryKey(repository)),
          eq(profiles.hash, hash),
        ),
      ),
  )
  return row === undefined ? null : approvedOf(row)
}

function approvedOf(row: typeof profiles.$inferSelect): ApprovedProfile {
  if (!isFileName(row.fileName)) {
    throw new Error(`An approved profile has the file name ${row.fileName}.`)
  }
  return {
    repository: row.repository,
    hash: row.hash,
    fileName: row.fileName,
    profile: row.profile,
    containerfile: row.containerfile,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
  }
}

function isFileName(name: string): name is ProfileFileName {
  return (PROFILE_FILE_NAMES as readonly string[]).includes(name)
}
