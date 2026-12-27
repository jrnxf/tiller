// The tables of the store (runner spec 5.2), as Drizzle tables. `migrate.ts`
// creates them. A change here needs a new schema version there.
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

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
 * Who holds a file: a thread that sent it, or `hub` while the line to the
 * hub owes the hub the file. The sweep keeps each file that a row names.
 */
export const attachmentRefs = sqliteTable(
  "attachment_refs",
  {
    /** The thread, or `hub`. */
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
 * and 5.16). Only the socket changes a mark (runner rule 9).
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
 * The key of each GitHub event that needs no report: the service took it, or
 * it was there before the first read (event triggers spec 5.6).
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
