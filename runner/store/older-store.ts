// For the tests that fake a store of an older version: they undo what each
// later step added, so the step can add it again.
import type { Database } from "bun:sqlite"

/** Takes the columns of the thread sections (versions 26 and later) out. */
export function dropSectionColumns(side: Database) {
  for (const column of [
    "settled_at",
    "settled_seq",
    "returned_at",
    "kept_seq",
    "snoozed_until",
    "snoozed_at",
  ]) {
    side.exec(`ALTER TABLE threads DROP COLUMN ${column}`)
  }
}
