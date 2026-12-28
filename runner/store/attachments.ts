// The rows of the attachment store (runner issue 09, spec 5.9 and 5.16). The
// bytes live in `attachments/` of the data folder, and runner/attachments
// owns them. This file reads and writes only the two tables.
import { and, eq, inArray, lt, notExists } from "drizzle-orm"

import { run } from "./run"
import { attachmentRefs, attachments } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** One stored file, as its row holds it. */
export type AttachmentRow = {
  /** The lowercase hex SHA-256 of the bytes. */
  id: string
  kind: "image" | "file"
  /** The media type of an image, or null for a file. */
  mediaType: string | null
  bytes: number
  width: number | null
  height: number | null
  /** The name of the first upload. */
  name: string
  /** When the first upload came, in ms. */
  uploadedAt: number
}

export type NewAttachmentRow = Omit<AttachmentRow, "uploadedAt">

export type AttachmentRows = {
  get(id: string): AttachmentRow | null
  /** The rows of these ids that exist, in no order. */
  many(ids: readonly string[]): AttachmentRow[]
  /**
   * Writes the row of a new file. For a known hash, it keeps the row and
   * marks the time of this upload, so the sweep keeps the file 24h more.
   * Gives back the row as the store holds it.
   */
  add(row: NewAttachmentRow, at: number): AttachmentRow
  /** The ids that no owner holds, and whose last upload came before `before`. */
  unheld(before: number): string[]
  /**
   * Removes the row of `id` when no owner holds it, its last upload came
   * before `before`, and no check of a draft pins it. True when it did.
   */
  remove(id: string, before: number): boolean
  /** Each id that has a row. */
  ids(): Set<string>
  /**
   * Keeps the sweep off these ids until the call it gives back runs: the
   * thread host pins the files of a draft from its check to its commit.
   */
  pin(ids: readonly string[]): () => void
}

function rowOf(row: typeof attachments.$inferSelect): AttachmentRow {
  return {
    id: row.hash,
    kind: row.kind === "image" ? "image" : "file",
    mediaType: row.mediaType,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    name: row.name,
    uploadedAt: row.uploadedAt,
  }
}

export function attachmentRows(orm: BunSQLiteDatabase): AttachmentRows {
  /** The count of pins of each id. */
  const pins = new Map<string, number>()

  function get(id: string): AttachmentRow | null {
    const row = run(() =>
      orm.select().from(attachments).where(eq(attachments.hash, id)).get(),
    )
    return row ? rowOf(row) : null
  }

  const unheldBefore = (before: number) =>
    and(
      lt(attachments.lastUploadAt, before),
      notExists(
        orm
          .select({ hash: attachmentRefs.hash })
          .from(attachmentRefs)
          .where(eq(attachmentRefs.hash, attachments.hash)),
      ),
    )

  return {
    get,

    many(ids) {
      if (ids.length === 0) return []
      const rows = run(() =>
        orm
          .select()
          .from(attachments)
          .where(inArray(attachments.hash, [...new Set(ids)]))
          .all(),
      )
      return rows.map(rowOf)
    },

    add(row, at) {
      return orm.transaction(
        (tx) => {
          run(() =>
            tx
              .insert(attachments)
              .values({
                hash: row.id,
                kind: row.kind,
                mediaType: row.mediaType,
                bytes: row.bytes,
                width: row.width,
                height: row.height,
                name: row.name,
                uploadedAt: at,
                lastUploadAt: at,
              })
              .onConflictDoUpdate({
                target: attachments.hash,
                set: { lastUploadAt: at },
              })
              .run(),
          )
          const stored = run(() =>
            tx
              .select()
              .from(attachments)
              .where(eq(attachments.hash, row.id))
              .get(),
          )
          if (!stored) throw new Error(`The store holds no file ${row.id}.`)
          return rowOf(stored)
        },
        { behavior: "immediate" },
      )
    },

    unheld(before) {
      const rows = run(() =>
        orm
          .select({ hash: attachments.hash })
          .from(attachments)
          .where(unheldBefore(before))
          .all(),
      )
      return rows.map((row) => row.hash).filter((id) => !pins.has(id))
    },

    remove(id, before) {
      if (pins.has(id)) return false
      const removed = run(() =>
        orm
          .delete(attachments)
          .where(and(eq(attachments.hash, id), unheldBefore(before)))
          .returning({ hash: attachments.hash })
          .all(),
      )
      return removed.length === 1
    },

    ids() {
      const rows = run(() =>
        orm.select({ hash: attachments.hash }).from(attachments).all(),
      )
      return new Set(rows.map((row) => row.hash))
    },

    pin(ids) {
      const own = [...new Set(ids)]
      for (const id of own) pins.set(id, (pins.get(id) ?? 0) + 1)
      let done = false
      return () => {
        if (done) return
        done = true
        for (const id of own) {
          const left = (pins.get(id) ?? 1) - 1
          if (left > 0) pins.set(id, left)
          else pins.delete(id)
        }
      }
    },
  }
}
