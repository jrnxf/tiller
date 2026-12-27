// The Drizzle schema of the tables that the queries in platform/db/ use.
//
// The SQL files in migrations/ own the tables. This file only describes them
// for the query builder, and nothing makes a migration from it. It describes
// every table, also the ones whose queries are still SQL, and not the view
// usage_samples. It started as the output of `drizzle-kit pull` on a migrated
// database, with these changes: a timestamp maps to a Date, as the `pg` driver
// gives it (not schedule_slots.claimed_at, which can hold infinity), a
// property has the name of its column, a cost is a number, and json and jsonb
// use the columns below. schema.test.ts fails when a column or a primary key
// differs.

import { sql } from "drizzle-orm"
import {
  bigint,
  customType,
  bigserial,
  boolean,
  doublePrecision,
  integer,
  numeric,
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

// The `pg` driver parses json and jsonb itself. The json columns of Drizzle
// parse a string value again, so a stored JSON string "42" would come back as
// the number 42. These columns keep the value that the driver gives. A null
// value writes SQL NULL, not JSON null.
const json = customType<{ data: unknown; driverData: string }>({
  dataType: () => "json",
  toDriver: (value) => JSON.stringify(value),
})
const jsonb = customType<{ data: unknown; driverData: string }>({
  dataType: () => "jsonb",
  toDriver: (value) => JSON.stringify(value),
})
// The `pg` driver gives a bytea as a Buffer and takes one.
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value),
  fromDriver: (value) => new Uint8Array(value),
})

export const sessionEntries = pgTable("session_entries", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  projectKey: text("project_key").notNull(),
  sessionId: text("session_id").notNull(),
  subpath: text("subpath"),
  uuid: text("uuid"),
  entry: json("entry").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

export const agentRunCounters = pgTable("agent_run_counters", {
  agentId: text("agent_id").primaryKey(),
  lastNumber: integer("last_number").notNull(),
})

export const serviceHeartbeat = pgTable("service_heartbeat", {
  id: integer("id").primaryKey(),
  beatAt: timestamp("beat_at", { withTimezone: true, mode: "date" }).notNull(),
})

export const approvals = pgTable("approvals", {
  id: uuid("id").defaultRandom().primaryKey(),
  runId: uuid("run_id").notNull(),
  wait: integer("wait").notNull(),
  position: integer("position").notNull(),
  step: integer("step"),
  toolName: text("tool_name").notNull(),
  toolUseId: text("tool_use_id").notNull(),
  input: json("input").notNull(),
  matchKey: text("match_key").notNull(),
  reason: text("reason"),
  question: text("question").notNull(),
  effect: text("effect").notNull(),
  fields: json("fields").notNull(),
  body: text("body"),
  calls: integer("calls").default(1).notNull(),
  uses: integer("uses").default(0).notNull(),
  state: text("state").default("pending").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  answeredAt: timestamp("answered_at", { withTimezone: true, mode: "date" }),
  kind: text("kind").default("call").notNull(),
  resumeAt: timestamp("resume_at", { withTimezone: true, mode: "date" }),
  commitSha: text("commit_sha"),
  target: json("target"),
  takenBy: text("taken_by")
    .array()
    .default(sql`'{}'`)
    .notNull(),
  pullRequest: json("pull_request"),
  changes: json("changes"),
})

export const approvalChanges = pgTable("approval_changes", {
  approvalId: uuid("approval_id").primaryKey(),
  files: json("files").notNull(),
})

export const machineSamples = pgTable("machine_samples", {
  at: timestamp("at", { withTimezone: true, mode: "date" }).primaryKey(),
  load1: doublePrecision("load1").notNull(),
  freeMemoryBytes: bigint("free_memory_bytes", { mode: "number" }).notNull(),
  diskFreeBytes: bigint("disk_free_bytes", { mode: "number" }),
  dbBytes: bigint("db_bytes", { mode: "number" }),
  liveRuns: integer("live_runs").notNull(),
  queuedRuns: integer("queued_runs").notNull(),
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

export const missedSlots = pgTable("missed_slots", {
  id: uuid("id").defaultRandom().primaryKey(),
  agentId: text("agent_id").notNull(),
  fromAt: timestamp("from_at", { withTimezone: true, mode: "date" }).notNull(),
  toAt: timestamp("to_at", { withTimezone: true, mode: "date" }).notNull(),
  slotCount: integer("slot_count").notNull(),
  firstSlot: text("first_slot").notNull(),
  lastSlot: text("last_slot").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  cause: text("cause").default("down").notNull(),
})

export const workspaces = pgTable("workspaces", {
  runId: uuid("run_id").primaryKey(),
  state: text("state").default("live").notNull(),
  volume: text("volume").notNull(),
  baseCommit: text("base_commit"),
  branch: text("branch").notNull(),
  keepUntil: timestamp("keep_until", { withTimezone: true, mode: "date" }),
  copyPending: boolean("copy_pending").default(false).notNull(),
  sessionId: text("session_id"),
  removedReason: text("removed_reason"),
  heldBy: uuid("held_by"),
  repository: text("repository"),
  pullRequest: integer("pull_request"),
  branchHead: text("branch_head"),
  pushedCommit: text("pushed_commit"),
  network: text("network"),
  peakDiskBytes: bigint("peak_disk_bytes", { mode: "number" }),
  endDiskBytes: bigint("end_disk_bytes", { mode: "number" }),
  peakMemoryBytes: bigint("peak_memory_bytes", { mode: "number" }),
  memoryLimitBytes: bigint("memory_limit_bytes", { mode: "number" }),
  memoryKills: integer("memory_kills"),
  // The approved run profile of the run (migration 0079). Null: defaults.
  profileHash: text("profile_hash"),
  profileRepository: text("profile_repository").generatedAlwaysAs(
    sql`lower(repository)`,
  ),
})

export const repositoryNetworks = pgTable("repository_networks", {
  repository: text("repository").primaryKey(),
  level: text("level").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

// The approved run profiles (migration 0078): one row for each approved
// content of a repository, never changed.
export const profiles = pgTable(
  "profiles",
  {
    repository: text("repository").notNull(),
    hash: text("hash").notNull(),
    fileName: text("file_name").notNull(),
    profile: text("profile").notNull(),
    containerfile: text("containerfile"),
    approvedBy: text("approved_by").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.repository, table.hash] })],
)

// The current approved profile of each repository (migration 0078).
export const repositoryProfiles = pgTable("repository_profiles", {
  repository: text("repository").primaryKey(),
  hash: text("hash").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

// The run profile that the service last read at the head of the default
// branch of each repository (migration 0080).
export const profileHeads = pgTable("profile_heads", {
  repository: text("repository").primaryKey(),
  name: text("name").notNull(),
  commit: text("commit").notNull(),
  state: text("state").notNull(),
  hash: text("hash"),
  changedAt: timestamp("changed_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  readAt: timestamp("read_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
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

// The last open of each thread at its newest run (migration 0053).
export const threadViews = pgTable("thread_views", {
  chain: uuid("chain").primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
})

// What the owner set on a thread: the end of a snooze (migration 0075), and
// its title (migration 0076). A row exists only after the first write. A
// null title reads the template title of the first run.
export const threads = pgTable("threads", {
  chain: uuid("chain").primaryKey(),
  snoozedUntil: timestamp("snoozed_until", {
    withTimezone: true,
    mode: "date",
  }),
  title: text("title"),
  titleSource: text("title_source").default("template").notNull(),
  titleAt: timestamp("title_at", { withTimezone: true, mode: "date" }),
})

// One row for each title call, for the budget of its agent (migration 0076).
export const titleCalls = pgTable("title_calls", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  chain: uuid("chain").notNull(),
  agentId: text("agent_id").notNull(),
  pool: text("pool").notNull(),
  model: text("model").notNull(),
  ok: boolean("ok").notNull(),
  usd: numeric("usd", { precision: 14, scale: 6, mode: "number" })
    .default(0)
    .notNull(),
  durationMs: integer("duration_ms").default(0).notNull(),
})

// The state of each pull request that a thread names, from the last GitHub
// read (migration 0053), and when it merged or closed (migration 0068).
export const pullRequestStates = pgTable(
  "pull_request_states",
  {
    repository: text("repository").notNull(),
    number: integer("number").notNull(),
    state: text("state").notNull(),
    checkedAt: timestamp("checked_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    mergedAt: timestamp("merged_at", { withTimezone: true, mode: "date" }),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [primaryKey({ columns: [table.repository, table.number] })],
)

export const ticketLists = pgTable("ticket_lists", {
  id: uuid("id").defaultRandom().primaryKey(),
  repository: text("repository").notNull(),
  specIssue: integer("spec_issue").notNull(),
  state: text("state").default("pending").notNull(),
  version: integer("version").default(1).notNull(),
  answerNote: text("answer_note"),
  answeredAt: timestamp("answered_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
  proposedBy: text("proposed_by").default("owner").notNull(),
  specCloseState: text("spec_close_state"),
  specCloseNote: text("spec_close_note"),
  specCommentPostedAt: timestamp("spec_comment_posted_at", {
    withTimezone: true,
    mode: "date",
  }),
  specCloseSentAt: timestamp("spec_close_sent_at", {
    withTimezone: true,
    mode: "date",
  }),
  specClosedAt: timestamp("spec_closed_at", {
    withTimezone: true,
    mode: "date",
  }),
  specReadFailedAt: timestamp("spec_read_failed_at", {
    withTimezone: true,
    mode: "date",
  }),
  specCloseFailure: text("spec_close_failure"),
})

export const ticketSpecWatches = pgTable(
  "ticket_spec_watches",
  {
    repository: text("repository").notNull(),
    specIssue: integer("spec_issue").notNull(),
    subIssues: integer("sub_issues").array().notNull(),
    quietTicks: integer("quiet_ticks").default(0).notNull(),
    refusal: text("refusal"),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.repository, table.specIssue] })],
)

export const ticketCards = pgTable("ticket_cards", {
  id: uuid("id").defaultRandom().primaryKey(),
  listId: uuid("list_id").notNull(),
  blockerNodeId: text("blocker_node_id").notNull(),
  blockerRepository: text("blocker_repository").notNull(),
  blockerNumber: integer("blocker_number").notNull(),
  closeReason: text("close_reason").notNull(),
  state: text("state").default("pending").notNull(),
  version: integer("version").default(1).notNull(),
  answer: text("answer"),
  answerNote: text("answer_note"),
  answeredAt: timestamp("answered_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

export const runs = pgTable("runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  agentId: text("agent_id").notNull(),
  number: integer("number").notNull(),
  state: text("state").default("queued").notNull(),
  triggerKind: text("trigger_kind").notNull(),
  triggerDetail: json("trigger_detail"),
  retryOf: uuid("retry_of"),
  input: json("input"),
  title: text("title").notNull(),
  pool: text("pool").notNull(),
  resultSentence: text("result_sentence"),
  label: text("label"),
  failedStep: integer("failed_step"),
  failureMessage: text("failure_message"),
  sessionId: text("session_id"),
  mapperState: json("mapper_state"),
  costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" })
    .default(0)
    .notNull(),
  inputTokens: bigint("input_tokens", { mode: "number" }).default(0).notNull(),
  outputTokens: bigint("output_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  cacheReadTokens: bigint("cache_read_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  cacheCreationTokens: bigint("cache_creation_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  thinkingTokens: bigint("thinking_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
  endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
  failureKind: text("failure_kind"),
  failureDetail: text("failure_detail"),
  runningMs: bigint("running_ms", { mode: "number" }).default(0).notNull(),
  runningSince: timestamp("running_since", {
    withTimezone: true,
    mode: "date",
  }),
  groupKey: text("group_key"),
  ticketIssue: integer("ticket_issue"),
  ticketAttempt: integer("ticket_attempt"),
  issueNumber: integer("issue_number"),
  resultUrl: text("result_url"),
  resultLevel: text("result_level"),
  handoffTask: text("handoff_task"),
  handoffRepository: text("handoff_repository"),
  handoffFrom: uuid("handoff_from"),
  handoffDismissedAt: timestamp("handoff_dismissed_at", {
    withTimezone: true,
    mode: "date",
  }),
  repository: text("repository"),
  model: text("model"),
  effort: text("effort"),
  continues: uuid("continues"),
  chain: uuid("chain").notNull(),
  failureLayer: text("failure_layer"),
  failureRequest: uuid("failure_request"),
  failureFacts: jsonb("failure_facts"),
  modelPickId: uuid("model_pick_id"),
  maxUsd: numeric("max_usd", { precision: 14, scale: 6, mode: "number" }),
  subjectRepository: text("subject_repository"),
  subjectBranch: text("subject_branch"),
  subjectPullRequest: integer("subject_pull_request"),
})

export const modelPicks = pgTable("model_picks", {
  id: uuid("id").defaultRandom().primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  agentId: text("agent_id").notNull(),
  pool: text("pool").notNull(),
  source: text("source").notNull(),
  routerModel: text("router_model").notNull(),
  model: text("model").notNull(),
  effort: text("effort").notNull(),
  reason: text("reason").notNull(),
  fallback: boolean("fallback").notNull(),
  overridden: boolean("overridden").default(false).notNull(),
  usd: numeric("usd", { precision: 14, scale: 6, mode: "number" })
    .default(0)
    .notNull(),
  inputTokens: bigint("input_tokens", { mode: "number" }).default(0).notNull(),
  outputTokens: bigint("output_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  durationMs: integer("duration_ms").default(0).notNull(),
})

export const modelRequests = pgTable("model_requests", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  requestId: uuid("request_id").notNull().unique(),
  runId: uuid("run_id").notNull(),
  at: timestamp("at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  path: text("path").notNull(),
  model: text("model"),
  status: integer("status").notNull(),
  refusal: text("refusal"),
  inputTokens: bigint("input_tokens", { mode: "number" }).default(0).notNull(),
  outputTokens: bigint("output_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  cacheReadTokens: bigint("cache_read_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" })
    .default(0)
    .notNull(),
  costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" })
    .default(0)
    .notNull(),
  durationMs: integer("duration_ms").default(0).notNull(),
  error: text("error"),
  pool: text("pool"),
  errorType: text("error_type"),
  upstreamRequestId: text("upstream_request_id"),
})

export const budgetOverrides = pgTable(
  "budget_overrides",
  {
    runId: uuid("run_id").notNull(),
    reason: text("reason").notNull(),
    by: text("by").notNull(),
    at: timestamp("at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.reason] })],
)

export const scheduleControls = pgTable(
  "schedule_controls",
  {
    agentId: text("agent_id").notNull(),
    scheduleIndex: integer("schedule_index").notNull(),
    paused: boolean("paused").default(false).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.scheduleIndex] })],
)

export const scheduleSkips = pgTable(
  "schedule_skips",
  {
    agentId: text("agent_id").notNull(),
    scheduleIndex: integer("schedule_index").notNull(),
    slotKey: text("slot_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.agentId, table.scheduleIndex, table.slotKey],
    }),
  ],
)

export const runEvents = pgTable(
  "run_events",
  {
    runId: uuid("run_id").notNull(),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    event: json("event").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.seq] })],
)

export const scheduleSlots = pgTable(
  "schedule_slots",
  {
    agentId: text("agent_id").notNull(),
    slotKey: text("slot_key").notNull(),
    runId: uuid("run_id"),
    // A missed slot stores 'infinity' here, which is no Date, so the column
    // reads as the text that Postgres sends.
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    claimToken: uuid("claim_token").defaultRandom().notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.slotKey] })],
)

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

export const agentStore = pgTable(
  "agent_store",
  {
    agentId: text("agent_id").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    writtenBy: text("written_by"),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.key] })],
)

export const ticketClaims = pgTable(
  "ticket_claims",
  {
    repository: text("repository").notNull(),
    issueNumber: integer("issue_number").notNull(),
    listId: uuid("list_id").notNull(),
    state: text("state").default("running").notNull(),
    runId: uuid("run_id").notNull(),
    attempt: integer("attempt").default(1).notNull(),
    reason: text("reason"),
    prUrl: text("pr_url"),
    prChecks: text("pr_checks"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.repository, table.issueNumber] })],
)

export const ticketListItems = pgTable(
  "ticket_list_items",
  {
    listId: uuid("list_id").notNull(),
    issueNumber: integer("issue_number").notNull(),
    position: integer("position").notNull(),
    nodeId: text("node_id").notNull(),
    revision: text("revision").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    blockedBy: json("blocked_by").notNull(),
    cancelledAt: timestamp("cancelled_at", {
      withTimezone: true,
      mode: "date",
    }),
    stoppedAt: timestamp("stopped_at", { withTimezone: true, mode: "date" }),
    stopReason: text("stop_reason"),
    model: text("model"),
    effort: text("effort"),
    modelPickId: uuid("model_pick_id"),
    pausedAt: timestamp("paused_at", { withTimezone: true, mode: "date" }),
    waitReason: text("wait_reason"),
    checkedAt: timestamp("checked_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [primaryKey({ columns: [table.listId, table.issueNumber] })],
)

export const runSteps = pgTable(
  "run_steps",
  {
    runId: uuid("run_id").notNull(),
    step: integer("step").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    toolName: text("tool_name"),
    toolUseId: text("tool_use_id"),
    parentToolUseId: text("parent_tool_use_id"),
    durationMs: integer("duration_ms"),
    inputTokens: bigint("input_tokens", { mode: "number" }),
    outputTokens: bigint("output_tokens", { mode: "number" }),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }),
    cacheCreationTokens: bigint("cache_creation_tokens", { mode: "number" }),
    thinkingTokens: bigint("thinking_tokens", { mode: "number" }),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" }),
  },
  (table) => [primaryKey({ columns: [table.runId, table.step] })],
)

export const toolCalls = pgTable(
  "tool_calls",
  {
    runId: uuid("run_id").notNull(),
    toolUseId: text("tool_use_id").notNull(),
    toolName: text("tool_name").notNull(),
    effect: text("effect").notNull(),
    input: json("input").notNull(),
    attempt: integer("attempt").default(1).notNull(),
    state: text("state").default("started").notNull(),
    source: text("source"),
    output: text("output"),
    isError: boolean("is_error").default(false).notNull(),
    error: text("error"),
    note: text("note"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [primaryKey({ columns: [table.runId, table.toolUseId] })],
)

/** One move of a branch on GitHub by pr.open (interactive session 6.3). */
export const githubWrites = pgTable(
  "github_writes",
  {
    runId: uuid("run_id").notNull(),
    toolUseId: text("tool_use_id").notNull(),
    attempt: integer("attempt").notNull(),
    repository: text("repository").notNull(),
    branch: text("branch").notNull(),
    importCommit: text("import_commit").notNull(),
    beforeOid: text("before_oid"),
    afterOid: text("after_oid").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    doneAt: timestamp("done_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.toolUseId, table.attempt] }),
  ],
)

export const attachments = pgTable("attachments", {
  id: uuid("id").defaultRandom().primaryKey(),
  runId: uuid("run_id"),
  steerId: text("steer_id"),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  mediaType: text("media_type"),
  bytes: integer("bytes").notNull(),
  width: integer("width"),
  height: integer("height"),
  sha256: text("sha256").notNull(),
  position: integer("position"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  unsentSince: timestamp("unsent_since", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true, mode: "date" }),
  shownBy: text("shown_by"),
})

export const reminders = pgTable("reminders", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(),
  fireAt: timestamp("fire_at", { withTimezone: true, mode: "date" }).notNull(),
  text: text("text").notNull(),
  url: text("url"),
  agentId: text("agent_id"),
  input: json("input"),
  note: text("note"),
  repository: text("repository"),
  createdByRunId: uuid("created_by_run_id"),
  chainDepth: integer("chain_depth").default(0).notNull(),
  dedupeKey: text("dedupe_key"),
  status: text("status").default("pending").notNull(),
  failure: text("failure"),
  firedRunId: uuid("fired_run_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  firedAt: timestamp("fired_at", { withTimezone: true, mode: "date" }),
})

export const credentialPauses = pgTable("credential_pauses", {
  id: uuid("id").defaultRandom().primaryKey(),
  pool: text("pool").notNull(),
  pausedAt: timestamp("paused_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  runId: uuid("run_id"),
  status: integer("status").notNull(),
  errorType: text("error_type"),
  upstreamRequestId: text("upstream_request_id"),
  checkedAt: timestamp("checked_at", { withTimezone: true, mode: "date" }),
  checkResult: text("check_result"),
  resumedAt: timestamp("resumed_at", { withTimezone: true, mode: "date" }),
  resumedBy: text("resumed_by"),
})

/** One fact that can come back (findings spec 5.2). */
export const findings = pgTable("findings", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(),
  repository: text("repository"),
  signature: text("signature").notNull(),
  title: text("title").notNull(),
  state: text("state").default("open").notNull(),
  count: integer("count").default(1).notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  stateChangedAt: timestamp("state_changed_at", {
    withTimezone: true,
    mode: "date",
  })
    .defaultNow()
    .notNull(),
  stateNote: text("state_note"),
  link: text("link"),
  reopenedCount: integer("reopened_count").default(0).notNull(),
})

/** One run that a finding started (findings spec 5.6). */
export const findingTriggerRuns = pgTable("finding_trigger_runs", {
  runId: uuid("run_id").primaryKey(),
  findingId: uuid("finding_id").notNull(),
  agentId: text("agent_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

/** One run that saw a finding (findings spec 5.2). */
export const findingSightings = pgTable(
  "finding_sightings",
  {
    findingId: uuid("finding_id").notNull(),
    runId: uuid("run_id").notNull(),
    agentId: text("agent_id").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    outcome: text("outcome").notNull(),
    pullRequest: integer("pull_request"),
    commit: text("commit"),
    url: text("url"),
    detail: text("detail"),
  },
  (table) => [primaryKey({ columns: [table.findingId, table.runId] })],
)

/** One block of a run by the sandbox or the policy (blocked attempts spec). */
export const blockedAttempts = pgTable("blocked_attempts", {
  id: uuid("id").defaultRandom().primaryKey(),
  runId: uuid("run_id").notNull(),
  agentId: text("agent_id").notNull(),
  kind: text("kind").notNull(),
  subject: text("subject").notNull(),
  detail: text("detail"),
  toolUseId: text("tool_use_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
})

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
