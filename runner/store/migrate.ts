// The schema version of the store, and the steps that reach it. The version
// lives in the database as `PRAGMA user_version`.
import { and, eq, sql } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

import { canHoldMark, realFolder } from "../repositories/path"
import { run } from "./run"
import { attachmentRefs, entries, threads } from "./schema"

import type { Database } from "bun:sqlite"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/**
 * The oldest SQLite that the steps run on: version 1 makes `STRICT` tables
 * (3.37.0). On macOS, Bun loads the SQLite of the system, and macOS 13, the
 * oldest that the desktop app runs on, gives 3.39.5.
 */
export const SQLITE_FLOOR = "3.37.0"

/**
 * The reason that SQLite `version` cannot hold the store, or null when it
 * can. The parts compare as numbers, so 3.4.0 is older than 3.37.0.
 */
export function sqliteFloorProblem(version: string): string | null {
  const have = version.split(".").map(Number)
  const need = SQLITE_FLOOR.split(".").map(Number)
  for (const [place, part] of need.entries()) {
    const found = have[place] ?? 0
    if (found > part) return null
    if (found < part) {
      return `The store needs SQLite ${SQLITE_FLOOR} or later, and this runner loaded SQLite ${version}.`
    }
  }
  return null
}

// Version 1: the tables of runner spec 5.2. Each one matches ./schema.ts.
const VERSION_1 = `
CREATE TABLE threads (
  id TEXT PRIMARY KEY NOT NULL,
  log_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  place TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  recoveries INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE entries (
  thread TEXT NOT NULL,
  seq INTEGER NOT NULL,
  turn TEXT,
  body TEXT NOT NULL,
  PRIMARY KEY (thread, seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE receipts (
  thread TEXT NOT NULL,
  command TEXT NOT NULL,
  body TEXT NOT NULL,
  receipt TEXT NOT NULL,
  PRIMARY KEY (thread, command)
) STRICT, WITHOUT ROWID;
CREATE TABLE queued (
  thread TEXT NOT NULL,
  place INTEGER NOT NULL,
  turn TEXT,
  message TEXT,
  PRIMARY KEY (thread, place),
  CHECK ((place = 0) = (turn IS NOT NULL)),
  CHECK ((place = 0) = (message IS NULL))
) STRICT, WITHOUT ROWID;
CREATE TABLE driver (
  thread TEXT PRIMARY KEY NOT NULL,
  data TEXT,
  process_group INTEGER,
  process_started_at INTEGER
) STRICT;
`

// Version 2: the `runner` table. It holds one row, the id of this runner,
// which the store makes at its first open. The fixed key keeps it one row.
const VERSION_2 = `
CREATE TABLE runner (
  key INTEGER PRIMARY KEY NOT NULL CHECK (key = 1),
  id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`

// Version 3: the `pull_requests` table of the watch (tools for threads spec
// 5.12).
const VERSION_3 = `
CREATE TABLE pull_requests (
  thread TEXT NOT NULL,
  repository TEXT NOT NULL,
  number INTEGER NOT NULL,
  linked_by TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  read TEXT NOT NULL,
  read_at INTEGER,
  auto_fix INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  merge_mark INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (thread, repository, number)
) STRICT, WITHOUT ROWID;
`

// Version 4: the head commit that the owner approved for the runner's own
// merge when green mark, so the mark survives a restart (spec 5.9).
const VERSION_4 = `
ALTER TABLE pull_requests ADD COLUMN approved_head TEXT;
`

// Version 5: the attachment store (runner issue 09, spec 5.16). A ref names
// no foreign key: an owner of then could be no thread, and the sweep reads refs
// before it removes a file.
const VERSION_5 = `
CREATE TABLE attachments (
  hash TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  media_type TEXT,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  name TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL,
  last_upload_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE attachment_refs (
  owner TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (owner, hash)
) STRICT, WITHOUT ROWID;
CREATE INDEX attachment_refs_hash ON attachment_refs (hash);
`

// Version 6: auto-fix of a failed check (tools for threads issue 07). The
// `settings` table holds one row, made here, with the default of each new
// pull request. `fix_head` is the head commit of the last fix notice of a
// pull request, so one commit gets one notice.
const VERSION_6 = `
CREATE TABLE settings (
  key INTEGER PRIMARY KEY NOT NULL CHECK (key = 1),
  auto_fix INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO settings (key) VALUES (1);
ALTER TABLE pull_requests ADD COLUMN fix_head TEXT;
`

// Version 7: the seen mark of each thread (protocol 5.16).
const VERSION_7 = `
ALTER TABLE threads ADD COLUMN seen_seq INTEGER NOT NULL DEFAULT 0;
`

// Version 8: the age of the state of each thread (protocol 5.17, the
// summary facts). The host sets both columns at its first load. The four
// facts of the log are not columns: the host folds them from the log, which
// it reads at load in any case.
const VERSION_8 = `
ALTER TABLE threads ADD COLUMN state_name TEXT;
ALTER TABLE threads ADD COLUMN state_since INTEGER;
`

// Version 9: the runner switches of Settings (desktop shell spec 5.14): the
// keep-awake and "resume a cut turn" on the settings row, and the override of
// "resume a cut turn" for each repository. A repository with no row takes the
// default of the settings row.
const VERSION_9 = `
ALTER TABLE settings ADD COLUMN keep_awake TEXT NOT NULL DEFAULT 'power'
  CHECK (keep_awake IN ('off', 'power', 'battery'));
ALTER TABLE settings ADD COLUMN resume_cut_turn INTEGER NOT NULL DEFAULT 1;
CREATE TABLE repository_settings (
  repository TEXT PRIMARY KEY NOT NULL,
  resume_cut_turn INTEGER NOT NULL
) STRICT;
`

// Version 10: the log search (thread protocol 5.22). `search_rows` holds the
// text of each entry with text to find, with the id `(key << 32) | seq` and
// the key of the thread in `search_threads`. The FTS5 table reads its text
// from `search_rows` (external content), and the triggers keep the two in
// step, so a delete always gives FTS5 the text that it indexed. The step
// fills `search_rows` from the entries that the store holds already, with
// the same text as `searchText` and `titleText` of chat/protocol/search.ts.
// It needs SQLite 3.34.0 for the trigram tokenizer, and no later feature.
// To go back to version 9: `PRAGMA user_version = 9;` is enough, because the
// step drops its own tables and triggers when it runs. A dev store may hold
// the tables from when this step had an earlier number. The step drops them
// first, so a second run builds the search from the entries, the same as a
// first run. A kept table would keep stale title rows and the rows of
// deleted threads. Only a store from when this step was number 8 rebuilds
// correctly. A store from when it was number 9 is at version 9 without the
// real step 9 (no `repository_settings`), so the next open fails with "no
// such table: repository_settings". Delete such a store.
const VERSION_10 = `
DROP TRIGGER IF EXISTS search_rows_insert;
DROP TRIGGER IF EXISTS search_rows_delete;
DROP TRIGGER IF EXISTS search_rows_update;
DROP TABLE IF EXISTS search_index;
DROP TABLE IF EXISTS search_rows;
DROP TABLE IF EXISTS search_trash;
DROP TABLE IF EXISTS search_threads;
CREATE TABLE search_threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread TEXT NOT NULL UNIQUE,
  title_seq INTEGER
) STRICT;
CREATE TABLE search_rows (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL
) STRICT;
CREATE TABLE search_trash (
  key INTEGER PRIMARY KEY
) STRICT;
CREATE VIRTUAL TABLE search_index USING fts5(
  text,
  content = 'search_rows',
  content_rowid = 'id',
  tokenize = 'trigram'
);
INSERT OR IGNORE INTO search_threads (thread) SELECT id FROM threads ORDER BY id;
UPDATE search_threads SET title_seq = (
  SELECT seq FROM entries
  WHERE entries.thread = search_threads.thread
    AND json_extract(body, '$.event.type') IN ('thread.start', 'thread.update')
    AND typeof(json_extract(body, '$.event.title')) = 'text'
  ORDER BY seq DESC
  LIMIT 1
);
UPDATE search_threads SET title_seq = NULL
WHERE (
  SELECT json_extract(body, '$.event.title') FROM entries
  WHERE entries.thread = search_threads.thread
    AND entries.seq = search_threads.title_seq
) = '';
INSERT OR IGNORE INTO search_rows (id, text)
SELECT (search_threads.id << 32) | found.seq, found.text FROM (
  SELECT thread, seq, CASE json_extract(body, '$.event.type')
    WHEN 'user.message' THEN json_extract(body, '$.event.text')
    WHEN 'step.end' THEN iif(
      json_extract(body, '$.event.kind') = 'tool',
      NULL,
      json_extract(body, '$.event.text')
    )
    WHEN 'question' THEN iif(
      json_type(body, '$.event.questions') != 'array',
      NULL,
      (SELECT group_concat(json_extract(item.value, '$.question'), char(10))
      FROM json_each(body, '$.event.questions') AS item
      WHERE typeof(json_extract(item.value, '$.question')) = 'text')
    )
  END AS text
  FROM entries
) AS found
JOIN search_threads ON search_threads.thread = found.thread
WHERE typeof(found.text) = 'text' AND found.text != '';
INSERT OR IGNORE INTO search_rows (id, text)
SELECT (search_threads.id << 32) | search_threads.title_seq,
  json_extract(entries.body, '$.event.title')
FROM search_threads
JOIN entries ON entries.thread = search_threads.thread
  AND entries.seq = search_threads.title_seq;
INSERT INTO search_index (search_index) VALUES ('rebuild');
CREATE TRIGGER search_rows_insert AFTER INSERT ON search_rows BEGIN
  INSERT INTO search_index (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER search_rows_delete AFTER DELETE ON search_rows BEGIN
  INSERT INTO search_index (search_index, rowid, text)
  VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER search_rows_update AFTER UPDATE ON search_rows BEGIN
  INSERT INTO search_index (search_index, rowid, text)
  VALUES ('delete', old.id, old.text);
  INSERT INTO search_index (rowid, text) VALUES (new.id, new.text);
END;
`

// Version 11: the ACP agents of the owner (more drivers spec 5.10), and
// the receipts of the commands of the runner itself (`acp_agent.add` and
// `acp_agent.remove`). A receipt keeps an HMAC of its command
// (`./receipt-key.ts`), not the command: an add holds the environment of
// the agent, and a remove must leave no copy of it. `modes` and `models`
// hold the lists of the last session of the agent, as JSON text, or null
// before one. A step runs by its place in STEPS, so a dev store from an
// earlier build of this branch skipped each step of main that took the
// number of this one. Delete such a store: it opens, but it is broken.
const VERSION_11 = `
CREATE TABLE IF NOT EXISTS acp_agents (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  command TEXT NOT NULL,
  args TEXT NOT NULL,
  env TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  modes TEXT,
  models TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS runner_receipts (
  command TEXT PRIMARY KEY NOT NULL,
  digest TEXT NOT NULL,
  receipt TEXT NOT NULL
) STRICT;
`

// Version 12: "Pause new runs" (runner issue 17). A pause survives a
// restart. To go back to version 11: `ALTER TABLE settings DROP COLUMN
// paused; PRAGMA user_version = 11;`. A step runs by its place in STEPS. A
// dev store from an earlier build of this branch that has `paused` at version
// 10 or 11 fails at open with "duplicate column name: paused": delete it. A
// store that an earlier build left at version 12 is correct.
const VERSION_12 = `
ALTER TABLE settings ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
`

// Version 13: an index of the turn starts of each log (thread protocol 5.13
// and 5.14). The tail read and the history pages find the first entry of
// each turn from it, and read no body. To go back to version 12: `DROP
// INDEX entries_turn; PRAGMA user_version = 12;`. IF NOT EXISTS lets the
// step run on a store that holds the index already. A dev store from an
// earlier build of this branch, when this step had a lower number, skipped
// the steps of main that took that number: delete such a store.
const VERSION_13 = `
CREATE INDEX IF NOT EXISTS entries_turn ON entries (thread, turn, seq);
`

// Version 14: the `repositories` table of the trust mark (runner spec 5.11
// and 5.16), and the marks of the first start of this round. A step runs by
// its place in STEPS, so a dev store from an earlier build of this branch
// skipped each step of main that took the number of this one. Delete such a
// store: it opens, but it is broken.
const VERSION_14_TABLE = `
CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY NOT NULL,
  folder TEXT NOT NULL UNIQUE,
  repository TEXT,
  added_at INTEGER NOT NULL,
  trusted_at INTEGER,
  read_at INTEGER
) STRICT;
`

// Version 15: the `worktrees` table of the worktree place (runner spec 5.12
// and 5.16). To go back to version 14: `DROP TABLE worktrees; PRAGMA
// user_version = 14;`. A step runs by its place in STEPS, so a dev store
// from an earlier build of this branch, when this step had another number,
// skipped the step of main that took that number. Delete such a store: it
// opens, but it is broken.
const VERSION_15 = `
CREATE TABLE IF NOT EXISTS worktrees (
  thread TEXT PRIMARY KEY NOT NULL,
  main TEXT NOT NULL,
  folder TEXT NOT NULL,
  branch TEXT NOT NULL,
  base TEXT NOT NULL,
  snapshot TEXT,
  removed_at INTEGER
) STRICT;
`

// Version 16: the hash of the setup steps that the owner approved, in the row
// of a repository (runner issue 30). To go back to version 15: `ALTER TABLE
// repositories DROP COLUMN setup_hash; PRAGMA user_version = 15;`. A step
// runs by its place in STEPS, so a dev store from an earlier build of this
// branch, when this step had another number, skipped the step of main that
// took that number. Delete such a store: it opens, but it is broken.
const VERSION_16 = `
ALTER TABLE repositories ADD COLUMN setup_hash TEXT;
`

// Version 17: the approvals of the git shell settings of a repository
// (runner spec 5.11). A row approves one exact text of one key in one config
// file, at its real absolute path, and `files` pins the content of each path
// of the command that a thread can write. To go back to version 16: `DROP
// TABLE approved_commands; PRAGMA user_version = 16;`. A step runs by its
// place in STEPS, so a dev store from an earlier build of this branch, when
// this step had another number, skipped the step of main that took that
// number. Delete such a store: it opens, but it is broken.
const VERSION_17 = `
CREATE TABLE IF NOT EXISTS approved_commands (
  id TEXT PRIMARY KEY NOT NULL,
  file TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  files TEXT NOT NULL,
  UNIQUE (file, key, value)
) STRICT;
`

// Version 18: what the runner remembers of its reads of GitHub (event
// triggers spec 5.6). To go back to version 17: `DROP TABLE event_watches;
// DROP TABLE event_seen; PRAGMA user_version = 17;`. A step runs by its
// place in STEPS, so a dev store from an earlier build of this branch, when
// this step had another number, skipped the step of main that took that
// number. Delete such a store: it opens, but it is broken.
const VERSION_18 = `
CREATE TABLE IF NOT EXISTS event_watches (
  repository TEXT NOT NULL,
  event TEXT NOT NULL,
  place TEXT NOT NULL,
  first_read_at INTEGER NOT NULL,
  PRIMARY KEY (repository, event, place)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS event_seen (
  key TEXT PRIMARY KEY NOT NULL,
  repository TEXT NOT NULL,
  seen_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`

// Version 19: the pairings and the paired devices (no server spec 5.2). Each
// row holds the SHA-256 digest of its secret, never the secret. To go back to
// version 18: `DROP TABLE pairings; DROP TABLE devices; PRAGMA user_version =
// 18;`, and each device pairs again. A step runs by its place in STEPS, so a
// dev store from an earlier build of this branch, when this step had another
// number, skipped the step of main that took that number. Delete such a
// store: it opens, but it is broken.
const VERSION_19 = `
CREATE TABLE IF NOT EXISTS pairings (
  digest TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  client TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  made_at INTEGER NOT NULL,
  last_used_at INTEGER
) STRICT;
`

// Version 20: the automations, their history, their GitHub events and
// settings, and the last tick of the clock (no server spec 5.8). To go back to
// version 19: `DROP TABLE automations; DROP TABLE automation_runs; DROP TABLE
// automation_events; DROP TABLE automation_settings; DROP TABLE
// automation_clock; PRAGMA user_version = 19;`, and the automations are gone. A
// step runs by its place in STEPS, so a dev store from an earlier build of
// this branch, when this step had another number, skipped the step of main
// that took that number. Delete such a store: it opens, but it is broken.
const VERSION_20 = `
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'run')),
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'ended')),
  next_at INTEGER,
  place TEXT,
  result TEXT CHECK (result IN ('new_thread', 'continue', 'fresh_session')),
  thread TEXT,
  provider TEXT,
  model TEXT,
  effort TEXT,
  permission_mode TEXT,
  quiet INTEGER,
  daily_cap INTEGER,
  note TEXT,
  note_at INTEGER,
  note_cleared_at INTEGER,
  made_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  events_since INTEGER,
  CHECK (kind <> 'run' OR (provider IS NOT NULL AND model IS NOT NULL
    AND permission_mode IS NOT NULL AND result IS NOT NULL)),
  CHECK (next_at IS NULL OR (state = 'active' AND deleted_at IS NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS automations_next ON automations (next_at);
CREATE UNIQUE INDEX IF NOT EXISTS automations_name_of_thread
  ON automations (json_extract(made_by, '$.thread'), kind, name)
  WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY NOT NULL,
  automation_id TEXT NOT NULL,
  slot_key TEXT,
  due_at INTEGER NOT NULL,
  due_to INTEGER,
  count INTEGER NOT NULL,
  outcome TEXT CHECK (outcome IN
    ('ran', 'quiet', 'failed', 'skipped', 'missed', 'waits')),
  reason TEXT,
  detail TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  late_ms INTEGER,
  waited_ms INTEGER,
  waits_since INTEGER,
  told_at INTEGER,
  thread TEXT,
  turn TEXT,
  sends TEXT,
  "by" TEXT NOT NULL CHECK ("by" IN ('trigger', 'owner')),
  events INTEGER,
  event_words TEXT,
  catch_up INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS automation_runs_slot
  ON automation_runs (automation_id, slot_key);
CREATE INDEX IF NOT EXISTS automation_runs_due
  ON automation_runs (automation_id, due_at);
CREATE INDEX IF NOT EXISTS automation_runs_outcome
  ON automation_runs (outcome);
CREATE TABLE IF NOT EXISTS automation_events (
  automation_id TEXT NOT NULL,
  key TEXT NOT NULL,
  event TEXT NOT NULL,
  at INTEGER NOT NULL,
  reported_at INTEGER NOT NULL,
  run TEXT,
  state TEXT NOT NULL CHECK (state IN ('waits', 'sent', 'missed', 'skipped')),
  PRIMARY KEY (automation_id, key)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS automation_events_run ON automation_events (run);
CREATE INDEX IF NOT EXISTS automation_events_state
  ON automation_events (state, automation_id);
CREATE TABLE IF NOT EXISTS automation_settings (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  min_gap_ms INTEGER,
  runs_per_day INTEGER,
  active INTEGER,
  result TEXT CHECK (result IN ('new_thread', 'continue', 'fresh_session')),
  quiet INTEGER,
  modes TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS automation_clock (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  last_tick_at INTEGER NOT NULL
) STRICT;
`

// Version 21: the push of a reminder that nobody took yet, and an index for
// each thing that a run still sends (no server spec 5.8). To go back to
// version 20: `DROP INDEX automation_runs_sends; DROP INDEX
// automation_runs_tells; ALTER TABLE automation_runs DROP COLUMN tells; PRAGMA
// user_version = 20;`. A step runs by its place in STEPS, so a dev store from
// an earlier build of this branch, when this step had another number, skipped
// the step of main that took that number. Delete such a store: it opens, but
// it is broken.
const VERSION_21 = `
ALTER TABLE automation_runs ADD COLUMN tells TEXT;
CREATE INDEX IF NOT EXISTS automation_runs_sends
  ON automation_runs (due_at, id) WHERE sends IS NOT NULL;
CREATE INDEX IF NOT EXISTS automation_runs_tells
  ON automation_runs (due_at, id) WHERE tells IS NOT NULL;
`

// Version 22: how the reads of GitHub go, and what the owner heard of it
// (event triggers spec 5.11). To go back to version 21: `DROP TABLE
// event_reads; DROP TABLE event_sign_in; PRAGMA user_version = 21;`, and the
// owner can hear of a lost sign-in once more. A step runs by its place in
// STEPS, so a dev store from an earlier build of this branch, when this step
// had another number, skipped the step of main that took that number. Delete
// such a store: it opens, but it is broken.
const VERSION_22 = `
CREATE TABLE IF NOT EXISTS event_reads (
  repository TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  told_at INTEGER
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS event_sign_in (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  state TEXT NOT NULL,
  told_at INTEGER
) STRICT;
`

// Version 23: the push of this runner (no server spec 5.6): the subscription of
// each device, the facts that it sent already and the pushes that wait for
// their next try. To go back to version 22: `DROP TABLE push_subscriptions;
// DROP TABLE push_claims; DROP TABLE push_retries; PRAGMA user_version = 22;`,
// and each device turns its notifications on again.
const VERSION_23 = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
  device TEXT PRIMARY KEY NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  origin TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  reported_at INTEGER,
  thread_ends_since INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS push_claims (
  key TEXT PRIMARY KEY NOT NULL,
  at INTEGER NOT NULL,
  sent INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS push_retries (
  id TEXT PRIMARY KEY NOT NULL,
  device TEXT NOT NULL,
  notice TEXT NOT NULL,
  fact TEXT,
  tries INTEGER NOT NULL,
  at INTEGER NOT NULL
) STRICT;
`

// Version 24: the keys of the writes of automations that a device sent (no
// server spec 5.5), so a repeat of a lost answer has no second effect. To go
// back to version 23: `DROP TABLE automation_receipts; PRAGMA user_version =
// 23;`. A store from an earlier build of the branch of this step can miss a
// step of main: delete that store.
const VERSION_24 = `
CREATE TABLE IF NOT EXISTS automation_receipts (
  key TEXT PRIMARY KEY NOT NULL,
  automation TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`

/**
 * The `repositories` table as version 14 made it. A step writes the columns
 * of its own version: Drizzle names each column of a table in an insert, and
 * a later column is not there yet.
 */
const repositoriesV14 = sqliteTable("repositories", {
  id: text("id").primaryKey(),
  folder: text("folder").notNull().unique(),
  repository: text("repository"),
  addedAt: integer("added_at").notNull(),
  trustedAt: integer("trusted_at"),
  readAt: integer("read_at"),
})

/**
 * The marks of the first start of this round (runner spec 5.11). The owner
 * ran a thread in each folder of the places of the threads, so each one gets
 * a mark, at its real path. The step marks only a folder strictly below the
 * home folder that the owner owns and that no other user can write, and
 * that does not hold the temp folder (`canHoldMark`): a mark covers each
 * folder below it, so a mark on a shared folder such as `/tmp` would trust
 * a folder that another user makes there. A folder that is gone gets no
 * row. The step runs once, when the store reaches version 14, so it never
 * marks a folder again.
 */
function markFirstFolders(orm: BunSQLiteDatabase, now: number) {
  const rows = run(() =>
    orm.select({ place: threads.place }).from(threads).all(),
  )
  const folders = new Set<string>()
  for (const row of rows) {
    let folder: unknown
    try {
      folder = (JSON.parse(row.place) as { folder?: unknown }).folder
    } catch {
      continue
    }
    if (typeof folder !== "string" || folder === "") continue
    const real = realFolder(folder)
    if (real === null || canHoldMark(real, { underHome: true }) !== null)
      continue
    folders.add(real)
  }
  for (const folder of folders) {
    run(() =>
      orm
        .insert(repositoriesV14)
        .values({
          id: crypto.randomUUID(),
          folder,
          repository: null,
          addedAt: now,
          trustedAt: now,
          readAt: null,
        })
        .onConflictDoNothing()
        .run(),
    )
  }
}

/**
 * Version 25: the holds of the hub go, with the line to it (no server spec,
 * issue 19). The hub had no table: its rows are the refs of the owner `hub`,
 * and with no line nothing takes one back, so the sweep would keep those
 * files with no end. A file that a thread holds too keeps the ref of the
 * thread. To go back to version 24: `PRAGMA user_version = 24;` is enough. A
 * store from an earlier build of the branch of this step can miss a step of
 * main: delete that store.
 */
function dropHubHolds(orm: BunSQLiteDatabase) {
  run(() =>
    orm.delete(attachmentRefs).where(eq(attachmentRefs.owner, "hub")).run(),
  )
}

// Version 26: the settle of a thread and its return (thread sections spec
// 4.1). To go back to version 25: `ALTER TABLE threads DROP COLUMN
// settled_at;`, the same for `settled_seq`, `returned_at` and `kept_seq`, and
// `PRAGMA user_version = 25;`. A store from an earlier build of the branch of
// this step can miss a step of main: delete that store.
const VERSION_26 = `
ALTER TABLE threads ADD COLUMN settled_at INTEGER;
ALTER TABLE threads ADD COLUMN settled_seq INTEGER;
ALTER TABLE threads ADD COLUMN returned_at INTEGER;
ALTER TABLE threads ADD COLUMN kept_seq INTEGER;
`

/** The threads as version 26 holds them: the columns that its step uses. */
const threadsV26 = sqliteTable("threads", {
  id: text("id").primaryKey(),
  lastSeq: integer("last_seq").notNull(),
  archived: integer("archived", { mode: "boolean" }).notNull(),
  stateName: text("state_name"),
  settledAt: integer("settled_at"),
  settledSeq: integer("settled_seq"),
})

/** A thread with no entry for this long is old at the update. */
const OLD_THREAD_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Settles each old thread once (thread sections spec 4.7), at the time of its
 * last entry. Without it, each old thread is in the active list after the
 * update. The last `seq` stands for the news: it is never under it.
 */
function settleOldThreads(orm: BunSQLiteDatabase, now: number) {
  const rows = run(() =>
    orm
      .select({
        id: threadsV26.id,
        seq: threadsV26.lastSeq,
        state: threadsV26.stateName,
        at: sql<number | null>`json_extract(${entries.body}, '$.at')`,
      })
      .from(threadsV26)
      .innerJoin(
        entries,
        and(
          eq(entries.thread, threadsV26.id),
          eq(entries.seq, threadsV26.lastSeq),
        ),
      )
      .where(eq(threadsV26.archived, false))
      .all(),
  )
  for (const { id, seq, state, at } of rows) {
    if (state === "running" || state === "waiting") continue
    if (at === null || at > now - OLD_THREAD_MS) continue
    run(() =>
      orm
        .update(threadsV26)
        .set({ settledAt: at, settledSeq: seq })
        .where(eq(threadsV26.id, id))
        .run(),
    )
  }
}

// Version 27: the snooze of a thread (thread sections spec 4.1). To go back to
// version 26: `ALTER TABLE threads DROP COLUMN snoozed_until;`, the same for
// `snoozed_at`, and `PRAGMA user_version = 26;`.
const VERSION_27 = `
ALTER TABLE threads ADD COLUMN snoozed_until INTEGER;
ALTER TABLE threads ADD COLUMN snoozed_at INTEGER;
`

// Version 28: the settings of the automatic settling (thread sections spec
// 4.6). To go back to version 27: `ALTER TABLE settings DROP COLUMN
// settle_after_days;`, the same for `settle_on_pull_request_end` and
// `keep_open_pull_requests`, and `PRAGMA user_version = 27;`.
const VERSION_28 = `
ALTER TABLE settings ADD COLUMN settle_after_days INTEGER DEFAULT 7;
ALTER TABLE settings ADD COLUMN settle_on_pull_request_end INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN keep_open_pull_requests INTEGER NOT NULL DEFAULT 0;
`

// Version 29: the last plan limits of each provider (more drivers spec 5.8). To
// go back to version 28: `DROP TABLE plan_limits;` and `PRAGMA user_version =
// 28;`. IF NOT EXISTS: a test fakes an older store from one of this version.
const VERSION_29 = `
CREATE TABLE IF NOT EXISTS plan_limits (
  provider TEXT PRIMARY KEY,
  account TEXT,
  windows TEXT NOT NULL
) STRICT;
`

// Version 30: the title that the agent wrote for a thread (thread screens spec
// 5.2). To go back to version 29: `ALTER TABLE threads DROP COLUMN
// written_title;` and `PRAGMA user_version = 29;`.
const VERSION_30 = `
ALTER TABLE threads ADD COLUMN written_title TEXT;
`

// Version 31: the work that each thread left in its folder. To go back to
// version 30: `DROP TABLE thread_work;` and `PRAGMA user_version = 30;`. Then
// a worktree is read again, and another thread shows under Done.
const VERSION_31 = `
CREATE TABLE IF NOT EXISTS thread_work (
  thread TEXT PRIMARY KEY,
  facts TEXT NOT NULL
) STRICT;
`

// Version 32: the log search has no thinking text (thread protocol 5.22). The
// step removes the rows of the thinking steps and builds the index again. It
// drops the trigger of a delete first, because a removal of each row from the
// index costs more than one build. To go back to version 31: `PRAGMA
// user_version = 31;` is enough: a search then finds no thinking of before.
const VERSION_32 = `
DROP TRIGGER IF EXISTS search_rows_delete;
DELETE FROM search_rows WHERE id IN (
  SELECT (search_threads.id << 32) | entries.seq
  FROM entries
  JOIN search_threads ON search_threads.thread = entries.thread
  WHERE json_extract(entries.body, '$.event.type') = 'step.end'
    AND json_extract(entries.body, '$.event.kind') = 'thinking'
);
INSERT INTO search_index (search_index) VALUES ('rebuild');
CREATE TRIGGER search_rows_delete AFTER DELETE ON search_rows BEGIN
  INSERT INTO search_index (search_index, rowid, text)
  VALUES ('delete', old.id, old.text);
END;
`

// Version 33: "Paired devices may add folders" (runner spec 5.11), off at
// first. To go back to version 32: `ALTER TABLE settings DROP COLUMN
// paired_devices_add_folders;` and `PRAGMA user_version = 32;`.
const VERSION_33 = `
ALTER TABLE settings ADD COLUMN paired_devices_add_folders INTEGER NOT NULL DEFAULT 0;
`

// Version 34: the start and the normal stop of the last run (runner spec
// 5.5). To go back to version 33: `ALTER TABLE runner DROP COLUMN
// run_started_at;`, `ALTER TABLE runner DROP COLUMN stopped_at;` and `PRAGMA
// user_version = 33;`.
const VERSION_34 = `
ALTER TABLE runner ADD COLUMN run_started_at INTEGER;
ALTER TABLE runner ADD COLUMN stopped_at INTEGER;
`

// Version 35: the subscription of the phone app of each device (phone app spec
// 5.5). To go back to version 34: `DROP TABLE apple_push_subscriptions;` and
// `PRAGMA user_version = 34;`. Each phone then has no alert until its app opens.
// A step runs by its place in STEPS, so a dev store from an earlier build of
// this branch, when this step was version 34, skipped the step of main that
// took the number: delete it.
const VERSION_35 = `
CREATE TABLE IF NOT EXISTS apple_push_subscriptions (
  device TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL,
  topic TEXT NOT NULL,
  key TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  reported_at INTEGER,
  thread_ends_since INTEGER
) STRICT;
`

// Version 36: the Live Activity of each phone (phone app spec 5.6). To go back
// to version 35: `DROP TABLE live_activities;` and `PRAGMA user_version = 35;`.
// An open activity then turns grey on the phone, and iOS ends it.
const VERSION_36 = `
CREATE TABLE IF NOT EXISTS live_activities (
  device TEXT PRIMARY KEY,
  start_token TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL,
  topic TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  activity TEXT,
  token TEXT,
  token_at INTEGER,
  started_at INTEGER,
  told TEXT,
  told_at INTEGER
) STRICT;
`

/** One step: SQL text, or a function that runs in the same transaction. */
type Step = string | ((orm: BunSQLiteDatabase, now: number) => void)

// The step to each version, in order: STEPS[n] takes version n to n + 1.
export const STEPS: readonly Step[][] = [
  [VERSION_1],
  [VERSION_2],
  [VERSION_3],
  [VERSION_4],
  [VERSION_5],
  [VERSION_6],
  [VERSION_7],
  [VERSION_8],
  [VERSION_9],
  [VERSION_10],
  [VERSION_11],
  [VERSION_12],
  [VERSION_13],
  [VERSION_14_TABLE, markFirstFolders],
  [VERSION_15],
  [VERSION_16],
  [VERSION_17],
  [VERSION_18],
  [VERSION_19],
  [VERSION_20],
  [VERSION_21],
  [VERSION_22],
  [VERSION_23],
  [VERSION_24],
  [dropHubHolds],
  [VERSION_26, settleOldThreads],
  [VERSION_27],
  [VERSION_28],
  [VERSION_29],
  [VERSION_30],
  [VERSION_31],
  [VERSION_32],
  [VERSION_33],
  [VERSION_34],
  [VERSION_35],
  [VERSION_36],
]

/** The schema version that this code reads and writes: the last step. */
export const SCHEMA_VERSION = STEPS.length

/**
 * The statements of a step, each one without its closing `;`. The scan skips
 * strings, quoted names and comments, so a `;` inside them does not end a
 * statement. The body of a trigger holds `;` too: it ends at the `END` that
 * closes it, and a `CASE ... END` inside it does not count. A part with only
 * comments and white space is not a statement.
 */
function statementsOf(step: string): string[] {
  const found: string[] = []
  let start = 0
  let words: string[] = []
  let cases = 0
  let code = false
  let at = 0
  function finish(end: number): void {
    const text = step.slice(start, end).trim()
    if (code) found.push(text)
    start = end + 1
    words = []
    cases = 0
    code = false
  }
  while (at < step.length) {
    const char = step.charAt(at)
    const pair = step.slice(at, at + 2)
    if (pair === "--") {
      const end = step.indexOf("\n", at)
      at = end === -1 ? step.length : end
    } else if (pair === "/*") {
      const end = step.indexOf("*/", at + 2)
      at = end === -1 ? step.length : end + 2
    } else if (char === "'" || char === '"' || char === "`" || char === "[") {
      // A doubled quote inside is two quotes in a row, so the scan reads it
      // as the end of one text and the start of the next. A name in brackets
      // ends at the first `]`.
      const end = step.indexOf(char === "[" ? "]" : char, at + 1)
      at = end === -1 ? step.length : end + 1
      code = true
    } else if (/[A-Za-z_]/.test(char)) {
      code = true
      const word = /^[A-Za-z_0-9]+/.exec(step.slice(at))?.[0] ?? char
      const upper = word.toUpperCase()
      if (upper === "CASE") cases += 1
      else if (upper === "END" && cases > 0) cases -= 1
      else words.push(upper)
      at += word.length
    } else {
      if (char.trim() !== "" && char !== ";") code = true
      if (char === ";") {
        const trigger =
          words[0] === "CREATE" && words.slice(1, 3).includes("TRIGGER")
        if (!trigger || words.at(-1) === "END") finish(at)
      }
      at += 1
    }
  }
  finish(step.length)
  return found
}

// On Bun 1.4.3, `exec` with several statements does not throw when a statement
// before the last one fails at run time (a constraint, a trigger `RAISE`, a
// malformed JSON text), and it runs the statements after it. Bun 1.4.4 throws.
// So the migration runs one statement at a time, and a failure stops it. A
// function part stays as it is.
const partsOf = (step: Step[]): Step[] =>
  step.flatMap((part): Step[] =>
    typeof part === "string" ? statementsOf(part) : [part],
  )

/**
 * Brings the database to the version of the last step, in one transaction,
 * through each step after its version. A database of a newer version stays as it is, and
 * the call throws: this code would write rows that the newer one does not
 * expect. A SQLite older than `SQLITE_FLOOR` throws too, before any step.
 * `now` is the clock of the store. A test gives fewer `steps`, for the store
 * of an older runner.
 */
export function migrate(
  client: Database,
  orm: BunSQLiteDatabase,
  now: () => number,
  steps: readonly Step[][] = STEPS,
): void {
  const target = steps.length
  // `get` of a raw query gives the values of the row, so read it with `all`.
  function version(): number {
    const [row] = run(() =>
      orm.all<{ user_version: number }>(sql`PRAGMA user_version`),
    )
    const found = row?.user_version ?? 0
    if (found > target) {
      throw new Error(
        `The store has schema version ${found}, and this runner knows ${target}.`,
      )
    }
    return found
  }
  const [loaded] = run(() =>
    orm.all<{ version: string }>(sql`SELECT sqlite_version() AS version`),
  )
  const problem = sqliteFloorProblem(loaded?.version ?? "0")
  if (problem !== null) throw new Error(problem)
  if (version() === target) return
  client
    .transaction(() => {
      // Read again under the write lock: another process can open the same
      // file and migrate it first.
      for (const step of steps.slice(version())) {
        for (const statement of partsOf(step)) {
          if (typeof statement !== "string") {
            statement(orm, now())
            continue
          }
          // `prepare` reads one statement, and its text is that statement. A
          // split that left two in one part would run the second one with no
          // check on 1.4.3, so the text must match.
          const prepared = client.prepare(statement)
          if (String(prepared).replace(/;\s*$/, "") !== statement) {
            throw new Error(
              `A store step statement holds more than one statement: ${statement.slice(0, 80)}`,
            )
          }
          try {
            prepared.run()
          } finally {
            prepared.finalize()
          }
        }
      }
      client.exec(`PRAGMA user_version = ${target}`)
    })
    .immediate()
}
