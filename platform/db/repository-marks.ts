// The mark of each repository in the sidebar (needs-you sidebar, issue 06).
// The source, in order: an upload of the owner, an icon file that the lookup
// read from the repository, else no row and the browser draws two letters.
// A lookup never replaces an upload: the write of a lookup skips an upload
// row in the same statement.

import { and, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm"
import { unionAll } from "drizzle-orm/pg-core"
import { createHash } from "node:crypto"

import { repositoryPattern } from "../repo/name"
import { copyRepository } from "./copy-reads"
import { run, type Db } from "./pool"
import { repositoryKey } from "./repository-key"
import { automations, repositoryMarks, threadCopies } from "./schema"

export type MarkSource = "upload" | "repo"

/** What the list says of one repository: no bytes. */
export type MarkSummary = {
  repository: string
  source: MarkSource | null
  /** The file of the repository that the lookup found. */
  path: string | null
  /** A hash of the bytes. Null when the repository has no image. */
  version: string | null
}

export type MarkImage = {
  mediaType: string
  bytes: Uint8Array
  version: string
}

/** A hash of the bytes of a mark, for its image URL. */
export const markVersion = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 16)

/** The name is an `owner/name`. False for null, and for another text. */
const isRepository = (name: SQL<string | null>) =>
  sql`${name} ~ ${repositoryPattern.source}`

/**
 * Each name of a repository, as often as it is written: the place of each
 * thread copy that is not gone, and the place and the event trigger of each
 * automation that is not deleted. A place with no name adds no row, and so
 * does a text of a runner that is not an `owner/name`.
 */
function writtenNames(db: Db) {
  const place = sql<string | null>`${automations.place}->>'repository'`
  const event = sql<
    string | null
  >`${automations.trigger}#>>'{filter,repository}'`
  return unionAll(
    db.orm
      .select({ name: copyRepository.as("name") })
      .from(threadCopies)
      .where(and(isNull(threadCopies.goneAt), isRepository(copyRepository))),
    db.orm
      .select({ name: place.as("name") })
      .from(automations)
      .where(and(isNull(automations.deletedAt), isRepository(place))),
    db.orm
      .select({ name: event.as("name") })
      .from(automations)
      .where(and(isNull(automations.deletedAt), isRepository(event))),
  )
}

/**
 * Each repository that a thread or an automation names, once by its
 * lowercase key, with one spelling. The trigger of an automation holds its
 * name in lowercase, so the first name in byte order wins: a capital sorts
 * before a small letter.
 */
function namedRepositories(db: Db) {
  const written = writtenNames(db).as("written_names")
  const key = sql<string>`lower(${written.name})`
  const names = db.orm
    .select({
      key: key.as("key"),
      name: sql<string>`min(${written.name} COLLATE "C")`.as("name"),
    })
    .from(written)
    .groupBy(key)
  // oxlint-disable-next-line tiller/drizzle-run -- a CTE: the reads below run it
  return db.orm.$with("repository_names").as(names)
}

/**
 * Each repository that a thread or an automation names, and each one with a
 * mark, by name: the list of the sidebar and of Settings. It reads no bytes.
 */
export async function listRepositoryMarks(db: Db): Promise<MarkSummary[]> {
  const names = namedRepositories(db)
  const rows = await run(
    db.orm
      .with(names)
      .select({
        name: names.name,
        repository: repositoryMarks.repository,
        source: repositoryMarks.source,
        path: repositoryMarks.path,
        version: repositoryMarks.version,
        checkedAt: repositoryMarks.checkedAt,
      })
      .from(names)
      .fullJoin(repositoryMarks, eq(repositoryMarks.repository, names.key)),
  )
  return rows
    .map((row): MarkSummary => ({
      repository: row.name ?? row.repository ?? "",
      ...summaryOf(row),
    }))
    .filter((mark) => mark.repository !== "")
    .toSorted((a, b) =>
      repositoryKey(a.repository).localeCompare(repositoryKey(b.repository)),
    )
}

/**
 * True when a thread or an automation names a repository: the sidebar then
 * shows a mark of it, and the page reads the list of the marks at its first
 * render. The read stops at the first name.
 */
export async function namesARepository(db: Db): Promise<boolean> {
  const rows = await run(writtenNames(db).limit(1))
  return rows.length > 0
}

/**
 * What the list says of the mark of one repository, with no name. A row of
 * a lookup whose every read failed says no more than no row.
 */
function summaryOf(row: {
  source: string | null
  path: string | null
  version: string | null
  checkedAt: Date | null
}): Omit<MarkSummary, "repository"> {
  const source = isMarkSource(row.source) ? row.source : null
  return {
    source: source === "repo" && row.checkedAt === null ? null : source,
    path: row.version === null ? null : row.path,
    version: row.version,
  }
}

/**
 * The mark of one repository as the list shows it, with no bytes, or null
 * when it has no row: the lookup compares it with what it read.
 */
export async function getMarkSummary(
  db: Db,
  repository: string,
): Promise<Omit<MarkSummary, "repository"> | null> {
  const [row] = await run(
    db.orm
      .select({
        source: repositoryMarks.source,
        path: repositoryMarks.path,
        version: repositoryMarks.version,
        checkedAt: repositoryMarks.checkedAt,
      })
      .from(repositoryMarks)
      .where(eq(repositoryMarks.repository, repositoryKey(repository))),
  )
  return row === undefined ? null : summaryOf(row)
}

/** The image of a repository, or null when it has none. */
export async function getRepositoryMark(
  db: Db,
  repository: string,
): Promise<MarkImage | null> {
  const [row] = await run(
    db.orm
      .select({
        mediaType: repositoryMarks.mediaType,
        bytes: repositoryMarks.bytes,
        version: repositoryMarks.version,
      })
      .from(repositoryMarks)
      .where(eq(repositoryMarks.repository, repositoryKey(repository))),
  )
  if (
    row === undefined ||
    row.mediaType === null ||
    row.bytes === null ||
    row.version === null
  ) {
    return null
  }
  return { mediaType: row.mediaType, bytes: row.bytes, version: row.version }
}

/** Stores an upload of the owner. It replaces any mark of the repository. */
export async function setUploadedMark(
  db: Db,
  repository: string,
  image: { mediaType: string; bytes: Uint8Array },
): Promise<void> {
  const values = {
    source: "upload",
    mediaType: image.mediaType,
    bytes: image.bytes,
    path: null,
    version: markVersion(image.bytes),
    checkedAt: new Date(),
    failedAt: null,
  }
  await run(
    db.orm
      .insert(repositoryMarks)
      .values({ repository: repositoryKey(repository), ...values })
      .onConflictDoUpdate({ target: repositoryMarks.repository, set: values }),
  )
}

/**
 * Removes the upload of a repository. True when one was there. A file of
 * the repository shows again after the next lookup.
 */
export async function deleteUploadedMark(
  db: Db,
  repository: string,
): Promise<boolean> {
  const removed = await run(
    db.orm
      .delete(repositoryMarks)
      .where(
        and(
          eq(repositoryMarks.repository, repositoryKey(repository)),
          eq(repositoryMarks.source, "upload"),
        ),
      )
      .returning({ repository: repositoryMarks.repository }),
  )
  return removed.length > 0
}

/**
 * Stores what a lookup found: a file of the repository, or null for none.
 * It skips a repository with an upload, in the same statement, so a lookup
 * that ends after an upload does not replace it. True when it wrote.
 */
export async function storeLookedUpMark(
  db: Db,
  repository: string,
  found: { path: string; mediaType: string; bytes: Uint8Array } | null,
  now: Date,
): Promise<boolean> {
  const values = {
    source: "repo",
    mediaType: found?.mediaType ?? null,
    bytes: found?.bytes ?? null,
    path: found?.path ?? null,
    version: found === null ? null : markVersion(found.bytes),
    checkedAt: now,
    failedAt: null,
  }
  const written = await run(
    db.orm
      .insert(repositoryMarks)
      .values({ repository: repositoryKey(repository), ...values })
      .onConflictDoUpdate({
        target: repositoryMarks.repository,
        set: values,
        setWhere: eq(repositoryMarks.source, "repo"),
      })
      .returning({ repository: repositoryMarks.repository }),
  )
  return written.length > 0
}

/**
 * Records a read of a repository that found the same file as before: only
 * the time changes, and no bytes move. It skips an upload.
 */
export async function touchLookedUpMark(
  db: Db,
  repository: string,
  now: Date,
): Promise<void> {
  await run(
    db.orm
      .update(repositoryMarks)
      .set({ checkedAt: now, failedAt: null })
      .where(
        and(
          eq(repositoryMarks.repository, repositoryKey(repository)),
          eq(repositoryMarks.source, "repo"),
        ),
      ),
  )
}

/**
 * Records a read of a repository that failed. A repository with no row
 * gets one with no bytes and no check time, so the list still shows no
 * mark. The mark of an earlier read stays. It skips an upload.
 */
export async function markLookupFailed(
  db: Db,
  repository: string,
  now: Date,
): Promise<void> {
  await run(
    db.orm
      .insert(repositoryMarks)
      .values({
        repository: repositoryKey(repository),
        source: "repo",
        failedAt: now,
      })
      .onConflictDoUpdate({
        target: repositoryMarks.repository,
        set: { failedAt: now },
        setWhere: eq(repositoryMarks.source, "repo"),
      }),
  )
}

/**
 * The repositories that a lookup must read, the oldest read first: each one
 * that a thread or an automation names with no mark yet, and each file of a
 * repository read before `staleBefore`. A read that failed after
 * `retryBefore` waits. Never one with an upload.
 */
export async function repositoriesToCheck(
  db: Db,
  due: { staleBefore: Date; retryBefore: Date },
  limit: number,
): Promise<string[]> {
  const names = namedRepositories(db)
  const rows = await run(
    db.orm
      .with(names)
      .select({ name: names.name })
      .from(names)
      .leftJoin(repositoryMarks, eq(repositoryMarks.repository, names.key))
      .where(
        or(
          isNull(repositoryMarks.repository),
          and(
            eq(repositoryMarks.source, "repo"),
            or(
              isNull(repositoryMarks.checkedAt),
              lt(repositoryMarks.checkedAt, due.staleBefore),
            ),
            or(
              isNull(repositoryMarks.failedAt),
              lt(repositoryMarks.failedAt, due.retryBefore),
            ),
          ),
        ),
      )
      .orderBy(sql`${repositoryMarks.checkedAt} ASC NULLS FIRST`, names.key)
      .limit(limit),
  )
  return rows.map((row) => row.name)
}

function isMarkSource(value: string | null): value is MarkSource {
  return value === "upload" || value === "repo"
}
