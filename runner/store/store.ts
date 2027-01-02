// The store of the runner (runner spec 5.2): one SQLite database that holds
// the log, the receipts, the queue and the driver data of each thread.
//
// One step is one write (rule 2). A lane stages the entries of a thread and
// gives each its `seq`. The commit of a step writes the staged entries, the
// receipt, the queue and the driver data in one transaction. After a crash,
// the store holds all of them or none.
import {
  lastStarts,
  planPage,
  searchText,
  titleText,
  turnStarts,
  type LastStarts,
} from "@jrnxf/tiller/chat/protocol"
import { Database } from "bun:sqlite"
import {
  and,
  asc,
  between,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

import { accessRows, type AccessRows } from "./access"
import { acpAgentRows, type AcpAgentRows } from "./acp-agents"
import {
  approvedCommandRows,
  type ApprovedCommandRows,
} from "./approved-commands"
import { attachmentRows, type AttachmentRows } from "./attachments"
import {
  automationEventRows,
  type AutomationEventRows,
} from "./automation-events"
import { automationRunRows, type AutomationRunRows } from "./automation-runs"
import { automationRows, type AutomationRows } from "./automations"
import { eventReadRows, type EventReadRows } from "./event-reads"
import { eventRows, type EventRows } from "./events"
import { lastStopRow, type LastStop } from "./last-stop"
import { liveRows, type LiveRows } from "./live"
import { migrate } from "./migrate"
import { planLimitRows, type PlanLimitRows } from "./plan-limits"
import { pushRows, type PushRows } from "./push"
import { receiptKey } from "./receipt-key"
import { run } from "./run"
import { runLogReads, type RunLogReads } from "./run-log"
import {
  attachmentRefs,
  driver,
  entries,
  pullRequests,
  queued,
  receipts,
  repositories,
  repositorySettings,
  runner,
  searchRows,
  searchThreads,
  searchTrash,
  settings,
  threads,
  worktrees,
  threadWork,
} from "./schema"
import { searchLog, searchRowid } from "./search"
import { threadWorkRows, type ThreadWorkRows } from "./thread-work"

import type {
  Command,
  Entry,
  KeptCommand,
  LogCursor,
  QueuedDraft,
  KeepAwake,
  Receipt,
  SearchHits,
  SearchQuery,
  RunnerSettingsPatch,
  ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** The name of the database file in the data folder. */
export const STORE_FILE = "store.db"

/** An entry that the lane made, with the event that it holds. */
export type StoredEntry<E extends { type: string }> = {
  seq: number
  at: number
  turn?: string
  event: E
}

/**
 * The queue of a thread as the store keeps it: the turn that runs, or null,
 * and the messages that wait, in order. The same shape as `QueueState` of
 * runner/queue, kept here so the store does not depend on the queue.
 */
export type SavedQueue = { turn: string | null; queued: QueuedDraft[] }

/** The agent process of a thread: its process group id and start time. */
export type AgentProcess = { group: number; startedAt: number }

/** What the driver of a thread keeps. */
export type SavedDriver = {
  /** The data that the driver needs to resume the thread, or null. */
  data: unknown
  process: AgentProcess | null
}

/** A pull request that a step links to its thread (tools for threads spec 5.12). */
export type NewPullRequest = {
  /** The repository, as `owner/name`. */
  repository: string
  number: number
  /** How the thread got it: `open`, `link` or `branch`. */
  by: string
  /** The first read: what the link knows, before the watch reads it. */
  read: unknown
  /**
   * A link by branch: the step is refused, with `LinkHeld`, when any thread
   * holds the pull request (tools for threads spec, section 6, item 9).
   */
  exclusive?: boolean
}

/** A pull request row of a thread. */
export type StoredPullRequest = Omit<NewPullRequest, "exclusive"> & {
  thread: string
  linkedAt: number
  /** The last read of the watch, in ms, or null before the first one. */
  readAt: number | null
  autoFix: boolean
  tries: number
  /** The head commit of the merge when green mark, or null. */
  approvedHead: string | null
  mergeMark: boolean
  /** The head commit of the last fix notice, or null. */
  fixHead: string | null
}

/** A row of the repository list (runner spec 5.11). */
export type StoredRepository = {
  id: string
  /** The real path of the folder. */
  folder: string
  /** The `owner/name` of the `origin` remote, or null. */
  repository: string | null
  addedAt: number
  /** When the owner trusted it, or null with no mark. */
  trustedAt: number | null
  /** When the runner read the `origin` remote, or null before the first read. */
  readAt: number | null
  /** The hash of the approved setup steps, or null (runner issue 30). */
  setupHash: string | null
}

/** The settings of the runner (tools for threads spec 5.11). */
export type StoredSettings = {
  autoFix: boolean
  keepAwake: KeepAwake
  resumeCutTurn: boolean
  /** The overrides of each repository, by its `owner/name`. */
  repositories: Record<string, { resumeCutTurn: boolean }>
  /** "Pause new runs" (runner spec 5.14). */
  paused: boolean
  /** The automatic settling (thread sections spec 4.6). Null is off. */
  settleAfterDays: number | null
  settleOnPullRequestEnd: boolean
  keepOpenPullRequests: boolean
  /** "Paired devices may add folders" (runner spec 5.11). */
  pairedDevicesAddFolders: boolean
}

/**
 * What the owner decided about the section of a thread (thread sections spec
 * 4.1). State of the reader, not of the log.
 */
export type SectionMarks = {
  /** The settle: its time, and the `newsSeq` of the thread then. */
  settled: { at: number; seq: number } | null
  /** When the owner took the thread back into the active list. */
  returnedAt: number | null
  /** The `newsSeq` at that return: with no news since, no rule settles it. */
  keptSeq: number | null
  /** The snooze: when it ends, and when the owner set it. */
  snooze: { until: number; at: number } | null
}

export const NO_SECTION_MARKS: SectionMarks = Object.freeze({
  settled: null,
  returnedAt: null,
  keptSeq: null,
  snooze: null,
})

/** The state name of a thread, and the time in ms that it got it. */
export type StateMark = { name: string; since: number }

/** The fields of a new thread row. */
export type NewThread = { logId: string; provider: string; place: ThreadPlace }

/** The worktree that the runner made for a thread (runner spec 5.12). */
export type StoredWorktree = typeof worktrees.$inferSelect

/** The fields of a new worktree row, written with the thread row. */
export type NewWorktree = Omit<
  StoredWorktree,
  "thread" | "snapshot" | "removedAt"
>

/** A thread, as the list of threads gives it. */
export type StoredThread = NewThread & {
  id: string
  lastSeq: number
  archived: boolean
  recoveries: number
  /** The seen mark (protocol 5.16), 0 for none. */
  seenSeq: number
}

/**
 * What one step writes besides the staged entries. A field that is left out
 * keeps its row as it is.
 */
export type StepWrite = {
  /**
   * Creates the thread row: the step of `thread.create`, with the row of
   * the worktree of the thread, when it runs in one.
   */
  create?: NewThread & { worktree?: NewWorktree }
  /** The command of the step and its receipt. */
  receipt?: KeptCommand
  /** The whole queue after the step. */
  queue?: SavedQueue
  /**
   * The driver data. `data` replaces the saved data. `process: null` clears
   * the agent process, as each write of a `result` does.
   */
  driver?: { data?: unknown; process?: AgentProcess | null }
  archived?: boolean
  /** The count of restart recoveries in a row: 0 after a turn's own end. */
  recoveries?: number
  /**
   * Raises the seen mark (protocol 5.16): the step appends a message of the
   * owner. A smaller mark than the stored one keeps the stored one.
   */
  seen?: number
  /** The section marks after the step, all of them. */
  section?: SectionMarks
  /**
   * Links a pull request to the thread, with the `pr.link` entry of the
   * same step. A pull request that the thread has keeps its row.
   */
  pullRequest?: NewPullRequest
  /**
   * The files that the thread now holds: a row of `attachment_refs` for
   * each, with the `user.message` of the same step (runner spec 5.9).
   */
  holds?: readonly string[]
  /**
   * Changes the row of the worktree of the thread (runner issue 14): the
   * snapshot and the time of the removal, after git is done. The row of each
   * thread that shares the worktree changes with it.
   */
  worktree?: WorktreeChange
}

/** All that the store writes for a new branch (`Store.branch`). */
export type BranchWrite = {
  thread: string
  /** The thread that the entries come from. The branch holds its files too. */
  from: string
  create: NewThread & { worktree?: NewWorktree }
  /** The whole log, with the `seq` and the `at` of each entry. */
  entries: readonly StoredEntry<{ type: string }>[]
  /** The data that the driver of the new thread starts with. */
  driver: unknown
  receipt: KeptCommand
  /** The title of the row (`writeTitle`), or null. */
  title: string | null
}

/** A change of the row of a worktree: a field that is left out stays. */
export type WorktreeChange = Partial<
  Pick<StoredWorktree, "snapshot" | "removedAt">
>

/** The serial lane of one thread (rule 3). */
export type Lane = {
  /**
   * Stages one entry and writes nothing. Its `seq` is the last `seq` of the
   * lane plus one, staged or committed.
   */
  append<E extends { type: string }>(
    turn: string | undefined,
    event: E,
  ): StoredEntry<E>
  /**
   * Writes the staged entries and the rest of the step in one transaction.
   * A commit that fails stops the lane: the thread host starts again from
   * the store, and `Store.lane` gives a new lane.
   */
  commit(step?: StepWrite): void
  /** The count of staged entries that no commit wrote yet. */
  readonly staged: number
  /**
   * Drops the staged entries and stops the lane, as a failed commit does: a
   * step that threw after it staged entries writes none of them (rule 2).
   */
  abort(): void
}

/** A read after a cursor. `reset`: the reader starts from the beginning. */
export type ReadAfter =
  | { kind: "entries"; entries: Entry[] }
  | { kind: "reset" }

export type Store = {
  /**
   * The id of this runner: a UUID that the store makes at its first open and
   * keeps. Each later open of the same file gives the same id.
   */
  runnerId(): string
  /** The last normal stop of the runner, for its next start. */
  lastStop: LastStop
  /** The lane of a thread. Each call for one thread gives the same lane. */
  lane(thread: string): Lane
  /**
   * The entries after a cursor, in order, at most `limit` of them. A cursor
   * of another log, or past the end of the log, gets a `reset` (protocol
   * 5.1). Null for a thread that the store does not hold.
   */
  readAfter(thread: string, cursor: LogCursor, limit?: number): ReadAfter | null
  /** The whole log of a thread, or null. */
  log(thread: string): { id: string; entries: Entry[] } | null
  /** The id of the log of a thread and its last `seq`, or null. */
  head(thread: string): { id: string; lastSeq: number } | null
  /**
   * The `seq` of the last `n` turn starts before the entry `before`, in
   * `seq` order, and the count of turn starts before the first of them
   * (thread protocol 5.13). A turn start is the first entry of a turn id.
   */
  turnStarts(thread: string, before: number, n: number): LastStarts
  /**
   * A history page (thread protocol 5.14): the entries up to and including
   * the entry `before`, from the start of the turn `turns` turns back, in
   * order, and the count of turn starts before the page. The byte stop cuts
   * it at a turn start, so it holds the newest turns that fit, and at least
   * one turn start.
   */
  page(
    thread: string,
    before: number,
    turns: number,
  ): { entries: Entry[]; earlier: number }
  /** Each command of a thread with its receipt, in no fixed order. */
  receipts(thread: string): KeptCommand[]
  /** The receipt of one command of a thread, or null when it has none. */
  receipt(thread: string, command: string): Receipt | null
  queue(thread: string): SavedQueue | null
  driver(thread: string): SavedDriver | null
  threads(): StoredThread[]
  /** The row of one thread, or null when the store holds no such thread. */
  thread(thread: string): StoredThread | null
  /** When the owner wrote last in a thread, in ms, or null for never. */
  ownerMessageAt(thread: string): number | null
  /** The pull request rows of a thread, or of each thread, oldest link first. */
  pullRequests(thread?: string): StoredPullRequest[]
  /**
   * The rows that the watch may read: no read yet, or a last read that is
   * not merged or closed. Oldest link first.
   */
  openPullRequests(): StoredPullRequest[]
  /**
   * Keeps a read of the watch. False when the row is gone: its thread was
   * deleted while the read ran.
   */
  saveRead(
    key: { thread: string; repository: string; number: number },
    read: unknown,
    at: number,
  ): boolean
  /**
   * Sets the runner's merge when green mark on the head commit that the
   * owner approved, or clears it with null. False when the row is gone.
   */
  setMergeMark(
    key: { thread: string; repository: string; number: number },
    head: string | null,
  ): boolean
  /**
   * Turns auto-fix of a pull request on or off. On turns it off in each
   * other row of the same pull request, so one thread fixes it (build plan,
   * gap 22). With `reset`, a row that was off starts its tries again from
   * 0: only the owner's on resets them, so an agent cannot turn auto-fix off
   * and on to get more tries. False when the row is gone.
   */
  setAutoFix(
    key: { thread: string; repository: string; number: number },
    on: boolean,
    reset: boolean,
  ): boolean
  /**
   * Keeps the head commit of a fix notice. `tried` counts one more try: a
   * notice that the thread took before counts none. False when the row is
   * gone.
   */
  saveFix(
    key: { thread: string; repository: string; number: number },
    head: string,
    tried: boolean,
  ): boolean
  /** Sets the tries of a pull request to 0: each check passed. */
  clearTries(key: { thread: string; repository: string; number: number }): void
  /** The settings of the runner. */
  settings(): StoredSettings
  /**
   * Changes the settings that the patch names, in one transaction, and
   * gives them all. A null override of a repository removes it.
   */
  changeSettings(patch: RunnerSettingsPatch): StoredSettings
  /**
   * A write outside a step (rule 2): the count of restart recoveries,
   * before the driver call of a resume.
   */
  setRecoveries(thread: string, count: number): void
  /** The seen mark of a thread (protocol 5.16), or null for no thread. */
  seenSeq(thread: string): number | null
  /**
   * A write outside a step (rule 2): the seen mark is not an entry, so it
   * needs no turn and no lane. A smaller mark than the stored one keeps the
   * stored one. It gives the mark after the write, or null for no thread.
   */
  raiseSeen(thread: string, seq: number): number | null
  /** The title that the agent wrote for a thread, or null. */
  writtenTitle(thread: string): string | null
  /** A write outside a step (rule 2): the title is not an entry. */
  writeTitle(thread: string, title: string): void
  /** The section marks of a thread: none for no thread. */
  sectionMarks(thread: string): SectionMarks
  /**
   * A write outside a step (rule 2): the end of a snooze that no command
   * asked for. As the seen mark, it is not an entry.
   */
  endSnooze(thread: string): void
  /**
   * The state name of a thread and the time it got it (protocol 5.17), or
   * null for no thread or no mark yet.
   */
  stateMark(thread: string): StateMark | null
  /**
   * A write outside a step (rule 2): the state is not an entry. It gives
   * false, and writes nothing, for no thread.
   */
  setStateMark(thread: string, mark: StateMark): boolean
  /** The time now, by the clock of the store (`StoreOptions.now`). */
  now(): number
  /**
   * Writes a branch in one transaction (edit and branch spec 5): the thread,
   * its log, which is old but for its first entry, and all that stands beside
   * it. The seen mark covers the log. A failure leaves no thread.
   */
  branch(write: BranchWrite): void
  /**
   * Removes each row of a thread in one transaction (`thread.delete`). The
   * receipt of the delete, when given, stays in the same transaction, so a
   * retry of the delete gets it, also after a restart (protocol rule 6).
   */
  deleteThread(thread: string, receipt?: KeptCommand): void
  /**
   * Fills the repository of the place of a thread that has none. A name that
   * the place holds stays.
   */
  namePlace(thread: string, repository: string): void
  /** The search of log text (thread protocol 5.22). */
  search(query: SearchQuery): SearchHits
  /** The rows of the attachment store (runner spec 5.16). */
  readonly attachments: AttachmentRows
  /** The repository list, by folder. */
  repositories(): StoredRepository[]
  /** The worktrees that the runner made, one for each thread at most. */
  worktrees(): StoredWorktree[]
  /** The worktree of a thread, or null. */
  worktree(thread: string): StoredWorktree | null
  /**
   * The other threads that work in the worktree of a thread: a branch and its
   * first thread. Each one has a row of its own.
   */
  worktreeSharers(thread: string): string[]
  /**
   * Changes the row of the worktree of a thread outside a step: the runner
   * found its folder gone (runner issue 14). As `StepWrite.worktree`, it
   * changes the row of each sharer too.
   */
  changeWorktree(thread: string, change: WorktreeChange): void
  /**
   * Adds a folder to the repository list, or finds its row. `trust: true`
   * sets the mark, and `false` takes it back. A `repository` that is not null
   * replaces the one of the row. The caller read the `origin` remote just
   * before, so the row gets the time of the read.
   */
  putRepository(row: {
    folder: string
    repository: string | null
    trust: boolean
  }): StoredRepository
  /**
   * Adds a folder with no mark and no repository, before the read of its
   * `origin` remote. Null when the list holds the folder already.
   */
  noteRepository(folder: string): StoredRepository | null
  /**
   * Sets the repository that a read of the `origin` remote found (null
   * keeps the one of the row), and the time of the read. It never adds a
   * row, so a row that the owner took off the list during the read stays
   * off.
   */
  nameRepository(id: string, repository: string | null): void
  /** Sets or takes back the mark of a row. Null when no row has the id. */
  trustRepository(id: string, trust: boolean): StoredRepository | null
  /**
   * Sets the hash of the setup steps that the owner approved (runner issue
   * 30). Null when no row has the id.
   */
  approveSetup(id: string, hash: string): StoredRepository | null
  /** Takes a row off the list, with its mark. False when no row has the id. */
  deleteRepository(id: string): boolean
  /** The ACP agents of the owner (more drivers spec 5.10). */
  readonly acpAgents: AcpAgentRows
  /** The last plan limits of each provider (more drivers spec 5.8). */
  readonly planLimits: PlanLimitRows
  readonly threadWork: ThreadWorkRows
  /** The approvals of git shell settings (runner spec 5.11). */
  readonly approvedCommands: ApprovedCommandRows
  /** What the runner remembers of its reads of GitHub (event triggers 5.6). */
  readonly events: EventRows
  /** How those reads go, and what the owner heard of it (its 5.11). */
  readonly eventReads: EventReadRows
  /** The pairings and the paired devices (no server spec 5.2). */
  readonly access: AccessRows
  /** The push subscriptions and claims (no server spec 5.6). */
  readonly push: PushRows
  /** The Live Activity of each phone (phone app spec 5.6). */
  readonly live: LiveRows
  /** The automations, their settings and the last tick (no server 5.8). */
  readonly automations: AutomationRows
  /** The history of the automations. */
  readonly automationRuns: AutomationRunRows
  /** The GitHub events that the automations took. */
  readonly automationEvents: AutomationEventRows
  /** What the log says of the runs of the automations. */
  readonly runLog: RunLogReads
  /**
   * Does writes of more than one kind as one: all of them, or none when
   * `work` throws. A call inside another one takes back only its own writes.
   * `work` never waits, and stages no entry of a lane.
   */
  transact<T>(work: () => T): T
  close(): void
}

export type StoreOptions = {
  /** The data folder. The runner gives the folder of runner spec 5.2. */
  folder: string
  /** The clock of `at`, in ms. */
  now?: () => number
}

/** The transaction of a write. */
type Tx = Parameters<Parameters<BunSQLiteDatabase["transaction"]>[0]>[0]

/**
 * The rows of the log search for the entries of one step (thread protocol
 * 5.22), in the transaction of the entries. The id of a row names the thread
 * and the entry (./search.ts), and the triggers of `search_rows` keep the
 * FTS5 index in step. A title replaces the row of the title, and an empty
 * title only removes it.
 */
function writeSearchRows(
  tx: Tx,
  thread: string,
  staged: StoredEntry<{ type: string }>[],
): void {
  const rows: { seq: number; text: string }[] = []
  // A dropped steer comes again as a `user.message`, so its row goes: else a
  // search finds one message two times.
  const dropped: string[] = []
  let title: { seq: number; text: string } | undefined
  for (const entry of staged) {
    const text = searchText(entry.event)
    if (text !== null) rows.push({ seq: entry.seq, text })
    const { type, id } = entry.event as { type: string; id?: unknown }
    if (type === "steer.drop" && typeof id === "string") dropped.push(id)
    const next = titleText(entry.event)
    if (next !== undefined) title = { seq: entry.seq, text: next }
  }
  if (rows.length === 0 && title === undefined && dropped.length === 0) return
  const [found] = run(() =>
    tx
      .select({ id: searchThreads.id, titleSeq: searchThreads.titleSeq })
      .from(searchThreads)
      .where(eq(searchThreads.thread, thread))
      .all(),
  )
  const key =
    found ??
    run(() =>
      tx
        .insert(searchThreads)
        .values({ thread })
        .returning({ id: searchThreads.id, titleSeq: searchThreads.titleSeq })
        .get(),
    )
  const insert = (some: typeof rows) => {
    if (some.length === 0) return
    // The id passes as a bigint: past 2^53 a number loses its low bits.
    run(() =>
      tx
        .insert(searchRows)
        .values(
          some.map((row) => ({
            id: sql<number>`${searchRowid(key.id, row.seq)}`,
            text: row.text,
          })),
        )
        .run(),
    )
  }
  // Before the removals: a branch writes a steer and its drop in one step.
  insert(rows)
  if (dropped.length > 0) {
    const steers = run(() =>
      tx
        .select({ seq: entries.seq })
        .from(entries)
        .where(
          and(
            eq(entries.thread, thread),
            eq(eventField("type"), "steer"),
            inArray(eventField("id"), dropped),
          ),
        )
        .all(),
    )
    for (const { seq } of steers) {
      const old = searchRowid(key.id, seq)
      run(() =>
        tx
          .delete(searchRows)
          .where(eq(searchRows.id, sql`${old}`))
          .run(),
      )
    }
  }
  if (title !== undefined) {
    if (key.titleSeq !== null) {
      const old = searchRowid(key.id, key.titleSeq)
      run(() =>
        tx
          .delete(searchRows)
          .where(eq(searchRows.id, sql`${old}`))
          .run(),
      )
    }
    if (title.text !== "") insert([title])
    const titleSeq = title.text === "" ? null : title.seq
    run(() =>
      tx
        .update(searchThreads)
        .set({ titleSeq })
        .where(eq(searchThreads.id, key.id))
        .run(),
    )
  }
}

/**
 * The threads that work in the worktree of a thread, with the thread: a
 * branch has the folder of its first thread (edit and branch spec 5). Their
 * rows change together (`writeWorktree`), so the rows of one worktree agree
 * on `removedAt`. A later worktree that took the folder and the branch name
 * of a removed one does not.
 */
function holdersOf(orm: BunSQLiteDatabase | Tx, thread: string): string[] {
  const own = run(() =>
    orm.select().from(worktrees).where(eq(worktrees.thread, thread)).get(),
  )
  if (own === undefined) return []
  const rows = run(() =>
    orm
      .select({ thread: worktrees.thread })
      .from(worktrees)
      .where(
        and(
          eq(worktrees.main, own.main),
          eq(worktrees.folder, own.folder),
          eq(worktrees.branch, own.branch),
          own.removedAt === null
            ? isNull(worktrees.removedAt)
            : eq(worktrees.removedAt, own.removedAt),
        ),
      )
      .all(),
  )
  return rows.map((row) => row.thread)
}

/** Changes the worktree of a thread, in the row of each thread that has it. */
function writeWorktree(tx: Tx, thread: string, change: WorktreeChange): void {
  const holders = holdersOf(tx, thread)
  if (holders.length === 0) return
  run(() =>
    tx
      .update(worktrees)
      .set(change)
      .where(inArray(worktrees.thread, holders))
      .run(),
  )
}

/** The count of rows of one insert: SQLite takes 32,766 values in one. */
const INSERT_ROWS = 1000

function* chunksOf<T>(rows: readonly T[]): Generator<T[]> {
  for (let at = 0; at < rows.length; at += INSERT_ROWS) {
    yield rows.slice(at, at + INSERT_ROWS)
  }
}

function writeEntries(
  tx: Tx,
  thread: string,
  staged: readonly StoredEntry<{ type: string }>[],
): void {
  for (const some of chunksOf(staged)) {
    const rows = some.map((entry) => ({
      thread,
      seq: entry.seq,
      turn: entry.turn ?? null,
      body: JSON.stringify(entry),
    }))
    run(() => tx.insert(entries).values(rows).run())
    writeSearchRows(tx, thread, some)
  }
}

/**
 * Takes a deleted thread out of the log search: its key leaves
 * `search_threads`, so no search finds its rows, and goes to `search_trash`.
 * The rows stay for `pruneSearchRows`, because their removal from the FTS5
 * index costs time for each row.
 */
function trashSearchRows(tx: Tx, thread: string): boolean {
  const [found] = run(() =>
    tx
      .delete(searchThreads)
      .where(eq(searchThreads.thread, thread))
      .returning({ id: searchThreads.id })
      .all(),
  )
  if (found === undefined) return false
  run(() => tx.insert(searchTrash).values({ key: found.id }).run())
  return true
}

/** The count of rows that one call of `pruneSearchRows` removes at most. */
const PRUNE_BATCH = 100
/** The count of failed batches in a row after which the removal stops. */
const PRUNE_TRIES = 5
/** The pause before a failed batch runs again. */
const PRUNE_RETRY_MS = 1000

/**
 * Removes at most `PRUNE_BATCH` rows of one deleted thread from the log
 * search, in a short transaction of its own. Gives true while rows of
 * deleted threads remain.
 */
function pruneSearchRows(orm: BunSQLiteDatabase): boolean {
  return orm.transaction(
    (tx) => {
      const trash = run(() =>
        tx.select({ key: searchTrash.key }).from(searchTrash).limit(1).get(),
      )
      if (trash === undefined) return false
      const from = searchRowid(trash.key, 0)
      const to = from + 2n ** 32n
      const batch = tx
        .select({ id: searchRows.id })
        .from(searchRows)
        .where(sql`${searchRows.id} >= ${from} AND ${searchRows.id} < ${to}`)
        .limit(PRUNE_BATCH)
      // Only the count of the ids counts: past 2^53 a number is not exact.
      const removed = run(() =>
        tx
          .delete(searchRows)
          .where(inArray(searchRows.id, batch))
          .returning({ id: searchRows.id })
          .all(),
      )
      if (removed.length < PRUNE_BATCH) {
        run(() =>
          tx.delete(searchTrash).where(eq(searchTrash.key, trash.key)).run(),
        )
      }
      return true
    },
    { behavior: "immediate" },
  )
}

function parseEntries(rows: { body: string }[]): Entry[] {
  return rows.map((row) => JSON.parse(row.body) as Entry)
}

/**
 * A step with an exclusive link found the pull request held by a thread. The
 * store wrote nothing, dropped the staged entries, and the lane goes on.
 */
export class LinkHeld extends Error {
  constructor(repository: string, number: number) {
    super(`A thread holds the pull request ${repository}#${number}.`)
    this.name = "LinkHeld"
  }
}

class LaneStopped extends Error {
  constructor(thread: string) {
    super(`The lane of thread ${thread} stopped. Read the thread again.`)
  }
}

// The value that each durability PRAGMA must read back, and the lock of the
// store. A PRAGMA that SQLite cannot apply does not throw: `journal_mode`
// gives the mode that it kept.
const DURABILITY = {
  locking_mode: "exclusive",
  journal_mode: "wal",
  synchronous: 2, // FULL
  fullfsync: 1,
  checkpoint_fullfsync: 1,
} as const

/** Throws when a durability PRAGMA of the connection has another value. */
function checkDurability(orm: BunSQLiteDatabase): void {
  for (const [name, want] of Object.entries(DURABILITY)) {
    const [row] = run(() =>
      orm.all<Record<string, unknown>>(sql.raw(`PRAGMA ${name}`)),
    )
    const value = row?.[name]
    if (value !== want) {
      throw new Error(
        `The store needs PRAGMA ${name} = ${want}, and SQLite gives ${String(value)}.`,
      )
    }
  }
}

/** Another runner holds the store open. */
export class StoreLocked extends Error {
  constructor(file: string, options: { cause: unknown }) {
    super(
      `Another runner holds the store ${file}. Stop it before you start this one.`,
      options,
    )
    this.name = "StoreLocked"
  }
}

function isBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "SQLITE_BUSY" || error.code === "SQLITE_LOCKED")
  )
}

/**
 * Opens the database and takes its lock. One runner holds the store at a
 * time: two runners would give the same `seq` to two entries of a thread.
 * In the exclusive locking mode, the first write takes a lock on the file
 * that SQLite keeps until the connection closes. The OS lets the lock go
 * when the process dies, so a crash leaves no stale lock. WAL stays on. A
 * reader in another process waits too: the runner reads through this
 * connection only.
 */
function openLockedOnce(file: string): Database {
  const client = new Database(file, { create: true, strict: true })
  try {
    client.exec("PRAGMA locking_mode = EXCLUSIVE")
    // Durability (runner spec 5.2). On macOS, fsync alone does not flush the
    // cache of the drive, so a loss of power could lose a committed receipt.
    client.exec("PRAGMA journal_mode = WAL")
    client.exec("PRAGMA synchronous = FULL")
    client.exec("PRAGMA fullfsync = ON")
    client.exec("PRAGMA checkpoint_fullfsync = ON")
    // A delete zeroes the old bytes, so a removed agent leaves no copy of
    // its environment in a free page (more drivers issue 11). The default
    // of Bun, FAST, skips a page that goes to the free list.
    client.exec("PRAGMA secure_delete = ON")
    // The write at open takes the lock now, not at the first command.
    client.exec("BEGIN EXCLUSIVE")
    client.exec("COMMIT")
  } catch (error) {
    client.close()
    if (isBusy(error)) throw new StoreLocked(file, { cause: error })
    throw error
  }
  return client
}

/** How long an open waits for a runner that opens the store at this moment. */
const LOCK_WAIT_MS = 500

/**
 * Opens the store, and tries again for a moment when it is held. Runners that
 * open a new store at the same moment each read it first and refuse each
 * other, so none got it. In the exclusive locking mode a refused connection
 * keeps its read lock, so `busy_timeout` does not help: only the close of it
 * lets the others go on. The random pause puts them out of step.
 */
function openLocked(file: string): Database {
  const until = performance.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      return openLockedOnce(file)
    } catch (error) {
      if (!(error instanceof StoreLocked) || performance.now() >= until)
        throw error
      Bun.sleepSync(5 + Math.random() * 25)
    }
  }
}

/** Reads the id of the runner, and makes and saves it when the row is missing. */
function runnerRow(orm: BunSQLiteDatabase, now: () => number): string {
  return orm.transaction(
    (tx) => {
      run(() =>
        tx
          .insert(runner)
          .values({ key: 1, id: crypto.randomUUID(), createdAt: now() })
          .onConflictDoNothing()
          .run(),
      )
      const row = run(() =>
        tx
          .select({ id: runner.id })
          .from(runner)
          .where(eq(runner.key, 1))
          .get(),
      )
      if (!row) throw new Error("The store holds no runner id.")
      return row.id
    },
    { behavior: "immediate" },
  )
}

function storedThread(row: typeof threads.$inferSelect): StoredThread {
  return {
    id: row.id,
    logId: row.logId,
    provider: row.provider,
    place: JSON.parse(row.place) as ThreadPlace,
    lastSeq: row.lastSeq,
    archived: row.archived,
    recoveries: row.recoveries,
    seenSeq: row.seenSeq,
  }
}

/** The columns of the section marks. */
function sectionColumns(marks: SectionMarks) {
  const { settled, returnedAt, keptSeq, snooze } = marks
  return {
    settledAt: settled?.at ?? null,
    settledSeq: settled?.seq ?? null,
    returnedAt,
    keptSeq,
    snoozedUntil: snooze?.until ?? null,
    snoozedAt: snooze?.at ?? null,
  }
}

function pullRequestOf(
  row: typeof pullRequests.$inferSelect,
): StoredPullRequest {
  return {
    thread: row.thread,
    repository: row.repository,
    number: row.number,
    by: row.linkedBy,
    read: JSON.parse(row.read) as unknown,
    linkedAt: row.linkedAt,
    readAt: row.readAt,
    autoFix: row.autoFix,
    tries: row.tries,
    approvedHead: row.approvedHead,
    mergeMark: row.mergeMark,
    fixHead: row.fixHead,
  }
}

/** A field of the event of an entry: its body is JSON text. */
function eventField(path: string) {
  return sql<string | null>`json_extract(${entries.body}, ${`$.event.${path}`})`
}

/** The where clause of one pull request row. */
function pullRequestKey(key: {
  thread: string
  repository: string
  number: number
}) {
  return and(
    eq(pullRequests.thread, key.thread),
    eq(pullRequests.repository, key.repository),
    eq(pullRequests.number, key.number),
  )
}

export function openStore(options: StoreOptions): Store {
  const now = options.now ?? Date.now
  mkdirSync(options.folder, { recursive: true })
  const client = openLocked(join(options.folder, STORE_FILE))
  const orm = drizzle({ client })
  try {
    checkDurability(orm)
    migrate(client, orm, now)
  } catch (error) {
    // `close(true)`: a plain close leaves a zombie connection while a
    // prepared statement of Drizzle lives, and the zombie keeps the
    // exclusive lock until the process exits.
    client.close(true)
    throw error
  }

  let id: string
  let key: Uint8Array
  try {
    id = runnerRow(orm, now)
    // Under the store lock: no other runner writes the key at the same time.
    key = receiptKey(options.folder)
  } catch (error) {
    client.close(true)
    throw error
  }

  const lanes = new Map<string, Lane & { stop(): void }>()

  // The removal of the search rows of deleted threads: one batch for each
  // turn of the event loop, so a delete of a long thread does not hold the
  // runner. A store that closes with rows left goes on at the next open.
  // The store holds `locking_mode EXCLUSIVE`, so no other connection makes a
  // batch fail. A failure comes from, for example, a full disk or an I/O
  // error. A failed batch tries again after a pause, up to PRUNE_TRIES times
  // in a row. After that the removal waits. Only the delete of a thread that
  // has a key in `search_threads` starts it again (the next open does too).
  let pruneTimer: ReturnType<typeof setTimeout> | null = null
  let pruneFails = 0
  let closed = false
  function prune(delay = 0): void {
    if (pruneTimer !== null || closed) return
    pruneTimer = setTimeout(() => {
      pruneTimer = null
      if (closed) return
      try {
        const more = pruneSearchRows(orm)
        pruneFails = 0
        if (more) prune()
      } catch (error) {
        pruneFails += 1
        if (pruneFails < PRUNE_TRIES) {
          prune(PRUNE_RETRY_MS)
          return
        }
        pruneFails = 0
        console.error("The removal of old search rows failed.", error)
      }
    }, delay)
  }
  prune()

  function readSettings(): StoredSettings {
    const row = run(() =>
      orm
        .select({
          autoFix: settings.autoFix,
          keepAwake: settings.keepAwake,
          resumeCutTurn: settings.resumeCutTurn,
          paused: settings.paused,
          settleAfterDays: settings.settleAfterDays,
          settleOnPullRequestEnd: settings.settleOnPullRequestEnd,
          keepOpenPullRequests: settings.keepOpenPullRequests,
          pairedDevicesAddFolders: settings.pairedDevicesAddFolders,
        })
        .from(settings)
        .where(eq(settings.key, 1))
        .get(),
    )
    const overrides = run(() =>
      orm
        .select()
        .from(repositorySettings)
        .orderBy(asc(repositorySettings.repository))
        .all(),
    )
    return {
      autoFix: row?.autoFix ?? false,
      keepAwake: row?.keepAwake ?? "power",
      resumeCutTurn: row?.resumeCutTurn ?? true,
      paused: row?.paused ?? false,
      // Null is off, so only a store with no row takes the default.
      settleAfterDays: row === undefined ? 7 : row.settleAfterDays,
      settleOnPullRequestEnd: row?.settleOnPullRequestEnd ?? true,
      keepOpenPullRequests: row?.keepOpenPullRequests ?? false,
      pairedDevicesAddFolders: row?.pairedDevicesAddFolders ?? false,
      repositories: Object.fromEntries(
        overrides.map((o) => [
          o.repository,
          { resumeCutTurn: o.resumeCutTurn },
        ]),
      ),
    }
  }

  function lastSeq(thread: string): number {
    const row = run(() =>
      orm
        .select({ lastSeq: threads.lastSeq })
        .from(threads)
        .where(eq(threads.id, thread))
        .get(),
    )
    return row?.lastSeq ?? 0
  }

  function makeLane(thread: string): Lane & { stop(): void } {
    let committed = lastSeq(thread)
    let staged: StoredEntry<{ type: string }>[] = []
    let stopped = false

    function stop() {
      stopped = true
      staged = []
      if (lanes.get(thread) === lane) lanes.delete(thread)
    }

    function write(step: StepWrite, last: number) {
      orm.transaction(
        (tx) => {
          // First, so a refused link writes nothing of the step.
          const link = step.pullRequest
          if (link?.exclusive) {
            const held = run(() =>
              tx
                .select({ thread: pullRequests.thread })
                .from(pullRequests)
                .where(
                  and(
                    eq(pullRequests.repository, link.repository),
                    eq(pullRequests.number, link.number),
                  ),
                )
                .get(),
            )
            if (held) throw new LinkHeld(link.repository, link.number)
          }
          if (step.create) {
            const { logId, provider, place, worktree } = step.create
            run(() =>
              tx
                .insert(threads)
                .values({
                  id: thread,
                  logId,
                  provider,
                  place: JSON.stringify(place),
                })
                .run(),
            )
            if (worktree !== undefined) {
              run(() =>
                tx
                  .insert(worktrees)
                  .values({ thread, ...worktree })
                  .run(),
              )
            }
          }
          const updated = run(() =>
            tx
              .update(threads)
              .set({
                lastSeq: last,
                ...(step.archived === undefined
                  ? {}
                  : { archived: step.archived }),
                ...(step.recoveries === undefined
                  ? {}
                  : { recoveries: step.recoveries }),
                ...(step.seen === undefined
                  ? {}
                  : { seenSeq: sql`max(${threads.seenSeq}, ${step.seen})` }),
                ...(step.section === undefined
                  ? {}
                  : sectionColumns(step.section)),
              })
              .where(eq(threads.id, thread))
              .returning({ id: threads.id })
              .all(),
          )
          if (updated.length !== 1) {
            throw new Error(`The store holds no thread ${thread}.`)
          }
          writeEntries(tx, thread, staged)
          if (step.worktree !== undefined) {
            writeWorktree(tx, thread, step.worktree)
          }
          if (step.receipt) {
            const { command, receipt } = step.receipt
            run(() =>
              tx
                .insert(receipts)
                .values({
                  thread,
                  command: command.id,
                  body: JSON.stringify(command),
                  receipt: JSON.stringify(receipt),
                })
                .run(),
            )
          }
          if (step.queue) {
            const { turn, queued: waiting } = step.queue
            run(() => tx.delete(queued).where(eq(queued.thread, thread)).run())
            const rows = [
              ...(turn === null
                ? []
                : [{ thread, place: 0, turn, message: null }]),
              ...waiting.map((message, index) => ({
                thread,
                place: index + 1,
                turn: null,
                message: JSON.stringify(message),
              })),
            ]
            if (rows.length > 0) {
              run(() => tx.insert(queued).values(rows).run())
            }
          }
          if (step.pullRequest) {
            const { repository, number, by, read } = step.pullRequest
            // A new row takes the default of Settings, unless another
            // thread fixes the same pull request already (gap 22).
            const fixed = run(() =>
              tx
                .select({ thread: pullRequests.thread })
                .from(pullRequests)
                .where(
                  and(
                    eq(pullRequests.repository, repository),
                    eq(pullRequests.number, number),
                    eq(pullRequests.autoFix, true),
                  ),
                )
                .get(),
            )
            const byDefault = run(() =>
              tx
                .select({ autoFix: settings.autoFix })
                .from(settings)
                .where(eq(settings.key, 1))
                .get(),
            )
            run(() =>
              tx
                .insert(pullRequests)
                .values({
                  thread,
                  repository,
                  number,
                  linkedBy: by,
                  linkedAt: now(),
                  read: JSON.stringify(read),
                  autoFix: fixed === undefined && byDefault?.autoFix === true,
                })
                .onConflictDoNothing()
                .run(),
            )
          }
          const holds = [...new Set(step.holds ?? [])]
          if (holds.length > 0) {
            run(() =>
              tx
                .insert(attachmentRefs)
                .values(holds.map((hash) => ({ owner: thread, hash })))
                .onConflictDoNothing()
                .run(),
            )
          }
          const saved = step.driver
          if (
            saved &&
            (saved.data !== undefined || saved.process !== undefined)
          ) {
            const { data, process } = saved
            const set = {
              ...(data === undefined ? {} : { data: JSON.stringify(data) }),
              ...(process === undefined
                ? {}
                : {
                    processGroup: process?.group ?? null,
                    processStartedAt: process?.startedAt ?? null,
                  }),
            }
            run(() =>
              tx
                .insert(driver)
                .values({ thread, ...set })
                .onConflictDoUpdate({ target: driver.thread, set })
                .run(),
            )
          }
        },
        { behavior: "immediate" },
      )
    }

    const lane: Lane & { stop(): void } = {
      stop,
      get staged() {
        return staged.length
      },
      abort: stop,
      append(turn, event) {
        if (stopped) throw new LaneStopped(thread)
        const seq = (staged.at(-1)?.seq ?? committed) + 1
        const entry = {
          seq,
          at: now(),
          ...(turn === undefined ? {} : { turn }),
          event,
        }
        // The lane keeps a copy, so a change of the returned entry before the
        // commit does not change what the commit writes.
        staged.push({ ...entry })
        return entry
      },
      commit(step = {}) {
        if (stopped) throw new LaneStopped(thread)
        const last = staged.at(-1)?.seq ?? committed
        try {
          write(step, last)
        } catch (error) {
          // A refused link drops its staged entries, and the lane goes on.
          if (error instanceof LinkHeld) staged = []
          else stop()
          throw error
        }
        committed = last
        staged = []
      },
    }
    return lane
  }

  /** The `seq` of each turn start of a log, through the `entries_turn` index. */
  function startsOf(thread: string): number[] {
    const rows = run(() =>
      orm
        .select({ seq: sql<number>`min(${entries.seq})`, turn: entries.turn })
        .from(entries)
        .where(and(eq(entries.thread, thread), isNotNull(entries.turn)))
        .groupBy(entries.turn)
        .all(),
    )
    return turnStarts(rows)
  }

  // Drizzle builds the SQL of a query each time it runs, which costs more
  // than the read itself on the small reads below, so these two are built
  // once and run with values.
  const threadById = orm
    .select()
    .from(threads)
    .where(eq(threads.id, sql.placeholder("thread")))
    .prepare()
  const entriesAfter = orm
    .select({ body: entries.body })
    .from(entries)
    .where(
      and(
        eq(entries.thread, sql.placeholder("thread")),
        gt(entries.seq, sql.placeholder("seq")),
      ),
    )
    .orderBy(asc(entries.seq))
    // In SQLite a negative LIMIT means no limit.
    .limit(sql.placeholder("limit"))
    .prepare()

  function threadRow(thread: string) {
    return run(() => threadById.get({ thread }))
  }

  const files = attachmentRows(orm)
  const automationEvents = automationEventRows(orm)

  return {
    runnerId: () => id,
    lastStop: lastStopRow(orm),
    attachments: files,
    planLimits: planLimitRows(orm),
    threadWork: threadWorkRows(orm),
    approvedCommands: approvedCommandRows(orm, now),
    events: eventRows(orm, now),
    eventReads: eventReadRows(orm),
    access: accessRows(orm),
    push: pushRows(orm),
    live: liveRows(orm),
    automations: automationRows(orm, id),
    automationRuns: automationRunRows(orm, automationEvents),
    automationEvents,
    runLog: runLogReads(orm),
    transact: (work) => orm.transaction(work, { behavior: "immediate" }),
    acpAgents: acpAgentRows(orm, {
      receiptKey: key,
      checkpoint: () => {
        const [row] = run(() =>
          orm.all<{ busy: number }>(sql`PRAGMA wal_checkpoint(TRUNCATE)`),
        )
        // A reader held the WAL, so it can keep a copy until the next
        // checkpoint. The line names no value.
        if (row?.busy !== 0) {
          console.warn(
            "The checkpoint after an agent remove did not end: a reader held the store.",
          )
        }
      },
    }),
    now,

    lane(thread) {
      const known = lanes.get(thread)
      if (known) return known
      const made = makeLane(thread)
      lanes.set(thread, made)
      return made
    },

    readAfter(thread, cursor, limit) {
      // In SQLite a negative LIMIT means no limit.
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
        throw new Error(`The limit must be a positive whole number: ${limit}.`)
      }
      const row = threadRow(thread)
      if (!row) return null
      if (cursor.log !== row.logId || cursor.seq > row.lastSeq) {
        return { kind: "reset" }
      }
      // A commit writes the entries and `last_seq` in one transaction, so
      // no entry comes after it. A caller at the end of the log needs no
      // read of the entries.
      if (cursor.seq === row.lastSeq) return { kind: "entries", entries: [] }
      const rows = run(() =>
        entriesAfter.all({ thread, seq: cursor.seq, limit: limit ?? -1 }),
      )
      return { kind: "entries", entries: parseEntries(rows) }
    },

    log(thread) {
      const row = threadRow(thread)
      if (!row) return null
      const rows = run(() =>
        orm
          .select({ body: entries.body })
          .from(entries)
          .where(eq(entries.thread, thread))
          .orderBy(asc(entries.seq))
          .all(),
      )
      return { id: row.logId, entries: parseEntries(rows) }
    },

    head(thread) {
      const row = threadRow(thread)
      return row ? { id: row.logId, lastSeq: row.lastSeq } : null
    },

    turnStarts(thread, before, n) {
      return lastStarts(startsOf(thread), before, n)
    },

    page(thread, before, turns) {
      const { first, earlier } = planPage({
        starts: startsOf(thread),
        before,
        turns,
        // The size of each body as UTF-8, as the body is the JSON of the
        // entry. `octet_length` reads it from the record header, not from
        // the body, so the stop reads no body that the page leaves out.
        sizes: (from, to) =>
          run(() =>
            orm
              .select({ bytes: sql<number>`octet_length(${entries.body})` })
              .from(entries)
              .where(
                and(eq(entries.thread, thread), between(entries.seq, from, to)),
              )
              .orderBy(asc(entries.seq))
              .all(),
          ).map((row) => row.bytes),
      })
      const rows = run(() =>
        orm
          .select({ body: entries.body })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              between(entries.seq, first, before),
            ),
          )
          .orderBy(asc(entries.seq))
          .all(),
      )
      return { entries: parseEntries(rows), earlier }
    },

    receipts(thread) {
      const rows = run(() =>
        orm.select().from(receipts).where(eq(receipts.thread, thread)).all(),
      )
      return rows.map((row) => ({
        command: JSON.parse(row.body) as Command,
        receipt: JSON.parse(row.receipt) as Receipt,
      }))
    },

    receipt(thread, command) {
      const row = run(() =>
        orm
          .select({ receipt: receipts.receipt })
          .from(receipts)
          .where(
            and(eq(receipts.thread, thread), eq(receipts.command, command)),
          )
          .get(),
      )
      return row === undefined ? null : (JSON.parse(row.receipt) as Receipt)
    },

    queue(thread) {
      if (!threadRow(thread)) return null
      const rows = run(() =>
        orm
          .select()
          .from(queued)
          .where(eq(queued.thread, thread))
          .orderBy(asc(queued.place))
          .all(),
      )
      let turn: string | null = null
      const waiting: QueuedDraft[] = []
      for (const row of rows) {
        if (row.place === 0) turn = row.turn
        else if (row.message !== null) {
          waiting.push(JSON.parse(row.message) as QueuedDraft)
        }
      }
      return { turn, queued: waiting }
    },

    driver(thread) {
      const row = run(() =>
        orm.select().from(driver).where(eq(driver.thread, thread)).get(),
      )
      if (!row) return null
      return {
        data: row.data === null ? null : (JSON.parse(row.data) as unknown),
        process:
          row.processGroup === null || row.processStartedAt === null
            ? null
            : { group: row.processGroup, startedAt: row.processStartedAt },
      }
    },

    threads() {
      const rows = run(() =>
        orm.select().from(threads).orderBy(asc(threads.id)).all(),
      )
      return rows.map(storedThread)
    },

    thread(thread) {
      const row = threadRow(thread)
      return row === undefined ? null : storedThread(row)
    },

    ownerMessageAt(thread) {
      const row = run(() =>
        orm
          .select({ body: entries.body })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              inArray(eventField("type"), ["user.message", "steer"]),
              or(
                isNull(eventField("from")),
                eq(eventField("from.kind"), "device"),
              ),
            ),
          )
          .orderBy(desc(entries.seq))
          .limit(1)
          .get(),
      )
      return row === undefined ? null : (JSON.parse(row.body) as Entry).at
    },

    pullRequests(thread) {
      const query = orm
        .select()
        .from(pullRequests)
        .orderBy(asc(pullRequests.linkedAt), asc(pullRequests.number))
      const rows = run(() =>
        thread === undefined
          ? query.all()
          : query.where(eq(pullRequests.thread, thread)).all(),
      )
      return rows.map(pullRequestOf)
    },

    openPullRequests() {
      const state = sql`json_extract(${pullRequests.read}, '$.state')`
      const rows = run(() =>
        orm
          .select()
          .from(pullRequests)
          .where(
            or(
              isNull(pullRequests.readAt),
              isNull(state),
              notInArray(state, ["merged", "closed"]),
            ),
          )
          .orderBy(asc(pullRequests.linkedAt), asc(pullRequests.number))
          .all(),
      )
      return rows.map(pullRequestOf)
    },

    saveRead(key, read, at) {
      const updated = run(() =>
        orm
          .update(pullRequests)
          .set({ read: JSON.stringify(read), readAt: at })
          .where(pullRequestKey(key))
          .returning({ number: pullRequests.number })
          .all(),
      )
      return updated.length === 1
    },

    setMergeMark(key, head) {
      const updated = run(() =>
        orm
          .update(pullRequests)
          .set({ mergeMark: head !== null, approvedHead: head })
          .where(pullRequestKey(key))
          .returning({ number: pullRequests.number })
          .all(),
      )
      return updated.length === 1
    },

    setAutoFix(key, on, reset) {
      return orm.transaction(
        (tx) => {
          const row = run(() =>
            tx
              .select({ autoFix: pullRequests.autoFix })
              .from(pullRequests)
              .where(pullRequestKey(key))
              .get(),
          )
          if (row === undefined) return false
          if (row.autoFix === on) return true
          run(() =>
            tx
              .update(pullRequests)
              .set(on && reset ? { autoFix: true, tries: 0 } : { autoFix: on })
              .where(pullRequestKey(key))
              .run(),
          )
          if (on) {
            run(() =>
              tx
                .update(pullRequests)
                .set({ autoFix: false })
                .where(
                  and(
                    eq(pullRequests.repository, key.repository),
                    eq(pullRequests.number, key.number),
                    ne(pullRequests.thread, key.thread),
                  ),
                )
                .run(),
            )
          }
          return true
        },
        { behavior: "immediate" },
      )
    },

    saveFix(key, head, tried) {
      const updated = run(() =>
        orm
          .update(pullRequests)
          .set(
            tried
              ? { fixHead: head, tries: sql`${pullRequests.tries} + 1` }
              : { fixHead: head },
          )
          .where(pullRequestKey(key))
          .returning({ number: pullRequests.number })
          .all(),
      )
      return updated.length === 1
    },

    clearTries(key) {
      run(() =>
        orm
          .update(pullRequests)
          .set({ tries: 0 })
          .where(pullRequestKey(key))
          .run(),
      )
    },

    settings: readSettings,

    changeSettings(patch) {
      const { autoFix, keepAwake, resumeCutTurn, paused } = patch
      const { settleAfterDays, settleOnPullRequestEnd, keepOpenPullRequests } =
        patch
      const { pairedDevicesAddFolders } = patch
      const row = {
        ...(autoFix === undefined ? {} : { autoFix }),
        ...(keepAwake === undefined ? {} : { keepAwake }),
        ...(resumeCutTurn === undefined ? {} : { resumeCutTurn }),
        ...(paused === undefined ? {} : { paused }),
        ...(settleAfterDays === undefined ? {} : { settleAfterDays }),
        ...(settleOnPullRequestEnd === undefined
          ? {}
          : { settleOnPullRequestEnd }),
        ...(keepOpenPullRequests === undefined ? {} : { keepOpenPullRequests }),
        ...(pairedDevicesAddFolders === undefined
          ? {}
          : { pairedDevicesAddFolders }),
      }
      orm.transaction(
        (tx) => {
          if (Object.keys(row).length > 0) {
            run(() =>
              tx
                .insert(settings)
                .values({ key: 1, ...row })
                .onConflictDoUpdate({ target: settings.key, set: row })
                .run(),
            )
          }
          for (const [repository, override] of Object.entries(
            patch.repositories ?? {},
          )) {
            const value = override.resumeCutTurn
            if (value === undefined) continue
            run(() =>
              value === null
                ? tx
                    .delete(repositorySettings)
                    .where(eq(repositorySettings.repository, repository))
                    .run()
                : tx
                    .insert(repositorySettings)
                    .values({ repository, resumeCutTurn: value })
                    .onConflictDoUpdate({
                      target: repositorySettings.repository,
                      set: { resumeCutTurn: value },
                    })
                    .run(),
            )
          }
        },
        { behavior: "immediate" },
      )
      return readSettings()
    },

    setRecoveries(thread, count) {
      const updated = run(() =>
        orm
          .update(threads)
          .set({ recoveries: count })
          .where(eq(threads.id, thread))
          .returning({ id: threads.id })
          .all(),
      )
      if (updated.length !== 1) {
        throw new Error(`The store holds no thread ${thread}.`)
      }
    },

    seenSeq(thread) {
      const row = run(() =>
        orm
          .select({ seenSeq: threads.seenSeq })
          .from(threads)
          .where(eq(threads.id, thread))
          .get(),
      )
      return row?.seenSeq ?? null
    },

    namePlace(thread, repository) {
      orm.transaction(
        (tx) => {
          const row = run(() =>
            tx.select().from(threads).where(eq(threads.id, thread)).get(),
          )
          if (row === undefined) return
          const { place } = storedThread(row)
          if (place.repository) return
          run(() =>
            tx
              .update(threads)
              .set({ place: JSON.stringify({ ...place, repository }) })
              .where(eq(threads.id, thread))
              .run(),
          )
        },
        { behavior: "immediate" },
      )
    },

    raiseSeen(thread, seq) {
      const [row] = run(() =>
        orm
          .update(threads)
          .set({ seenSeq: sql`max(${threads.seenSeq}, ${seq})` })
          .where(eq(threads.id, thread))
          .returning({ seenSeq: threads.seenSeq })
          .all(),
      )
      return row?.seenSeq ?? null
    },

    endSnooze(thread) {
      run(() =>
        orm
          .update(threads)
          .set({ snoozedUntil: null, snoozedAt: null })
          .where(eq(threads.id, thread))
          .run(),
      )
    },

    writtenTitle(thread) {
      const row = run(() =>
        orm
          .select({ writtenTitle: threads.writtenTitle })
          .from(threads)
          .where(eq(threads.id, thread))
          .get(),
      )
      return row?.writtenTitle ?? null
    },

    writeTitle(thread, title) {
      run(() =>
        orm
          .update(threads)
          .set({ writtenTitle: title })
          .where(eq(threads.id, thread))
          .run(),
      )
    },

    sectionMarks(thread) {
      const row = run(() =>
        orm.select().from(threads).where(eq(threads.id, thread)).get(),
      )
      if (row === undefined) return NO_SECTION_MARKS
      const { settledAt, settledSeq, returnedAt, keptSeq } = row
      const { snoozedUntil, snoozedAt } = row
      return {
        settled:
          settledAt === null || settledSeq === null
            ? null
            : { at: settledAt, seq: settledSeq },
        returnedAt,
        keptSeq,
        snooze:
          snoozedUntil === null || snoozedAt === null
            ? null
            : { until: snoozedUntil, at: snoozedAt },
      }
    },

    stateMark(thread) {
      const row = run(() =>
        orm
          .select({ name: threads.stateName, since: threads.stateSince })
          .from(threads)
          .where(eq(threads.id, thread))
          .get(),
      )
      if (row?.name == null || row.since === null) return null
      return { name: row.name, since: row.since }
    },

    setStateMark(thread, mark) {
      const updated = run(() =>
        orm
          .update(threads)
          .set({ stateName: mark.name, stateSince: mark.since })
          .where(eq(threads.id, thread))
          .returning({ id: threads.id })
          .all(),
      )
      return updated.length === 1
    },

    search(query) {
      return searchLog(orm, query)
    },

    branch({ thread, from, create, entries: copy, driver: data, ...more }) {
      const { logId, provider, place, worktree } = create
      const last = copy.at(-1)?.seq ?? 0
      orm.transaction(
        (tx) => {
          run(() =>
            tx
              .insert(threads)
              .values({
                id: thread,
                logId,
                provider,
                place: JSON.stringify(place),
                lastSeq: last,
                // The owner branched from what they saw.
                seenSeq: last,
                writtenTitle: more.title,
              })
              .run(),
          )
          if (worktree !== undefined) {
            run(() =>
              tx
                .insert(worktrees)
                .values({ thread, ...worktree })
                .run(),
            )
          }
          writeEntries(tx, thread, copy)
          const { command, receipt } = more.receipt
          run(() =>
            tx
              .insert(receipts)
              .values({
                thread,
                command: command.id,
                body: JSON.stringify(command),
                receipt: JSON.stringify(receipt),
              })
              .run(),
          )
          run(() =>
            tx
              .insert(driver)
              .values({ thread, data: JSON.stringify(data) })
              .run(),
          )
          const held = run(() =>
            tx
              .select({ hash: attachmentRefs.hash })
              .from(attachmentRefs)
              .where(eq(attachmentRefs.owner, from))
              .all(),
          )
          for (const some of chunksOf(held)) {
            const rows = some.map(({ hash }) => ({ owner: thread, hash }))
            run(() => tx.insert(attachmentRefs).values(rows).run())
          }
        },
        { behavior: "immediate" },
      )
    },

    deleteThread(thread, receipt) {
      let trashed = false
      orm.transaction(
        (tx) => {
          run(() => tx.delete(entries).where(eq(entries.thread, thread)).run())
          trashed = trashSearchRows(tx, thread)
          run(() =>
            tx.delete(receipts).where(eq(receipts.thread, thread)).run(),
          )
          if (receipt) {
            run(() =>
              tx
                .insert(receipts)
                .values({
                  thread,
                  command: receipt.command.id,
                  body: JSON.stringify(receipt.command),
                  receipt: JSON.stringify(receipt.receipt),
                })
                .run(),
            )
          }
          run(() => tx.delete(queued).where(eq(queued.thread, thread)).run())
          run(() => tx.delete(driver).where(eq(driver.thread, thread)).run())
          run(() =>
            tx.delete(threadWork).where(eq(threadWork.thread, thread)).run(),
          )
          run(() =>
            tx
              .delete(pullRequests)
              .where(eq(pullRequests.thread, thread))
              .run(),
          )
          // The next sweep removes each file that no other owner holds.
          run(() =>
            tx
              .delete(attachmentRefs)
              .where(eq(attachmentRefs.owner, thread))
              .run(),
          )
          // Runner spec 5.16. The thread host removed the folder and the ref
          // before (issue 14).
          run(() =>
            tx.delete(worktrees).where(eq(worktrees.thread, thread)).run(),
          )
          run(() => tx.delete(threads).where(eq(threads.id, thread)).run())
        },
        { behavior: "immediate" },
      )
      lanes.get(thread)?.stop()
      if (trashed) prune()
    },

    repositories() {
      return run(() =>
        orm.select().from(repositories).orderBy(asc(repositories.folder)).all(),
      )
    },

    worktrees() {
      return run(() => orm.select().from(worktrees).all())
    },

    worktree(thread) {
      const row = run(() =>
        orm.select().from(worktrees).where(eq(worktrees.thread, thread)).get(),
      )
      return row ?? null
    },

    worktreeSharers(thread) {
      return holdersOf(orm, thread).filter((one) => one !== thread)
    },

    changeWorktree(thread, change) {
      orm.transaction((tx) => writeWorktree(tx, thread, change), {
        behavior: "immediate",
      })
    },

    putRepository({ folder, repository, trust }) {
      const at = now()
      return orm.transaction(
        (tx) => {
          const found = run(() =>
            tx
              .select()
              .from(repositories)
              .where(eq(repositories.folder, folder))
              .get(),
          )
          if (found === undefined) {
            const row = {
              id: crypto.randomUUID(),
              folder,
              repository,
              addedAt: at,
              trustedAt: trust ? at : null,
              readAt: at,
              setupHash: null,
            }
            run(() => tx.insert(repositories).values(row).run())
            return row
          }
          // A second mark keeps the time of the first one.
          const trustedAt = trust ? (found.trustedAt ?? at) : null
          const row = {
            ...found,
            repository: repository ?? found.repository,
            trustedAt,
            readAt: at,
          }
          run(() =>
            tx
              .update(repositories)
              .set({ repository: row.repository, trustedAt, readAt: at })
              .where(eq(repositories.id, found.id))
              .run(),
          )
          return row
        },
        { behavior: "immediate" },
      )
    },

    noteRepository(folder) {
      const [row] = run(() =>
        orm
          .insert(repositories)
          .values({
            id: crypto.randomUUID(),
            folder,
            repository: null,
            addedAt: now(),
            trustedAt: null,
            readAt: null,
            setupHash: null,
          })
          .onConflictDoNothing()
          .returning()
          .all(),
      )
      return row ?? null
    },

    nameRepository(id, repository) {
      const at = now()
      run(() =>
        orm
          .update(repositories)
          .set({
            repository: sql`coalesce(${repository}, ${repositories.repository})`,
            readAt: at,
          })
          .where(eq(repositories.id, id))
          .run(),
      )
    },

    trustRepository(id, trust) {
      const at = now()
      const [row] = run(() =>
        orm
          .update(repositories)
          .set({
            trustedAt: trust
              ? sql`coalesce(${repositories.trustedAt}, ${at})`
              : null,
          })
          .where(eq(repositories.id, id))
          .returning()
          .all(),
      )
      return row ?? null
    },

    approveSetup(id, hash) {
      const [row] = run(() =>
        orm
          .update(repositories)
          .set({ setupHash: hash })
          .where(eq(repositories.id, id))
          .returning()
          .all(),
      )
      return row ?? null
    },

    deleteRepository(id) {
      const gone = run(() =>
        orm
          .delete(repositories)
          .where(eq(repositories.id, id))
          .returning({ id: repositories.id })
          .all(),
      )
      return gone.length === 1
    },

    close() {
      closed = true
      if (pruneTimer !== null) clearTimeout(pruneTimer)
      for (const lane of lanes.values()) lane.stop()
      // `true` finalizes the statements that Drizzle prepared. With `false`,
      // the connection and its lock stay until the GC collects them, so a
      // runner that starts again in the same process finds the store locked.
      client.close(true)
    },
  }
}
