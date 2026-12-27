// The Drizzle schema of the tables that the queries in platform/db/ use.
//
// The SQL files in migrations/ own the tables. This file only describes them
// for the query builder, and nothing makes a migration from it. It describes
// every table, also the ones whose queries are still SQL. It started as the
// output of `drizzle-kit pull` on a migrated database, with these changes: a
// timestamp maps to a Date, as the `pg` driver gives it, a property has the
// name of its column, and json uses the column below. schema.test.ts fails
// when a column or a primary key differs.

import { sql } from "drizzle-orm"
import {
  bigint,
  customType,
  bigserial,
  boolean,
  doublePrecision,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"

import type {
  GitHubEvent,
  GitHubReadState,
  GitHubRepositoryState,
} from "@jrnxf/tiller/chat/protocol"

// The `pg` driver parses json itself. The json columns of Drizzle parse a
// string value again, so a stored JSON string "42" would come back as the
// number 42. This column keeps the value that the driver gives. A null value
// writes SQL NULL, not JSON null.
const json = customType<{ data: unknown; driverData: string }>({
  dataType: () => "json",
  toDriver: (value) => JSON.stringify(value),
})
// The `pg` driver gives a bytea as a Buffer and takes one.
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value),
  fromDriver: (value) => new Uint8Array(value),
})

export const serviceHeartbeat = pgTable("service_heartbeat", {
  id: integer("id").primaryKey(),
  beatAt: timestamp("beat_at", { withTimezone: true, mode: "date" }).notNull(),
})

export const machineSamples = pgTable("machine_samples", {
  at: timestamp("at", { withTimezone: true, mode: "date" }).primaryKey(),
  load1: doublePrecision("load1").notNull(),
  freeMemoryBytes: bigint("free_memory_bytes", { mode: "number" }).notNull(),
  diskFreeBytes: bigint("disk_free_bytes", { mode: "number" }),
  dbBytes: bigint("db_bytes", { mode: "number" }),
})

/** The Web Push subscriptions of the owner's devices (spec 5.12). */
export const pushSubscriptions = pgTable("push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  deviceId: uuid("device_id"),
})

/** The pushes about runner threads that the hub claimed (hub copy spec 5.11). */
export const threadPushClaims = pgTable(
  "thread_push_claims",
  {
    threadId: uuid("thread_id").notNull(),
    key: text("key").notNull(),
    at: timestamp("at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.threadId, table.key] })],
)

/** The push settings that the owner changed (hub copy spec 5.11). One row. */
export const pushSettings = pgTable("push_settings", {
  id: boolean("id").default(true).primaryKey(),
  threadEndSince: timestamp("thread_end_since", {
    withTimezone: true,
    mode: "date",
  }),
})

// The mark of each repository in the sidebar (migration 0077). An upload of
// the owner, or the icon file that the lookup read from the repository.
export const repositoryMarks = pgTable("repository_marks", {
  repository: text("repository").primaryKey(),
  source: text("source").notNull(),
  mediaType: text("media_type"),
  bytes: bytea("bytes"),
  path: text("path"),
  version: text("version"),
  checkedAt: timestamp("checked_at", { withTimezone: true, mode: "date" }),
  failedAt: timestamp("failed_at", { withTimezone: true, mode: "date" }),
})

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    agentId: text("agent_id").notNull(),
    deliveryId: text("delivery_id").notNull(),
    runId: uuid("run_id"),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    claimToken: uuid("claim_token").defaultRandom().notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.deliveryId] })],
)

/**
 * A credential of a paired device or runner (sign-in spec 5.10). The row holds
 * the SHA-256 digest of the credential, never the credential.
 */
export const accessCredentials = pgTable("access_credentials", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").$type<"device" | "runner">().notNull(),
  digest: text("digest").notNull().unique(),
  name: text("name").notNull(),
  client: text("client")
    .$type<"browser" | "mac-app" | "phone-app" | "runner">()
    .notNull(),
  runnerId: text("runner_id").unique(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  createdBy: uuid("created_by"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  lastAddress: text("last_address"),
})

/**
 * A one-time grant that makes one credential (sign-in spec 5.3). The row holds
 * the SHA-256 digest of the pairing code, never the code.
 */
export const accessPairings = pgTable("access_pairings", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").$type<"device" | "runner">().notNull(),
  digest: text("digest").notNull().unique(),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  expiresAt: timestamp("expires_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
  usedBy: uuid("used_by"),
})

/** The one row that names this hub (sign-in spec 5.8). */
export const hubIdentity = pgTable("hub_identity", {
  id: uuid("id").defaultRandom().primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

// --- The hub copy and the mailbox (hub copy spec 5.5) -----------------------

/** One runner that opened a line to the hub. */
export const hubRunners = pgTable("hub_runners", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  version: integer("version").notNull(),
  openedAt: timestamp("opened_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  heardAt: timestamp("heard_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  machine: json("machine"),
  /** What the runner named in its last `hello` (`RUNNER_FEATURES`). */
  features: json("features").$type<string[]>().default([]).notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true, mode: "date" }),
  /** The `change` of the last open or close of its line (hub copy issue 13). */
  lineChange: bigint("line_change", { mode: "number" }).default(0).notNull(),
})

/** The copy of one thread of a runner. */
export const threadCopies = pgTable("thread_copies", {
  threadId: uuid("thread_id").primaryKey(),
  runnerId: text("runner_id").notNull(),
  logId: text("log_id").notNull(),
  seq: integer("seq").default(0).notNull(),
  summary: json("summary").notNull(),
  state: json("state"),
  stateSeq: integer("state_seq").default(0).notNull(),
  /** The `since` of the last `state` frame, in ms. Null: the frame had none. */
  stateSince: bigint("state_since", { mode: "number" }),
  gaps: json("gaps"),
  change: bigint("change", { mode: "number" })
    .default(sql`nextval('thread_copy_changes')`)
    .notNull(),
  goneAt: timestamp("gone_at", { withTimezone: true, mode: "date" }),
})

/** The highest `change` of a gone copy that the hub removed. One row. */
export const threadCopyPurged = pgTable("thread_copy_purged", {
  id: boolean("id").default(true).primaryKey(),
  change: bigint("change", { mode: "number" }).default(0).notNull(),
})

/** One entry of the copy of a thread. */
export const threadEntries = pgTable(
  "thread_entries",
  {
    threadId: uuid("thread_id").notNull(),
    seq: integer("seq").notNull(),
    at: bigint("at", { mode: "number" }).notNull(),
    turn: text("turn"),
    type: text("type").notNull(),
    event: json("event").notNull(),
    extra: json("extra"),
  },
  (table) => [primaryKey({ columns: [table.threadId, table.seq] })],
)

/** One command in the mailbox of the hub. */
export const mailboxCommands = pgTable("mailbox_commands", {
  id: uuid("id").primaryKey(),
  threadId: uuid("thread_id").notNull(),
  runnerId: text("runner_id").notNull(),
  command: json("command").notNull(),
  state: text("state").notNull(),
  reason: json("reason"),
  at: bigint("at", { mode: "number" }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
  deviceId: uuid("device_id"),
  position: bigserial("position", { mode: "number" }).notNull(),
})

/** The seen mark of the hub for one thread. */
export const threadSeen = pgTable("thread_seen", {
  threadId: uuid("thread_id").primaryKey(),
  seq: integer("seq").notNull(),
})

/**
 * A file that an entry of a copied thread names (hub copy issue 10). The
 * sweep of `hub_files` keeps each file that a row names.
 */
export const threadFiles = pgTable(
  "thread_files",
  {
    threadId: uuid("thread_id").notNull(),
    sha256: text("sha256").notNull(),
  },
  (table) => [primaryKey({ columns: [table.threadId, table.sha256] })],
)

/** One file that an entry of a copy names. */
export const hubFiles = pgTable("hub_files", {
  sha256: text("sha256").primaryKey(),
  bytes: bigint("bytes", { mode: "number" }).notNull(),
  mediaType: text("media_type").notNull(),
  name: text("name"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  lastPutAt: timestamp("last_put_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

/** A saved prompt with a trigger (automations spec 5.1). */
export const automations = pgTable("automations", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  trigger: json("trigger").notNull(),
  state: text("state").default("active").notNull(),
  nextAt: timestamp("next_at", { withTimezone: true, mode: "date" }),
  runner: text("runner"),
  place: json("place"),
  result: text("result"),
  thread: uuid("thread"),
  provider: text("provider"),
  model: text("model"),
  effort: text("effort"),
  permissionMode: text("permission_mode"),
  quiet: boolean("quiet"),
  dailyCap: integer("daily_cap"),
  note: text("note"),
  noteAt: timestamp("note_at", { withTimezone: true, mode: "date" }),
  /** When the owner last cleared the note. No older note comes back. */
  noteClearedAt: timestamp("note_cleared_at", {
    withTimezone: true,
    mode: "date",
  }),
  madeBy: json("made_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
  /** The last resume or change of the trigger. No older event starts it. */
  eventsSince: timestamp("events_since", { withTimezone: true, mode: "date" }),
})

/** What the owner changed of the settings of automations. One row. */
export const automationSettings = pgTable("automation_settings", {
  id: boolean("id").default(true).primaryKey(),
  minGapMs: integer("min_gap_ms"),
  runsPerDay: integer("runs_per_day"),
  active: integer("active"),
  result: text("result"),
  quiet: boolean("quiet"),
  modes: json("modes").default({}).notNull(),
})

/** The history of an automation, by due time (automations spec 5.11). */
export const automationRuns = pgTable("automation_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  automationId: uuid("automation_id").notNull(),
  slotKey: text("slot_key"),
  dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }).notNull(),
  dueTo: timestamp("due_to", { withTimezone: true, mode: "date" }),
  count: integer("count").default(1).notNull(),
  outcome: text("outcome"),
  reason: text("reason"),
  detail: text("detail"),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
  endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
  lateMs: bigint("late_ms", { mode: "number" }),
  waitedMs: bigint("waited_ms", { mode: "number" }),
  waitsSince: timestamp("waits_since", { withTimezone: true, mode: "date" }),
  thread: uuid("thread"),
  command: uuid("command"),
  by: text("by").default("trigger").notNull(),
  /** How many events the row holds. Null for a due time and a "Run now". */
  events: integer("events"),
  eventWords: text("event_words"),
  catchUp: boolean("catch_up").default(false).notNull(),
})

/** Each event that an automation took (event triggers spec 5.7). */
export const automationEvents = pgTable(
  "automation_events",
  {
    automationId: uuid("automation_id").notNull(),
    key: text("key").notNull(),
    event: json("event").$type<GitHubEvent>().notNull(),
    at: timestamp("at", { withTimezone: true, mode: "date" }).notNull(),
    reportedAt: timestamp("reported_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    source: text("source").notNull(),
    run: uuid("run"),
    state: text("state").default("waits").notNull(),
  },
  (table) => [primaryKey({ columns: [table.automationId, table.key] })],
)

/** The GitHub sign-in of a runner (event triggers spec 5.11). */
export const runnerGithub = pgTable("runner_github", {
  runner: text("runner").primaryKey(),
  state: text("state").$type<GitHubReadState>().notNull(),
  readAt: timestamp("read_at", { withTimezone: true, mode: "date" }).notNull(),
  /** The owner has the push of this state. Only for one that has a push. */
  pushed: boolean("pushed").default(false).notNull(),
})

/** Each repository that a runner reads for its automations. */
export const runnerGithubRepositories = pgTable(
  "runner_github_repositories",
  {
    runner: text("runner").notNull(),
    repository: text("repository").notNull(),
    state: text("state").$type<GitHubRepositoryState>().notNull(),
    readAt: timestamp("read_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    /** As `pushed` of `runner_github`. */
    pushed: boolean("pushed").default(false).notNull(),
  },
  (table) => [primaryKey({ columns: [table.runner, table.repository] })],
)
