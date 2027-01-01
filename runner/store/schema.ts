// The tables of the store (runner spec 5.2), as Drizzle tables. `migrate.ts`
// creates them. A change here needs a new schema version there.
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

import type { PhoneCounts } from "@jrnxf/tiller/chat/client/threads/phone-counts"
import type {
  AutomationMaker,
  AutomationResult,
  AutomationTrigger,
  Command,
  GitHubEvent,
  GitHubReadState,
  GitHubRepositoryState,
  ReminderPost,
  ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

import type {
  AutomationKind,
  AutomationState,
} from "../../shared/automations/record"
import type {
  AutomationOutcome,
  AutomationRunBy,
} from "../../shared/automations/run"
import type { PushNotice } from "../../shared/notify/web-push"

/** The command that starts a run: a new thread, or a message in one. */
export type RunCommand = Extract<
  Command,
  { type: "thread.create" | "message.send" }
>

/** The words of a push that waits, as its due time fixed them. */
export type ReminderTells = { name: string; prompt: string }

/** One row for each thread that the runner owns. */
export const threads = sqliteTable("threads", {
  id: text("id").primaryKey(),
  /** The id of the log. A log that the runner builds again gets a new one. */
  logId: text("log_id").notNull(),
  provider: text("provider").notNull(),
  /** The place of the thread (`threadPlaceSchema`), as JSON text. */
  place: text("place").notNull(),
  /** The `seq` of the last committed entry, or 0 for an empty log. */
  lastSeq: integer("last_seq").notNull().default(0),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  /** The count of restart recoveries in a row (runner spec 5.5). */
  recoveries: integer("recoveries").notNull().default(0),
  /**
   * The seen mark (protocol 5.16): the last `seq` that the owner saw, 0 for
   * none. It only grows, and it is never past `last_seq`.
   */
  seenSeq: integer("seen_seq").notNull().default(0),
  /**
   * The state name of the thread (protocol 5.17) when `state_since` was
   * set, so a restart that keeps the name keeps the time. Null for a row
   * from before version 8, until the host sets it.
   */
  stateName: text("state_name"),
  /** The time in ms that the state got `state_name`, by the runner clock. */
  stateSince: integer("state_since"),
  /** When the owner or the runner settled the thread, in ms, or null. */
  settledAt: integer("settled_at"),
  /** The `newsSeq` of the thread when it was settled. */
  settledSeq: integer("settled_seq"),
  /** When the owner took the thread back into the active list, or null. */
  returnedAt: integer("returned_at"),
  /** The `newsSeq` of the thread at that return. */
  keptSeq: integer("kept_seq"),
  /** When the snooze of the thread ends, in ms, or null for no snooze. */
  snoozedUntil: integer("snoozed_until"),
  /** When the owner set the snooze. */
  snoozedAt: integer("snoozed_at"),
  /**
   * The title that the agent wrote after the first turn, or null. A name in
   * the log wins over it.
   */
  writtenTitle: text("written_title"),
})

/** Each entry of each log. */
export const entries = sqliteTable(
  "entries",
  {
    thread: text("thread").notNull(),
    seq: integer("seq").notNull(),
    turn: text("turn"),
    /** The whole entry, as JSON text. */
    body: text("body").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.thread, t.seq] }),
    // The turn starts of a log (schema version 13).
    index("entries_turn").on(t.thread, t.turn, t.seq),
  ],
)

/** Each command and its receipt, for the life of the thread (protocol rule 6). */
export const receipts = sqliteTable(
  "receipts",
  {
    thread: text("thread").notNull(),
    command: text("command").notNull(),
    /** The command, as JSON text, to refuse the same id with another body. */
    body: text("body").notNull(),
    /** The receipt, as JSON text. */
    receipt: text("receipt").notNull(),
  },
  (t) => [primaryKey({ columns: [t.thread, t.command] })],
)

/**
 * The messages that wait for their turn, in order. The turn that runs is a
 * row at place 0 with no message, so a thread with no waiting message still
 * keeps it. Each waiting message has a place from 1.
 */
export const queued = sqliteTable(
  "queued",
  {
    thread: text("thread").notNull(),
    place: integer("place").notNull(),
    /** The turn that runs, on the row at place 0. */
    turn: text("turn"),
    /** The waiting message (`QueuedDraft`), as JSON text. */
    message: text("message"),
  },
  (t) => [primaryKey({ columns: [t.thread, t.place] })],
)

/** What the driver of a thread keeps (runner spec 5.2 and 5.5). */
export const driver = sqliteTable("driver", {
  thread: text("thread").primaryKey(),
  /** The data that the driver needs to resume the thread, as JSON text. */
  data: text("data"),
  /** The process group id of the agent process that runs. */
  processGroup: integer("process_group"),
  /**
   * The start time of that process, in ms, from the same source and with the
   * same rounding as the check before a resume.
   */
  processStartedAt: integer("process_started_at"),
})

/**
 * The one row of the runner: its id, made at the first open of the store.
 * The `key` is always 1, so the table holds one row.
 */
export const runner = sqliteTable("runner", {
  key: integer("key").primaryKey(),
  id: text("id").notNull(),
  /** When the store made the id, in ms. */
  createdAt: integer("created_at").notNull(),
  /**
   * The last run, when it ended with a normal stop: its start and its stop,
   * in ms. The next start takes both out, so a crash leaves null.
   */
  runStartedAt: integer("run_started_at"),
  stoppedAt: integer("stopped_at"),
})

/**
 * The pull requests of each thread (tools for threads spec 5.12). The watch
 * keeps its last read of each one here. A delete of the thread removes its
 * rows in the same transaction.
 */
export const pullRequests = sqliteTable(
  "pull_requests",
  {
    thread: text("thread").notNull(),
    /** The repository, as `owner/name`. */
    repository: text("repository").notNull(),
    number: integer("number").notNull(),
    /** How the thread got it: `open`, `link` or `branch` (`pr.link`). */
    linkedBy: text("linked_by").notNull(),
    /** When the runner linked it, in ms. */
    linkedAt: integer("linked_at").notNull(),
    /** The last read of the watch, as JSON text. */
    read: text("read").notNull(),
    /** When the watch read it last, in ms, or null before the first read. */
    readAt: integer("read_at"),
    /** Auto-fix of a failed check is on (spec 5.9). */
    autoFix: integer("auto_fix", { mode: "boolean" }).notNull().default(false),
    /** The tries of the agent to fix a failed check, in a row. */
    tries: integer("tries").notNull().default(0),
    /** The head commit of the mark: the runner merges only this one. */
    approvedHead: text("approved_head"),
    /**
     * The runner's own "merge when green" mark (spec 5.9). It is set only
     * with `approvedHead`.
     */
    mergeMark: integer("merge_mark", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * The head commit of the last fix notice of the watch, so one commit
     * gets one notice (spec 5.9).
     */
    fixHead: text("fix_head"),
  },
  (t) => [primaryKey({ columns: [t.thread, t.repository, t.number] })],
)

// Runner issue 09: the attachment store (runner spec 5.9 and 5.16).
/**
 * Each stored file. The file is `attachments/<hash>` of the data folder,
 * and its bytes never change (rule 8).
 */
export const attachments = sqliteTable("attachments", {
  /** The lowercase hex SHA-256 of the bytes: the id of the attachment. */
  hash: text("hash").primaryKey(),
  /** `image` or `file`, from the first bytes. */
  kind: text("kind").notNull(),
  /** The media type of an image, or null for a file. */
  mediaType: text("media_type"),
  bytes: integer("bytes").notNull(),
  width: integer("width"),
  height: integer("height"),
  /** The name of the first upload. */
  name: text("name").notNull(),
  /** When the first upload came, in ms. */
  uploadedAt: integer("uploaded_at").notNull(),
  /**
   * When the last upload of the same bytes came, in ms. The sweep counts the
   * 24h of an unsent upload from it, so a new upload of an old file stays.
   */
  lastUploadAt: integer("last_upload_at").notNull(),
})

/**
 * Which thread holds a file: it sent the file or shows it. The sweep keeps
 * each file that a row names.
 */
export const attachmentRefs = sqliteTable(
  "attachment_refs",
  {
    /** The id of the thread. */
    owner: text("owner").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.owner, t.hash] }),
    index("attachment_refs_hash").on(t.hash),
  ],
)

/**
 * The settings of the runner (tools for threads spec 5.11 and 5.12): one
 * row, as the `runner` table. The `key` is always 1.
 */
export const settings = sqliteTable("settings", {
  key: integer("key").primaryKey(),
  /** Auto-fix is on for each pull request that the runner links from now on. */
  autoFix: integer("auto_fix", { mode: "boolean" }).notNull().default(false),
  /** The keep-awake (runner spec 5.6): `off`, `power` or `battery`. */
  keepAwake: text("keep_awake", { enum: ["off", "power", "battery"] })
    .notNull()
    .default("power"),
  /** "Resume a cut turn after a restart" (runner spec 5.5). */
  resumeCutTurn: integer("resume_cut_turn", { mode: "boolean" })
    .notNull()
    .default(true),
  /** "Pause new runs": no new turn starts (runner spec 5.14). */
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  /** "Settle after no activity", in days, or null for off. */
  settleAfterDays: integer("settle_after_days").default(7),
  /** "Settle when the pull request ends". */
  settleOnPullRequestEnd: integer("settle_on_pull_request_end", {
    mode: "boolean",
  })
    .notNull()
    .default(true),
  /** "Keep threads with an open pull request". */
  keepOpenPullRequests: integer("keep_open_pull_requests", { mode: "boolean" })
    .notNull()
    .default(false),
  /** "Paired devices may add folders" (runner spec 5.11). */
  pairedDevicesAddFolders: integer("paired_devices_add_folders", {
    mode: "boolean",
  })
    .notNull()
    .default(false),
})

/**
 * The override of "resume a cut turn" for one repository, by its
 * `owner/name`. A repository with no row takes the default of `settings`.
 */
export const repositorySettings = sqliteTable("repository_settings", {
  repository: text("repository").primaryKey(),
  resumeCutTurn: integer("resume_cut_turn", { mode: "boolean" }).notNull(),
})

/**
 * The repository list of the runner and its trust marks (runner spec 5.11
 * and 5.16). A paired device can add one with a mark while the owner lets it
 * (runner rule 9).
 */
export const repositories = sqliteTable("repositories", {
  id: text("id").primaryKey(),
  /** The real path of the folder (`realpath`). Unique. */
  folder: text("folder").notNull().unique(),
  /** The `owner/name` of the `origin` remote, or null. */
  repository: text("repository"),
  /** When the runner added it, in ms. */
  addedAt: integer("added_at").notNull(),
  /** When the owner trusted it, in ms, or null with no mark. */
  trustedAt: integer("trusted_at"),
  /**
   * When the runner read the `origin` remote, in ms, or null before the
   * first read. The read at each start skips a row with a time.
   */
  readAt: integer("read_at"),
  /**
   * The SHA-256 of the setup steps of `.tiller/worktree.jsonc` that the
   * owner approved on the Mac, or null (runner issue 30).
   */
  setupHash: text("setup_hash"),
})

/**
 * The key of each thread in the log search (thread protocol 5.22). The key
 * is never used again after a delete (`AUTOINCREMENT`), so a row of a
 * deleted thread that waits in `search_rows` cannot name a new thread.
 */
export const searchThreads = sqliteTable("search_threads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  thread: text("thread").notNull().unique(),
  /** The entry of the title in `search_rows`, or null for no title. */
  titleSeq: integer("title_seq"),
})

/**
 * The text of the log search: one row for each entry with text to find, and
 * one for the title. The id is `searchRowid` of `search.ts`: the key of the
 * thread and the `seq`. The FTS5 table `search_index` of `migrate.ts` reads
 * its text from here (external content), and triggers keep it in step.
 * Drizzle cannot declare a virtual table.
 */
export const searchRows = sqliteTable("search_rows", {
  id: integer("id").primaryKey(),
  text: text("text").notNull(),
})

/**
 * The keys of deleted threads whose rows `search_rows` still holds. The
 * store removes those rows in small batches after the delete.
 */
export const searchTrash = sqliteTable("search_trash", {
  key: integer("key").primaryKey(),
})

// More drivers issue 11: the ACP agents of the owner (spec 5.10).
/**
 * Each ACP agent that the owner added in Settings. The shape is the `cmd`
 * and the `args` of an entry of the ACP registry, so the registry can come
 * later with no change here (spec 7.2).
 */
export const acpAgents = sqliteTable("acp_agents", {
  /** The id of the `acp_agent.add` command: the provider id of its threads. */
  id: text("id").primaryKey(),
  /** The name that the owner reads, as "Gemini CLI". */
  name: text("name").notNull(),
  command: text("command").notNull(),
  /** The arguments, as a JSON array of strings. */
  args: text("args").notNull(),
  /**
   * The environment, as a JSON object of strings. Plain text, as Zed keeps
   * `env` in its settings file (spec section 6, pick 15). It never leaves
   * the runner.
   */
  env: text("env").notNull(),
  /** When the owner added it, in ms. */
  addedAt: integer("added_at").notNull(),
  /** The modes of the last session (`DriverChoice[]`), as JSON text. */
  modes: text("modes"),
  /** The models of the last session (`DriverChoice[]`), as JSON text. */
  models: text("models"),
})

/**
 * The receipt of each command of the runner itself (`acp_agent.add` and
 * `acp_agent.remove`), so a retry has one effect (protocol rule 6).
 */
export const runnerReceipts = sqliteTable("runner_receipts", {
  command: text("command").primaryKey(),
  /**
   * The HMAC of the command, as canonical JSON, under the key of
   * `./receipt-key.ts`, to refuse a reused id.
   */
  digest: text("digest").notNull(),
  /** The receipt, as JSON text. */
  receipt: text("receipt").notNull(),
})

/**
 * The last plan limits of each provider (more drivers spec 5.8), so they are
 * there after a restart.
 */
export const planLimits = sqliteTable("plan_limits", {
  provider: text("provider").primaryKey(),
  /** A hash of the account of the windows, or null when it is not known. */
  account: text("account"),
  /** The windows, each with the time of its reading, as JSON text. */
  windows: text("windows").notNull(),
})

/**
 * The worktree of a thread that the runner made (runner spec 5.12 and
 * 5.16). The row keeps the folder, so a later change of the root for new
 * worktrees moves no worktree that exists. A `thread.delete` removes it in
 * the same transaction.
 */
export const worktrees = sqliteTable("worktrees", {
  thread: text("thread").primaryKey(),
  /** The main checkout, at its real path. */
  main: text("main").notNull(),
  /** The top folder of the worktree. */
  folder: text("folder").notNull(),
  branch: text("branch").notNull(),
  /** The commit that the branch started from. */
  base: text("base").notNull(),
  /** The ref of the snapshot of an archive, or null (issue 14). */
  snapshot: text("snapshot"),
  /** When the runner found the folder gone, in ms, or null (issue 14). */
  removedAt: integer("removed_at"),
})

/**
 * The approval of a git shell setting of a repository (runner spec 5.11):
 * one exact text of one key in one config file. The socket alone writes it
 * (rule 9).
 */
export const approvedCommands = sqliteTable("approved_commands", {
  id: text("id").primaryKey(),
  /** The real absolute path of the config file. */
  file: text("file").notNull(),
  /** The key as git spells it. */
  key: text("key").notNull(),
  /** The command as the config file holds it. */
  value: text("value").notNull(),
  /** When the owner approved it, in ms. */
  approvedAt: integer("approved_at").notNull(),
  /**
   * The pins of the paths that a thread can write (`CommandPin[]` of
   * `approved-commands.ts`), as JSON text.
   */
  files: text("files").notNull(),
})

/**
 * What the runner reads on GitHub for the automations (event triggers spec
 * 5.6): one row for each repository, event and place, from its first read
 * on. A row that goes and comes back starts with a first read again.
 */
export const eventWatches = sqliteTable(
  "event_watches",
  {
    /** `owner/name` in lowercase. */
    repository: text("repository").notNull(),
    event: text("event").notNull(),
    /**
     * Where a `check.failed` is looked for: `default`, `pull_requests` or
     * `branch:<name>`. Empty for each other event.
     */
    place: text("place").notNull(),
    /** The time of the first read, in ms. */
    firstReadAt: integer("first_read_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.repository, t.event, t.place] })],
)

/**
 * The key of each GitHub event that starts nothing more: the clock took it,
 * or it was there before the first read (event triggers spec 5.6).
 */
export const eventSeen = sqliteTable("event_seen", {
  key: text("key").primaryKey(),
  /** The repository of the event, `owner/name` in lowercase. */
  repository: text("repository").notNull(),
  /** When the runner wrote the key, in ms. */
  seenAt: integer("seen_at").notNull(),
})

/**
 * The open pairings, and the used ones until they end (no server spec 5.2).
 * A row holds the digest of the code, never the code.
 */
export const pairings = sqliteTable("pairings", {
  /** The SHA-256 digest of the code, in hex. */
  digest: text("digest").primaryKey(),
  /** When the pairing ends, in ms. */
  expiresAt: integer("expires_at").notNull(),
  /** When a device used it, in ms, or null. */
  usedAt: integer("used_at"),
})

/**
 * The paired devices (no server spec 5.2). A row holds the digest of the
 * credential, never the credential. A removal deletes the row.
 */
export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(),
  /** Such as "Safari on iPhone". The device gives it. */
  name: text("name").notNull(),
  /** One of `DEVICE_CLIENTS` of chat/protocol. */
  client: text("client").notNull(),
  /** The SHA-256 digest of the credential, in hex. */
  digest: text("digest").notNull().unique(),
  /** When the device paired, in ms. */
  madeAt: integer("made_at").notNull(),
  /** The last use, in ms, or null before one. At most one write a minute. */
  lastUsedAt: integer("last_used_at"),
})

/**
 * The push subscription of a device (no server spec 5.6), at most one. The
 * removal of the device deletes it.
 */
export const pushSubscriptions = sqliteTable("push_subscriptions", {
  device: text("device").primaryKey(),
  /** The URL that takes a push for the device. It is a secret. */
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  /** The origin of the page that subscribed. A tap opens a page on it. */
  origin: text("origin").notNull(),
  madeAt: integer("made_at").notNull(),
  /** When the device last said that a push came, in ms, or null. */
  reportedAt: integer("reported_at"),
  /** Since when a thread that ends sends a push, in ms, or null for never. */
  threadEndsSince: integer("thread_ends_since"),
})

/**
 * The subscription of the phone app of a device, at most one. A device has a
 * row here or in `push_subscriptions`. The removal of the device deletes it.
 */
export const applePushSubscriptions = sqliteTable("apple_push_subscriptions", {
  device: text("device").primaryKey(),
  /** The address of the app at Apple. It is a secret. */
  token: text("token").notNull().unique(),
  environment: text("environment").$type<"sandbox" | "production">().notNull(),
  topic: text("topic").notNull(),
  /** The key of the box, in base64url. It is a secret. */
  key: text("key").notNull(),
  /** The last write of the phone. An older 410 of Apple says nothing of it. */
  madeAt: integer("made_at").notNull(),
  /** When the device last said that a push came, in ms, or null. */
  reportedAt: integer("reported_at"),
  /** Since when a thread that ends sends a push, in ms, or null for never. */
  threadEndsSince: integer("thread_ends_since"),
})

/**
 * The Live Activity of the phone app of a device (phone app spec 5.6). The row
 * goes with the device, and with the alerts of the phone. The fields after
 * `madeAt` are of the open activity, and null with none.
 */
export const liveActivities = sqliteTable("live_activities", {
  device: text("device").primaryKey(),
  /** The token of Apple that starts an activity. It is a secret. */
  startToken: text("start_token").notNull().unique(),
  environment: text("environment").$type<"sandbox" | "production">().notNull(),
  /** The bundle id of the app. */
  topic: text("topic").notNull(),
  /** The last write of `startToken`. */
  madeAt: integer("made_at").notNull(),
  /** The id that the runner gave to the open activity. */
  activity: text("activity"),
  /**
   * The token that updates it. It is a secret. Null until the phone sends it,
   * and after the activity left the phone: it then takes no update.
   */
  token: text("token"),
  tokenAt: integer("token_at"),
  startedAt: integer("started_at"),
  /** The counts that the phone has, and when Apple took them. */
  told: text("told", { mode: "json" }).$type<PhoneCounts>(),
  toldAt: integer("told_at"),
})

/**
 * The facts that a push told, by their key. A claim comes before the send, so
 * a second check or a restart sends nothing.
 */
export const pushClaims = sqliteTable("push_claims", {
  key: text("key").primaryKey(),
  at: integer("at").notNull(),
  /**
   * How the push of a reminder to one device ended: true when the push service
   * took it, false when it never will. Null for the fact of a thread, which is
   * claimed before its sends.
   */
  sent: integer("sent", { mode: "boolean" }),
})

/** What a push tells: the fact of a thread, or a run of a reminder. */
export type PushFact = { thread: string; key: string } | { reminder: string }

/** The pushes to one device that wait for their next try. */
export const pushRetries = sqliteTable("push_retries", {
  id: text("id").primaryKey(),
  device: text("device").notNull(),
  notice: text("notice", { mode: "json" }).$type<PushNotice>().notNull(),
  /** What the push tells, or null when it is news in any case. */
  fact: text("fact", { mode: "json" }).$type<PushFact>(),
  /** How many tries failed. 0: it waits until its owner counts as away. */
  tries: integer("tries").notNull(),
  /** The time of the first try, in ms. It can be to come. */
  at: integer("at").notNull(),
})

const time = (name: string) => integer(name, { mode: "timestamp_ms" })
const flag = (name: string) => integer(name, { mode: "boolean" })

/**
 * The automations of this runner (no server spec 5.8). `nextAt` is the next
 * due time, and null while none is to come. A deleted one keeps its row.
 */
export const automations = sqliteTable("automations", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<AutomationKind>().notNull(),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  trigger: text("trigger", { mode: "json" })
    .$type<AutomationTrigger>()
    .notNull(),
  state: text("state").$type<AutomationState>().notNull(),
  nextAt: time("next_at"),
  place: text("place", { mode: "json" }).$type<ThreadPlace>(),
  result: text("result").$type<AutomationResult>(),
  thread: text("thread"),
  provider: text("provider"),
  model: text("model"),
  effort: text("effort"),
  permissionMode: text("permission_mode"),
  quiet: flag("quiet"),
  dailyCap: integer("daily_cap"),
  note: text("note"),
  noteAt: time("note_at"),
  /** When the owner last cleared the note. No older note comes back. */
  noteClearedAt: time("note_cleared_at"),
  madeBy: text("made_by", { mode: "json" }).$type<AutomationMaker>().notNull(),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
  deletedAt: time("deleted_at"),
  /** The last resume or change of the trigger. No older event starts it. */
  eventsSince: time("events_since"),
})

/** The history of the automations, by due time (automations spec 5.11). */
export const automationRuns = sqliteTable("automation_runs", {
  /** Also the id of the command that starts the run. */
  id: text("id").primaryKey(),
  automationId: text("automation_id").notNull(),
  /** The key of the due time, or of the first event. Null for a "Run now". */
  slotKey: text("slot_key"),
  dueAt: time("due_at").notNull(),
  /** The last due time of a row that holds more than one. */
  dueTo: time("due_to"),
  count: integer("count").notNull(),
  /** Null while the run works. */
  outcome: text("outcome").$type<AutomationOutcome>(),
  reason: text("reason"),
  detail: text("detail"),
  startedAt: time("started_at"),
  endedAt: time("ended_at"),
  lateMs: integer("late_ms"),
  waitedMs: integer("waited_ms"),
  waitsSince: time("waits_since"),
  /** The last news to the owner about the ask that the run waits on. */
  toldAt: time("told_at"),
  /** The thread that the run was sent to. */
  thread: text("thread"),
  /** The first turn of the run, once its message is in the log. */
  turn: text("turn"),
  /**
   * The command of the run, or the line of a reminder, until the core of the
   * runner took it.
   */
  sends: text("sends", { mode: "json" }).$type<RunCommand | ReminderPost>(),
  /** The push of a reminder, until a listener of the clock took it. */
  tells: text("tells", { mode: "json" }).$type<ReminderTells>(),
  by: text("by").$type<AutomationRunBy>().notNull(),
  /** How many events the row holds. Null for a due time and a "Run now". */
  events: integer("events"),
  eventWords: text("event_words"),
  catchUp: flag("catch_up").notNull(),
})

/** Each GitHub event that an automation took (event triggers spec 5.7). */
export const automationEvents = sqliteTable(
  "automation_events",
  {
    automationId: text("automation_id").notNull(),
    key: text("key").notNull(),
    event: text("event", { mode: "json" }).$type<GitHubEvent>().notNull(),
    at: time("at").notNull(),
    reportedAt: time("reported_at").notNull(),
    /** The row of the history that holds it. Null while it waits. */
    run: text("run"),
    state: text("state")
      .$type<"waits" | "sent" | "missed" | "skipped">()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.automationId, t.key] })],
)

/** What the owner changed of the settings of automations. One row. */
export const automationSettings = sqliteTable("automation_settings", {
  id: integer("id").primaryKey(),
  minGapMs: integer("min_gap_ms"),
  runsPerDay: integer("runs_per_day"),
  active: integer("active"),
  result: text("result").$type<AutomationResult>(),
  quiet: flag("quiet"),
  modes: text("modes", { mode: "json" })
    .$type<Record<string, string>>()
    .notNull(),
})

/**
 * The writes of a device that a repeat must not do again, by their key.
 * Nothing prunes them: a person makes each change, so the table grows by one
 * small row at a time, and a change can wait on a device for any time. With
 * its key pruned, a late repeat would have a second effect.
 */
export const automationReceipts = sqliteTable("automation_receipts", {
  key: text("key").primaryKey(),
  /** The automation that the write made or changed. */
  automation: text("automation").notNull(),
  at: time("at").notNull(),
})

/**
 * The work that each thread left in its folder, as JSON (`WorkFacts` of
 * thread-work.ts).
 */
export const threadWork = sqliteTable("thread_work", {
  thread: text("thread").primaryKey(),
  facts: text("facts").notNull(),
})

/** The last tick of the clock of the automations. One row. */
export const automationClock = sqliteTable("automation_clock", {
  id: integer("id").primaryKey(),
  lastTickAt: time("last_tick_at").notNull(),
})

/** How the last read of each repository went (event triggers spec 5.11). */
export const eventReads = sqliteTable("event_reads", {
  /** `owner/name` in lowercase. */
  repository: text("repository").primaryKey(),
  state: text("state").$type<GitHubRepositoryState>().notNull(),
  readAt: time("read_at").notNull(),
  /** The last news to the owner that the sign-in cannot read it. */
  toldAt: time("told_at"),
})

/** The GitHub sign-in, as the reads of the events found it. One row. */
export const eventSignIn = sqliteTable("event_sign_in", {
  id: integer("id").primaryKey(),
  state: text("state").$type<GitHubReadState>().notNull(),
  /** The last news to the owner that there is none. */
  toldAt: time("told_at"),
})
