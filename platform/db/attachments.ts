// The queries of the attachments table (interactive session spec 5.5, 6.3).
// A row describes one upload. The bytes are in the data folder under
// attachments/<id>, and platform/attachments/ owns them.

import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  sum,
} from "drizzle-orm"

import { isFollowUpKind, isStepRetry } from "../runs/chain"
import { run, type Db, type Orm } from "./pool"
import { type TriggerKind } from "./runs"
import { attachments, runEvents, runs, workspaces } from "./schema"
import { ormOf } from "./transaction"

import type {
  AttachmentRef,
  Json,
  NoteEvent,
  SteerEvent,
} from "@jrnxf/tiller/chat/protocol"
import type { ImageType } from "@jrnxf/tiller/chat/server"
import type { PoolClient } from "pg"

export type AttachmentKind = "image" | "file"

export type AttachmentRecord = {
  id: string
  /** The run whose message sent it. Null while it is unsent. */
  runId: string | null
  /** The steer that sent it. Null for the first message of the run. */
  steerId: string | null
  /** The name from the browser. Only the UI shows it, as text. */
  name: string
  kind: AttachmentKind
  /** Set for an image only. */
  mediaType: ImageType | null
  bytes: number
  width: number | null
  height: number | null
  sha256: string
  createdAt: Date
  unsentSince: Date
  removedAt: Date | null
  /** The call of chat.show that showed it, or null for a file of the owner. */
  shownBy: string | null
}

type AttachmentRow = typeof attachments.$inferSelect

function toAttachment(row: AttachmentRow): AttachmentRecord {
  return {
    id: row.id,
    runId: row.runId,
    steerId: row.steerId,
    name: row.name,
    kind: row.kind as AttachmentKind,
    mediaType: row.mediaType as ImageType | null,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    sha256: row.sha256,
    createdAt: row.createdAt,
    unsentSince: row.unsentSince,
    removedAt: row.removedAt,
    shownBy: row.shownBy,
  }
}

/** The reference that an event keeps: never the bytes. */
export function toRef(record: AttachmentRecord): AttachmentRef {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    bytes: record.bytes,
  }
}

export async function insertAttachment(
  db: Db,
  row: {
    id: string
    name: string
    kind: AttachmentKind
    mediaType: ImageType | null
    bytes: number
    width: number | null
    height: number | null
    sha256: string
  },
): Promise<AttachmentRecord> {
  const [inserted] = await run(
    db.orm.insert(attachments).values(row).returning(),
  )
  if (inserted === undefined)
    throw new Error("The attachment row was not written.")
  return toAttachment(inserted)
}

export async function getAttachment(
  db: Db,
  id: string,
): Promise<AttachmentRecord | null> {
  const [row] = await run(
    db.orm.select().from(attachments).where(eq(attachments.id, id)),
  )
  return row === undefined ? null : toAttachment(row)
}

/** The rows of these ids, in the order of the ids. A missing id is left out. */
export async function listAttachments(
  db: Db,
  ids: readonly string[],
): Promise<AttachmentRecord[]> {
  if (ids.length === 0) return []
  const rows = await run(
    db.orm
      .select()
      .from(attachments)
      .where(inArray(attachments.id, [...ids])),
  )
  const byId = new Map(rows.map((row) => [row.id, toAttachment(row)]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}

/** The bytes of the uploads that no send names yet. */
export async function unsentBytes(db: Db): Promise<number> {
  const [row] = await run(
    db.orm
      .select({ total: sum(attachments.bytes).mapWith(Number) })
      .from(attachments)
      .where(and(isNull(attachments.runId), isNull(attachments.removedAt))),
  )
  return row?.total ?? 0
}

/**
 * The messages whose attachments the session of a run holds (spec 5.2,
 * 5.5): each message of the runs in `runs`, and the first message of the
 * runs in `firstOf`.
 */
export type ChatScope = { runs: string[]; firstOf: string[] }

/**
 * The scope of the chat of `runId`, with the row of the first run of its
 * chain locked, so two sends to one chat check its limits one after the
 * other (spec 5.2, 5.5). A retry from the step and a follow-up fork a
 * session, so they hold all of it. A retry from the start sends only the
 * first message of the run that it retries again.
 */
export async function lockChatIn(
  client: PoolClient,
  runId: string,
): Promise<ChatScope> {
  const orm = ormOf(client)
  const scope: ChatScope = { runs: [], firstOf: [] }
  const seen = new Set<string>()
  let id: string | null = runId
  while (id !== null && !seen.has(id)) {
    seen.add(id)
    const row = await chatRun(orm, id)
    if (row === undefined) break
    if (scope.runs.length === 0) {
      await run(
        orm
          .select({ id: runs.id })
          .from(runs)
          .where(eq(runs.id, row.chain))
          .for("update"),
      )
    }
    scope.runs.push(row.id)
    if (isStepRetry(row)) {
      id = row.retryOf
      continue
    }
    if (row.retryOf !== null) {
      scope.firstOf.push(await retryOrigin(orm, row.retryOf))
    }
    id = isFollowUpKind(row) ? row.continues : null
  }
  return scope
}

async function chatRun(orm: Orm, id: string) {
  const [row] = await run(
    orm
      .select({
        id: runs.id,
        kind: runs.triggerKind,
        detail: runs.triggerDetail,
        retryOf: runs.retryOf,
        continues: runs.continues,
        chain: runs.chain,
      })
      .from(runs)
      .where(eq(runs.id, id)),
  )
  if (row === undefined) return undefined
  return {
    ...row,
    trigger: { kind: row.kind as TriggerKind, detail: row.detail as Json },
  }
}

// The first run of the retries of `runId`: the run whose first message a
// retry from the start sends again.
async function retryOrigin(orm: Orm, runId: string): Promise<string> {
  // Drizzle 0.45 has no builder for a recursive query.
  const result = await run(
    orm.execute<{ id: string }>(sql`
      WITH RECURSIVE up (id, retry_of, depth) AS (
        SELECT id, retry_of, 0 FROM ${runs} WHERE id = ${runId}
        UNION ALL
        SELECT r.id, r.retry_of, up.depth + 1
        FROM up JOIN ${runs} r ON r.id = up.retry_of
      )
      SELECT id FROM up ORDER BY depth DESC LIMIT 1`),
  )
  return result.rows[0]?.id ?? runId
}

/**
 * Claims the unsent rows of `ids` for one message. Returns the rows that it
 * claimed: fewer than the ids when one is missing, removed or claimed by
 * another send, and then the caller rolls back.
 */
export async function claimAttachmentsIn(
  client: PoolClient,
  ids: readonly string[],
  message: { runId: string; steerId: string | null },
): Promise<AttachmentRecord[]> {
  if (ids.length === 0) return []
  const rows = await run(
    ormOf(client)
      .update(attachments)
      .set({
        runId: message.runId,
        steerId: message.steerId,
        position: sql`array_position(${sql.param([...ids])}::uuid[], ${attachments.id}) - 1`,
      })
      .where(
        and(
          inArray(attachments.id, [...ids]),
          isNull(attachments.runId),
          isNull(attachments.removedAt),
        ),
      )
      .returning(),
  )
  const byId = new Map(rows.map((row) => [row.id, toAttachment(row)]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}

export type ChatTotals = {
  images: number
  imageBytes: number
  fileBytes: number
}

/**
 * What the messages of these runs sent, for the limits of a chat. The files
 * that an agent showed do not count: they never reach the model.
 */
export async function chatTotalsIn(
  client: PoolClient,
  scope: ChatScope,
): Promise<ChatTotals> {
  if (scope.runs.length === 0 && scope.firstOf.length === 0) {
    return { images: 0, imageBytes: 0, fileBytes: 0 }
  }
  const held = [
    ...(scope.runs.length === 0
      ? []
      : [inArray(attachments.runId, scope.runs)]),
    ...(scope.firstOf.length === 0
      ? []
      : [
          and(
            inArray(attachments.runId, scope.firstOf),
            isNull(attachments.steerId),
          ),
        ]),
  ]
  const rows = await run(
    ormOf(client)
      .select({
        kind: attachments.kind,
        count: sql<number>`count(*)`.mapWith(Number),
        bytes: sum(attachments.bytes).mapWith(Number),
      })
      .from(attachments)
      .where(and(or(...held), isNull(attachments.shownBy)))
      .groupBy(attachments.kind),
  )
  const image = rows.find((row) => row.kind === "image")
  const file = rows.find((row) => row.kind === "file")
  return {
    images: image?.count ?? 0,
    imageBytes: image?.bytes ?? 0,
    fileBytes: file?.bytes ?? 0,
  }
}

/**
 * The bytes of the files that the agents of the chain of `runId` showed with
 * chat.show and that the sweep did not remove. The limit of a chat counts
 * them apart from the uploads of the owner.
 */
export async function shownBytesIn(
  client: PoolClient,
  runId: string,
): Promise<number> {
  const orm = ormOf(client)
  const chain = orm
    .select({ chain: runs.chain })
    .from(runs)
    .where(eq(runs.id, runId))
  const [row] = await run(
    orm
      .select({ total: sum(attachments.bytes).mapWith(Number) })
      .from(attachments)
      .innerJoin(runs, eq(runs.id, attachments.runId))
      .where(
        and(
          inArray(runs.chain, chain),
          isNull(attachments.removedAt),
          isNotNull(attachments.shownBy),
        ),
      ),
  )
  return row?.total ?? 0
}

/**
 * Marks the stored upload `id` as a file that the call `toolUseId` of the
 * run showed. It is sent from the start: the sweep of unsent uploads never
 * takes it.
 */
export async function markShownIn(
  client: PoolClient,
  id: string,
  shown: { runId: string; toolUseId: string },
): Promise<AttachmentRecord> {
  const [row] = await run(
    ormOf(client)
      .update(attachments)
      .set({ runId: shown.runId, shownBy: shown.toolUseId })
      .where(and(eq(attachments.id, id), isNull(attachments.runId)))
      .returning(),
  )
  if (row === undefined) throw new Error(`The upload ${id} is gone.`)
  return toAttachment(row)
}

/**
 * Gives back the attachments of steers that no message sent: a removed or a
 * dropped steer (spec 5.5). They are unsent again from now, and the rule
 * for unsent uploads applies.
 */
export async function releaseAttachments(
  db: Db,
  runId: string,
  steerIds: readonly string[],
): Promise<number> {
  if (steerIds.length === 0) return 0
  const rows = await run(
    db.orm
      .update(attachments)
      .set({
        runId: null,
        steerId: null,
        position: null,
        unsentSince: sql`now()`,
      })
      .where(
        and(
          eq(attachments.runId, runId),
          inArray(attachments.steerId, [...steerIds]),
          isNull(attachments.removedAt),
        ),
      )
      .returning({ id: attachments.id }),
  )
  return rows.length
}

/**
 * The attachments of the first message of each run, in the order of the
 * request that sent them. A retry sends the first message of the run that
 * it retries again, so it gets the attachments of the first run of its
 * retries (spec 5.5).
 */
export async function firstMessageAttachments(
  db: Db,
  runIds: readonly string[],
): Promise<Map<string, AttachmentRecord[]>> {
  const found = new Map<string, AttachmentRecord[]>()
  if (runIds.length === 0) return found
  // Drizzle 0.45 has no builder for a recursive query.
  const origins = await run(
    db.orm.execute<{ start: string; origin: string }>(sql`
      WITH RECURSIVE up (start, id, retry_of) AS (
        SELECT id, id, retry_of FROM ${runs}
        WHERE ${inArray(runs.id, [...runIds])}
        UNION ALL
        SELECT up.start, r.id, r.retry_of
        FROM up JOIN ${runs} r ON r.id = up.retry_of
      )
      SELECT start, id AS origin FROM up WHERE retry_of IS NULL`),
  )
  const originIds = [...new Set(origins.rows.map((row) => row.origin))]
  if (originIds.length === 0) return found
  const rows = await run(
    db.orm
      .select()
      .from(attachments)
      .where(
        and(
          inArray(attachments.runId, originIds),
          isNull(attachments.steerId),
          isNull(attachments.shownBy),
        ),
      )
      .orderBy(
        asc(attachments.position),
        asc(attachments.createdAt),
        asc(attachments.id),
      ),
  )
  const byOrigin = new Map<string, AttachmentRecord[]>()
  for (const row of rows) {
    const list = byOrigin.get(row.runId ?? "") ?? []
    list.push(toAttachment(row))
    byOrigin.set(row.runId ?? "", list)
  }
  for (const { start, origin } of origins.rows) {
    found.set(start, byOrigin.get(origin) ?? [])
  }
  return found
}

/**
 * The attachments of the notes that no stream has read: the notes after the
 * last run.start. The first message of a resume carries them again (spec
 * 5.5), as the answer of an approval takes the text of a note.
 */
export async function unreadNoteRefs(
  db: Db,
  runId: string,
): Promise<AttachmentRef[]> {
  const started = sql`(SELECT COALESCE(MAX(${runEvents.seq}), 0)
    FROM ${runEvents} WHERE ${runEvents.runId} = ${runId}
      AND ${runEvents.type} = 'run.start')`
  const rows = await run(
    db.orm
      .select({ event: runEvents.event })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          eq(runEvents.type, "note"),
          gt(runEvents.seq, started),
        ),
      )
      .orderBy(asc(runEvents.seq)),
  )
  return rows.flatMap((row) => (row.event as NoteEvent).attachments ?? [])
}

/**
 * The attachments of every steer and note in the log of a run that the owner
 * did not remove and that did not drop, one time per id, in order. A new fork
 * of a follow-up holds no message of the cut stream, so it sends them all.
 */
export async function keptSteerRefs(
  db: Db,
  runId: string,
): Promise<AttachmentRef[]> {
  const rows = await run(
    db.orm
      .select({ event: runEvents.event })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          inArray(runEvents.type, [
            "steer",
            "note",
            "steer.remove",
            "steer.drop",
          ]),
        ),
      )
      .orderBy(asc(runEvents.seq)),
  )
  const kept = new Map<string, AttachmentRef[]>()
  const gone = new Set<string>()
  for (const { event } of rows) {
    const one = event as SteerEvent | NoteEvent | { type: string; id: string }
    if ("attachments" in one && one.attachments && !kept.has(one.id)) {
      kept.set(one.id, one.attachments)
    } else if (one.type === "steer.remove" || one.type === "steer.drop") {
      gone.add(one.id)
    }
  }
  return [...kept].filter(([id]) => !gone.has(id)).flatMap(([, refs]) => refs)
}

/**
 * Marks the unsent uploads older than `before` removed (spec 5.5), and
 * returns their ids. A claim that runs at the same time waits for the row
 * lock, and the row it then sees has a run, so the update skips it.
 */
export async function removeUnsent(db: Db, before: Date): Promise<string[]> {
  const rows = await run(
    db.orm
      .update(attachments)
      .set({ removedAt: sql`now()` })
      .where(
        and(
          isNull(attachments.runId),
          isNull(attachments.removedAt),
          lt(attachments.unsentSince, before),
        ),
      )
      .returning({ id: attachments.id }),
  )
  return rows.map((row) => row.id)
}

/**
 * Marks the sent attachments removed whose chats are done with them (spec
 * 5.5), and returns their ids. Every run of a chat sends or holds its
 * attachments: a follow-up forks the session that holds them and takes over
 * the workspace with their files, and a retry is in the chat of the run that
 * it retries. So an attachment stays while a run of its chat has not ended,
 * or has a live or kept workspace. When no run of the chat had a workspace,
 * it stays `keepDays` after the last end.
 */
export async function removeSent(db: Db, keepDays: number): Promise<string[]> {
  const withUploads = db.orm
    .select({ chain: runs.chain })
    .from(attachments)
    .innerJoin(runs, eq(runs.id, attachments.runId))
    .where(isNull(attachments.removedAt))
  const verdict = db.orm
    .select({
      chain: runs.chain,
      live: sql<boolean>`bool_or(${runs.state} IN ('queued', 'running', 'waiting'))`.as(
        "live",
      ),
      kept: sql<boolean>`coalesce(bool_or(${workspaces.state} IN ('live', 'kept')), false)`.as(
        "kept",
      ),
      hadWorkspace: sql<boolean>`bool_or(${workspaces.runId} IS NOT NULL)`.as(
        "had_workspace",
      ),
      lastEnd: sql<Date | null>`max(${runs.endedAt})`.as("last_end"),
    })
    .from(runs)
    .leftJoin(workspaces, eq(workspaces.runId, runs.id))
    .where(inArray(runs.chain, withUploads))
    .groupBy(runs.chain)
    .as("verdict")
  const rows = await run(
    db.orm
      .update(attachments)
      .set({ removedAt: sql`now()` })
      .from(runs)
      .innerJoin(verdict, eq(verdict.chain, runs.chain))
      .where(
        and(
          eq(runs.id, attachments.runId),
          isNull(attachments.removedAt),
          sql`NOT ${verdict.live}`,
          sql`NOT ${verdict.kept}`,
          or(
            sql`${verdict.hadWorkspace}`,
            lt(
              verdict.lastEnd,
              sql`now() - make_interval(days => ${keepDays})`,
            ),
          ),
        ),
      )
      .returning({ id: attachments.id }),
  )
  return rows.map((row) => row.id)
}

/** The ids among `ids` that have a row that is not removed. */
export async function keptIds(
  db: Db,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await run(
    db.orm
      .select({ id: attachments.id })
      .from(attachments)
      .where(
        and(inArray(attachments.id, [...ids]), isNull(attachments.removedAt)),
      ),
  )
  return new Set(rows.map((row) => row.id))
}
