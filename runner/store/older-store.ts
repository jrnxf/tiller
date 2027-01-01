// For the tests that fake a store of an older version: they undo what each
// later step added, so the step can add it again.
import type { Database } from "bun:sqlite"

/** Takes the settings of versions 28 (the automatic settling) and 33 out. */
export function dropSettleSettings(side: Database) {
  for (const column of [
    "settle_after_days",
    "settle_on_pull_request_end",
    "keep_open_pull_requests",
    "paired_devices_add_folders",
  ]) {
    side.exec(`ALTER TABLE settings DROP COLUMN ${column}`)
  }
}

/** Takes the last stop of the runner (version 34) out. */
export function dropLastStop(side: Database) {
  for (const column of ["run_started_at", "stopped_at"]) {
    side.exec(`ALTER TABLE runner DROP COLUMN ${column}`)
  }
}

/**
 * Takes the columns of the thread sections (versions 26 and 27) out, and the
 * written title (version 30) of the same table.
 */
export function dropSectionColumns(side: Database) {
  for (const column of [
    "settled_at",
    "settled_seq",
    "returned_at",
    "kept_seq",
    "snoozed_until",
    "snoozed_at",
    "written_title",
  ]) {
    side.exec(`ALTER TABLE threads DROP COLUMN ${column}`)
  }
}
