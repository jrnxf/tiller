// The queries of the ticket loop (ticket loop spec 5.1, 5.3): the lists with
// their pinned tickets, the lock of the loop, and the claim of a ticket with
// its run. The dispatcher, the GitHub reads and the routes live in
// platform/tickets/ and call these.

import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm"

import { claimMoveOnRunEnd, type ClaimMove } from "../tickets/claim-moves"
import { isPullChecks, type PullChecks } from "../tickets/pull-checks"
import { ticketRevision } from "../tickets/revision"
import { holdWorkspaceIn, lockWorkspaceIn } from "./chains"
import { run, type Db, type Orm } from "./pool"
import { createRunIn, type NewRun, type RunFork, type RunRecord } from "./runs"
import {
  modelPicks,
  runs,
  ticketCards,
  ticketClaims,
  ticketListItems,
  ticketLists,
} from "./schema"
import { notifyTicketChangeIn } from "./ticket-changes"
import { inSnapshot, inTransaction, ormOf } from "./transaction"

import type { Json } from "@jrnxf/tiller/chat/protocol"
import type { PoolClient } from "pg"

import type { Effort } from "../define"
import type { ContinueDetail } from "../runs/continue"

// The advisory lock of the loop. A claim and a retry take it for their
// transaction, so two ticks cannot each claim a ticket (spec 5.2). The number
// differs from the lock of the service in ./triggers.ts.
const LOOP_LOCK_KEY = 7_204_190_114

/** See migration 0057. `kept` and `closed` end the work. */
export type SpecCloseState = "commented" | "closed" | "kept" | "blocked"

/**
 * Why the last write on the spec failed: `denied` (a 403, the App lacks the
 * permission) or `failed` (any other failure, tried again at the next tick).
 */
export type SpecCloseFailure = "denied" | "failed"

export type TicketListState = "pending" | "approved" | "denied" | "closed"

/**
 * `released`: the owner let go of a ticket at `needs_human`. It never runs
 * again from the loop, and its list counts it as ended.
 */
export type TicketClaimState =
  | "running"
  | "pr_open"
  | "needs_human"
  | "done"
  | "released"

/** A blocker of a ticket. It can be in another repository. */
export type PinnedBlocker = {
  nodeId: string
  /** `owner/repo`. */
  repository: string
  number: number
}

export type NewTicketItem = {
  issueNumber: number
  nodeId: string
  title: string
  body: string
  blockedBy: PinnedBlocker[]
  /** The pick of the router at propose (model pick spec 6). */
  pick?: TicketPick
}

/** The model and the effort of a ticket run, and the pick they came from. */
export type TicketPick = {
  model: string
  effort: Effort
  modelPickId: string
}

export type NewTicketList = {
  /** `owner/repo`. */
  repository: string
  specIssue: number
  /** In list order: the dispatcher claims the first ready ticket. */
  items: NewTicketItem[]
  /** `service` for a list of the dispatcher (spec 5.1.1). The default is `owner`. */
  proposedBy?: TicketListProposer
}

/** Who proposed a list: the owner (CLI or API), or the dispatcher. */
export type TicketListProposer = "owner" | "service"

export type TicketItem = NewTicketItem & {
  /** The order of the list, from 1. */
  position: number
  /** The SHA-256 of the title and the body (`ticketRevision`). */
  revision: string
  cancelledAt: Date | null
  /**
   * Set when the ticket changed since the approval of its list (spec 5.1).
   * The ticket never runs from this list.
   */
  stoppedAt: Date | null
  /** Why the ticket stopped, for the console. Set with `stoppedAt`. */
  stopReason: string | null
  /**
   * The pinned model and effort of the ticket run (model pick spec 6). Null
   * for an item of a list made before the pick: the run takes the
   * first-stream rule.
   */
  model: string | null
  effort: Effort | null
  modelPickId: string | null
  /**
   * When the owner paused the ticket in the console (spec 5.2). The
   * dispatcher does not claim it. Null: not paused.
   */
  pausedAt: Date | null
  /**
   * Why the last tick did not find the ticket ready, for the console. Null
   * when it was ready, or when no tick read it yet (`checkedAt` is null).
   */
  waitReason: string | null
  /** When a tick first read the ticket, or last changed `waitReason`. */
  checkedAt: Date | null
}

export type TicketList = {
  id: string
  repository: string
  specIssue: number
  state: TicketListState
  /** Goes up by 1 with each change. An answer must name it (spec 5.1). */
  version: number
  answerNote: string | null
  answeredAt: Date | null
  createdAt: Date
  closedAt: Date | null
  proposedBy: TicketListProposer
  /** The state of the close of the spec issue. Null: not yet tried. */
  specClose: SpecCloseState | null
  /** Why the spec stays open, or what the owner must change. */
  specCloseNote: string | null
  /** When the comment of the service was on the spec. Null: not yet. */
  specCommentPostedAt: Date | null
  /** When the service last sent the close request, before it went out. */
  specCloseSentAt: Date | null
  /** When the service closed the spec issue. Null when it did not. */
  specClosedAt: Date | null
  /** Why the last write on the spec failed. Null when none failed. */
  specCloseFailure: SpecCloseFailure | null
  /** When a read of the spec started to fail. Null once a read goes through. */
  specReadFailedAt: Date | null
  items: TicketItem[]
}

export type TicketClaim = {
  repository: string
  issueNumber: number
  /** The list that made the claim. */
  listId: string
  state: TicketClaimState
  /** The run of the current attempt. */
  runId: string
  attempt: number
  /** Why the ticket needs a human. Set only at `needs_human`. */
  reason: string | null
  prUrl: string | null
  /** The check state of the pull request at the last tick. Null until read. */
  prChecks: PullChecks | null
  createdAt: Date
  updatedAt: Date
}

/**
 * Why a claim did not happen. `claimed`: the ticket has a claim. `busy`: the
 * loop has a live run (spec 5.5). `not_approved`: the list is not approved.
 * `cancelled`: the owner dropped the ticket from the list. `stopped`: the
 * ticket changed since the approval. `paused`: the owner paused the ticket.
 */
export type ClaimRefusal =
  | "claimed"
  | "busy"
  | "not_approved"
  | "cancelled"
  | "stopped"
  | "paused"

export type NewTicketClaim = {
  listId: string
  issueNumber: number
  /**
   * The run of the ticket. The claim sets its trigger and its ticket, so
   * `pr.open` names the branch of the attempt. The caller builds its
   * input from the pinned title and body, with the attempt (1).
   */
  run: Omit<NewRun, "trigger" | "retryOf" | "fork" | "ticket">
}

export type ClaimResult =
  | { claimed: true; claim: TicketClaim; run: RunRecord }
  | { claimed: false; reason: ClaimRefusal }

type ListRow = typeof ticketLists.$inferSelect
type ClaimRow = typeof ticketClaims.$inferSelect
type CardRow = typeof ticketCards.$inferSelect

// `claimState`: the state of the claim of the ticket in the repository of
// its list, or null. The subquery names the table, so a query must not give
// it an alias. The names are plain text, as Drizzle writes a column in a
// selected field with no table name.
const itemFields = {
  listId: ticketListItems.listId,
  issueNumber: ticketListItems.issueNumber,
  position: ticketListItems.position,
  nodeId: ticketListItems.nodeId,
  revision: ticketListItems.revision,
  title: ticketListItems.title,
  body: ticketListItems.body,
  blockedBy: ticketListItems.blockedBy,
  cancelledAt: ticketListItems.cancelledAt,
  stoppedAt: ticketListItems.stoppedAt,
  stopReason: ticketListItems.stopReason,
  model: ticketListItems.model,
  effort: ticketListItems.effort,
  modelPickId: ticketListItems.modelPickId,
  pausedAt: ticketListItems.pausedAt,
  waitReason: ticketListItems.waitReason,
  checkedAt: ticketListItems.checkedAt,
  claimState: sql<TicketClaimState | null>`(
    SELECT c.state FROM ticket_claims c
    JOIN ticket_lists l ON l.id = ticket_list_items.list_id
    WHERE c.repository = l.repository
      AND c.issue_number = ticket_list_items.issue_number
  )`,
}

type ItemRow = Omit<typeof ticketListItems.$inferSelect, "blockedBy"> & {
  blockedBy: PinnedBlocker[]
  claimState: TicketClaimState | null
}

function toItemRow(
  row: Omit<ItemRow, "blockedBy"> & { blockedBy: unknown },
): ItemRow {
  return { ...row, blockedBy: row.blockedBy as PinnedBlocker[] }
}

function toList(row: ListRow, items: ItemRow[]): TicketList {
  return {
    id: row.id,
    repository: row.repository,
    specIssue: row.specIssue,
    state: row.state as TicketListState,
    version: row.version,
    answerNote: row.answerNote,
    answeredAt: row.answeredAt,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
    proposedBy: row.proposedBy as TicketListProposer,
    specClose: row.specCloseState as SpecCloseState | null,
    specCloseNote: row.specCloseNote,
    specCommentPostedAt: row.specCommentPostedAt,
    specCloseSentAt: row.specCloseSentAt,
    specClosedAt: row.specClosedAt,
    specCloseFailure: row.specCloseFailure as SpecCloseFailure | null,
    specReadFailedAt: row.specReadFailedAt,
    items: items.map((item) => ({
      issueNumber: item.issueNumber,
      position: item.position,
      nodeId: item.nodeId,
      revision: item.revision,
      title: item.title,
      body: item.body,
      blockedBy: item.blockedBy,
      cancelledAt: item.cancelledAt,
      stoppedAt: item.stoppedAt,
      stopReason: item.stopReason,
      model: item.model,
      effort: item.effort as Effort | null,
      modelPickId: item.modelPickId,
      pausedAt: item.pausedAt,
      waitReason: item.waitReason,
      checkedAt: item.checkedAt,
    })),
  }
}

function toClaim(row: ClaimRow): TicketClaim {
  return {
    repository: row.repository,
    issueNumber: row.issueNumber,
    listId: row.listId,
    state: row.state as TicketClaimState,
    runId: row.runId,
    attempt: row.attempt,
    reason: row.reason,
    prUrl: row.prUrl,
    prChecks: isPullChecks(row.prChecks) ? row.prChecks : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

// The tickets of these lists, in list order.
async function readItems(
  orm: Orm,
  listIds: readonly string[],
): Promise<ItemRow[]> {
  const rows = await run(
    orm
      .select(itemFields)
      .from(ticketListItems)
      .where(inArray(ticketListItems.listId, [...listIds]))
      .orderBy(ticketListItems.listId, ticketListItems.position),
  )
  return rows.map(toItemRow)
}

// Closes the lists of one spec in one state, with no answer. The lists of
// the other specs of the repository stay open.
async function closeLists(
  tx: Orm,
  spec: { repository: string; specIssue: number },
  state: "pending" | "approved",
): Promise<void> {
  await run(
    tx
      .update(ticketLists)
      .set({
        state: "closed",
        closedAt: sql`now()`,
        version: sql`${ticketLists.version} + 1`,
      })
      .where(
        and(
          eq(ticketLists.repository, spec.repository),
          eq(ticketLists.specIssue, spec.specIssue),
          eq(ticketLists.state, state),
        ),
      ),
  )
}

// The one claim of a ticket.
function claimIs(repository: string, issueNumber: number): SQL | undefined {
  return and(
    eq(ticketClaims.repository, repository),
    eq(ticketClaims.issueNumber, issueNumber),
  )
}

// True when a claim is at `running`: the loop has a live run (spec 5.5).
async function hasRunningClaim(orm: Orm): Promise<boolean> {
  const { rows } = await run(
    orm.execute<{ busy: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM ${ticketClaims} WHERE state = 'running') AS busy`,
    ),
  )
  return rows[0]?.busy === true
}

/**
 * Stores a `pending` list with its pinned tickets, in one transaction. A
 * pending list of the same spec closes with no answer: the newer list
 * replaces it, so the owner never answers a list that is out of date. A
 * pending list of another spec stays.
 */
export async function insertTicketList(
  db: Db,
  list: NewTicketList,
): Promise<TicketList> {
  if (list.items.length === 0) {
    throw new Error("A ticket list needs at least one ticket.")
  }
  const stored = await inTransaction<TicketList>(db, async (client) => {
    const tx = ormOf(client)
    // The lock keeps the close of the older list and an answer to it apart.
    await takeLoopLock(client)
    await closeLists(tx, list, "pending")
    const [row] = await run(
      tx
        .insert(ticketLists)
        .values({
          repository: list.repository,
          specIssue: list.specIssue,
          proposedBy: list.proposedBy ?? "owner",
        })
        .returning(),
    )
    if (!row) throw new Error("The insert of the ticket list returned no row.")
    const items = await insertItems(tx, row.id, list.items)
    await notifyTicketChangeIn(client, "list")
    return toList(row, items)
  })
  return stored
}

// Stores the tickets of a list in the given order.
async function insertItems(
  tx: Orm,
  listId: string,
  list: readonly NewTicketItem[],
): Promise<ItemRow[]> {
  const items: ItemRow[] = []
  for (const [index, item] of list.entries()) {
    const [inserted] = await run(
      tx
        .insert(ticketListItems)
        .values({
          listId,
          issueNumber: item.issueNumber,
          position: index + 1,
          nodeId: item.nodeId,
          revision: ticketRevision(item.title, item.body),
          title: item.title,
          body: item.body,
          blockedBy: item.blockedBy,
          ...(item.pick === undefined
            ? {}
            : {
                model: item.pick.model,
                effort: item.pick.effort,
                modelPickId: item.pick.modelPickId,
              }),
        })
        .returning(itemFields),
    )
    if (!inserted) throw new Error("The insert of a ticket returned no row.")
    items.push(toItemRow(inserted))
  }
  return items
}

/**
 * Puts new tickets in a `pending` list, in one transaction, and raises its
 * version, so an answer to the old tickets gets "changed" (spec 5.1.1). The
 * list keeps its id. Null when the list is not pending at `version` now: the
 * owner answered it, or another change came first.
 */
export async function replacePendingItems(
  db: Db,
  list: { id: string; version: number },
  items: readonly NewTicketItem[],
): Promise<TicketList | null> {
  if (items.length === 0) {
    throw new Error("A ticket list needs at least one ticket.")
  }
  return inTransaction<TicketList | null>(db, async (client) => {
    const tx = ormOf(client)
    // The same lock as an answer, so the change and an answer never cross.
    await takeLoopLock(client)
    const [row] = await run(
      tx
        .update(ticketLists)
        .set({ version: sql`${ticketLists.version} + 1` })
        .where(
          and(
            eq(ticketLists.id, list.id),
            eq(ticketLists.state, "pending"),
            eq(ticketLists.version, list.version),
          ),
        )
        .returning(),
    )
    if (!row) return null
    await run(
      tx.delete(ticketListItems).where(eq(ticketListItems.listId, list.id)),
    )
    const stored = await insertItems(tx, list.id, items)
    await notifyTicketChangeIn(client, "list")
    return toList(row, stored)
  })
}

/** A list with its tickets in list order, or null. */
export async function getTicketList(
  db: Db,
  listId: string,
): Promise<TicketList | null> {
  // One snapshot: a change between the two reads would give the new tickets
  // with the old version.
  return inSnapshot(db, async (tx) => {
    const [row] = await run(
      tx.select().from(ticketLists).where(eq(ticketLists.id, listId)),
    )
    if (!row) return null
    return toList(row, await readItems(tx, [listId]))
  })
}

/**
 * The pending list that the service proposed for a spec, or null. A spec
 * has one pending list at most.
 */
export async function pendingServiceList(
  db: Db,
  repository: string,
  specIssue: number,
): Promise<TicketList | null> {
  return inSnapshot(db, async (tx) => {
    const [row] = await run(
      tx
        .select()
        .from(ticketLists)
        .where(
          and(
            eq(ticketLists.repository, repository),
            eq(ticketLists.specIssue, specIssue),
            eq(ticketLists.state, "pending"),
            eq(ticketLists.proposedBy, "service"),
          ),
        ),
    )
    if (!row) return null
    return toList(row, await readItems(tx, [row.id]))
  })
}

/** The repository of a ticket list, or null when no list has the id. */
export async function ticketListRepository(
  db: Db,
  listId: string,
): Promise<string | null> {
  const [row] = await run(
    db.orm
      .select({ repository: ticketLists.repository })
      .from(ticketLists)
      .where(eq(ticketLists.id, listId)),
  )
  return row?.repository ?? null
}

/** The repository of the list of a blocker card, or null with no such card. */
export async function ticketCardRepository(
  db: Db,
  cardId: string,
): Promise<string | null> {
  const [row] = await run(
    db.orm
      .select({ repository: ticketLists.repository })
      .from(ticketCards)
      .innerJoin(ticketLists, eq(ticketLists.id, ticketCards.listId))
      .where(eq(ticketCards.id, cardId)),
  )
  return row?.repository ?? null
}

/**
 * True when the issue is a ticket that the loop can still run: it is in a
 * pending or approved list, not left out or stopped, and has no claim that
 * ended (done or released). The issue label trigger leaves such an issue to
 * the loop, so one label never starts two runs (spec 5.2.1).
 */
export async function isOpenTicket(
  db: Db,
  repository: string,
  issueNumber: number,
): Promise<boolean> {
  const key = repository.toLowerCase()
  const [row] = await run(
    db.orm
      .select({ listId: ticketListItems.listId })
      .from(ticketListItems)
      .innerJoin(ticketLists, eq(ticketLists.id, ticketListItems.listId))
      .where(
        and(
          sql`lower(${ticketLists.repository}) = ${key}`,
          inArray(ticketLists.state, ["pending", "approved"]),
          eq(ticketListItems.issueNumber, issueNumber),
          isNull(ticketListItems.cancelledAt),
          isNull(ticketListItems.stoppedAt),
          notExists(
            db.orm
              .select({ one: sql`1` })
              .from(ticketClaims)
              .where(
                and(
                  sql`lower(${ticketClaims.repository}) = ${key}`,
                  eq(ticketClaims.issueNumber, issueNumber),
                  inArray(ticketClaims.state, ["done", "released"]),
                ),
              ),
          ),
        ),
      )
      .limit(1),
  )
  return row !== undefined
}

/**
 * True when an issue label run of the issue is live: queued, running or
 * waiting (M4 6.13). Only the issue label trigger sets the issue of a run.
 * The dispatcher does not claim such a ticket until that run ends, so one
 * label never starts two runs (spec 5.2.1).
 */
export async function hasLiveIssueRun(
  db: Db,
  repository: string,
  issueNumber: number,
): Promise<boolean> {
  const [row] = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          sql`lower(${runs.repository}) = ${repository.toLowerCase()}`,
          eq(runs.issueNumber, issueNumber),
          inArray(runs.state, ["queued", "running", "waiting"]),
        ),
      )
      .limit(1),
  )
  return row !== undefined
}

async function itemsOf(
  orm: Orm,
  listIds: readonly string[],
): Promise<Map<string, ItemRow[]>> {
  const byList = new Map<string, ItemRow[]>()
  if (listIds.length === 0) return byList
  for (const row of await readItems(orm, listIds)) {
    const items = byList.get(row.listId) ?? []
    items.push(row)
    byList.set(row.listId, items)
  }
  return byList
}

/**
 * The newest lists first, with their tickets. The limit leaves out only
 * denied and closed lists: a pending or approved list always shows, and a
 * spec has at most one of each.
 */
export async function listTicketLists(
  db: Db,
  options: { state?: TicketListState; limit?: number } = {},
): Promise<TicketList[]> {
  // One snapshot, as in getTicketList.
  return inSnapshot(db, async (tx) => {
    const ranked = tx
      .select({
        ...getTableColumns(ticketLists),
        rank: sql<number>`row_number() OVER (ORDER BY ${ticketLists.createdAt} DESC, ${ticketLists.id})`
          // row_number() is a bigint, which the driver gives as a string.
          .mapWith(Number)
          .as("rank"),
      })
      .from(ticketLists)
      .where(
        options.state === undefined
          ? undefined
          : eq(ticketLists.state, options.state),
      )
      .as("l")
    const rows = await run(
      tx
        .select()
        .from(ranked)
        .where(
          or(
            lte(ranked.rank, options.limit ?? 50),
            inArray(ranked.state, ["pending", "approved"]),
          ),
        )
        .orderBy(desc(ranked.createdAt), ranked.id),
    )
    const items = await itemsOf(
      tx,
      rows.map((row) => row.id),
    )
    return rows.map((row) => toList(row, items.get(row.id) ?? []))
  })
}

export type TicketListAnswer = {
  listId: string
  answer: "approve" | "deny"
  /** The version of the list that the owner saw. */
  version: number
  note?: string
  /**
   * The tickets that an approval keeps. The others leave the list as
   * cancelled, at the time of the answer. Absent: every ticket.
   */
  issues?: number[]
  /**
   * The model and the effort that the owner picked for a ticket, by issue
   * number (model pick spec 6). The caller checked each model against the
   * agent. An approval pins them, and the pick counts as overridden.
   */
  picks?: Record<number, { model: string; effort: Effort }>
}

/**
 * Why an answer did not apply. `answered`: the list is not pending any more,
 * so it was answered or closed. `changed`: the list has another version.
 */
export type AnswerRefusal = "not_found" | "answered" | "changed"

export type AnswerResult =
  | { answered: true; list: TicketList }
  | {
      answered: false
      /** The kept tickets do not fit the list. `message` says why. */
      reason: "invalid"
      message: string
    }
  | {
      answered: false
      reason: AnswerRefusal
      /** The state and version now, when the list exists. */
      state?: TicketListState
      version?: number
    }

/**
 * Why an approval of only some tickets cannot apply, or null. Each kept
 * ticket must be in the list, at least one must stay, and a kept ticket keeps
 * each of its blockers in the list: a left-out blocker would never get done,
 * so the ticket would wait for good.
 */
function keptProblem(
  repository: string,
  items: ItemRow[],
  kept: number[],
): string | null {
  const numbers = new Set(items.map((item) => item.issueNumber))
  const unknown = kept.filter((n) => !numbers.has(n))
  if (unknown.length > 0) {
    return `The list has no ticket ${unknown.map((n) => `#${n}`).join(", ")}.`
  }
  if (kept.length === 0) return "Keep at least one ticket, or deny the list."
  const keep = new Set(kept)
  for (const item of items) {
    if (!keep.has(item.issueNumber)) continue
    const missing = item.blockedBy.filter(
      (b) =>
        b.repository.toLowerCase() === repository.toLowerCase() &&
        numbers.has(b.number) &&
        !keep.has(b.number),
    )
    if (missing.length > 0) {
      return `#${item.issueNumber} waits on ${missing.map((b) => `#${b.number}`).join(", ")}, so keep ${missing.length === 1 ? "it" : "them"} too or leave #${item.issueNumber} out.`
    }
  }
  return null
}

/**
 * Approves or denies a pending list (spec 5.1). The answer must name the
 * version of the list. An approval closes the approved list of the same
 * spec first: a spec has one open list. The approved lists of the other
 * specs of the repository stay. The claims of the closed list stay, so a
 * ticket it claimed gets no second run. An approval that names its tickets
 * cancels the others in the same transaction.
 */
export async function answerTicketList(
  db: Db,
  answer: TicketListAnswer,
): Promise<AnswerResult> {
  const result = await inTransaction<AnswerResult>(db, async (client) => {
    const tx = ormOf(client)
    // The lock orders the answer after a claim of the list that it closes,
    // and two approvals of one repository one after the other.
    await takeLoopLock(client)
    const [row] = await run(
      tx
        .select()
        .from(ticketLists)
        .where(eq(ticketLists.id, answer.listId))
        .for("update"),
    )
    if (!row) return { answered: false, reason: "not_found" }
    const state = row.state as TicketListState
    if (state !== "pending") {
      return {
        answered: false,
        reason: "answered",
        state,
        version: row.version,
      }
    }
    if (row.version !== answer.version) {
      return {
        answered: false,
        reason: "changed",
        state,
        version: row.version,
      }
    }
    const pinned = await readItems(tx, [row.id])
    const leftOut = answer.issues
      ? pinned
          .map((item) => item.issueNumber)
          .filter((n) => !answer.issues?.includes(n))
      : []
    if (answer.issues) {
      const problem = keptProblem(row.repository, pinned, answer.issues)
      if (problem)
        return { answered: false, reason: "invalid", message: problem }
    }
    const picks = Object.entries(answer.picks ?? {}).map(([issue, pick]) => ({
      issue: Number(issue),
      ...pick,
    }))
    const listed = new Set(pinned.map((item) => item.issueNumber))
    const unknownPick = picks.find((pick) => !listed.has(pick.issue))
    if (unknownPick !== undefined) {
      return {
        answered: false,
        reason: "invalid",
        message: `The list has no ticket #${unknownPick.issue}.`,
      }
    }
    if (answer.answer === "approve") {
      for (const pick of picks) {
        const item = pinned.find((each) => each.issueNumber === pick.issue)
        if (item?.model === pick.model && item.effort === pick.effort) continue
        await run(
          tx
            .update(ticketListItems)
            .set({ model: pick.model, effort: pick.effort })
            .where(
              and(
                eq(ticketListItems.listId, row.id),
                eq(ticketListItems.issueNumber, pick.issue),
              ),
            ),
        )
        if (item?.modelPickId != null) {
          await run(
            tx
              .update(modelPicks)
              .set({ overridden: true })
              .where(eq(modelPicks.id, item.modelPickId)),
          )
        }
      }
      await closeLists(tx, row, "approved")
      // now() is the start time of the transaction, so a left-out ticket has
      // its cancel time equal to the answer time of the list.
      if (leftOut.length > 0) {
        await run(
          tx
            .update(ticketListItems)
            .set({ cancelledAt: sql`now()` })
            .where(
              and(
                eq(ticketListItems.listId, row.id),
                inArray(ticketListItems.issueNumber, leftOut),
              ),
            ),
        )
      }
    }
    const [answered] = await run(
      tx
        .update(ticketLists)
        .set({
          state: answer.answer === "approve" ? "approved" : "denied",
          answerNote: answer.note ?? null,
          answeredAt: sql`now()`,
          version: sql`${ticketLists.version} + 1`,
        })
        .where(eq(ticketLists.id, row.id))
        .returning(),
    )
    if (!answered) throw new Error("The answer of the list returned no row.")
    const items = await readItems(tx, [row.id])
    await notifyTicketChangeIn(client, "list")
    return { answered: true, list: toList(answered, items) }
  })
  return result
}

/**
 * Takes the lock of the loop until the end of the open transaction of
 * `client`. A second caller waits for the commit or the rollback.
 */
export async function takeLoopLock(client: PoolClient): Promise<void> {
  await run(
    ormOf(client).execute(sql`SELECT pg_advisory_xact_lock(${LOOP_LOCK_KEY})`),
  )
}

/** The claim of a ticket, or null. */
export async function getTicketClaim(
  db: Db,
  repository: string,
  issueNumber: number,
): Promise<TicketClaim | null> {
  const [row] = await run(
    db.orm.select().from(ticketClaims).where(claimIs(repository, issueNumber)),
  )
  return row ? toClaim(row) : null
}

// A ticket of a list with the state of the list. FOR SHARE holds off a
// change of the list or the ticket, such as a close or a cancel, until the
// transaction ends.
async function lockListedTicket(tx: Orm, listId: string, issueNumber: number) {
  const [row] = await run(
    tx
      .select({
        repository: ticketLists.repository,
        state: ticketLists.state,
        cancelledAt: ticketListItems.cancelledAt,
        stoppedAt: ticketListItems.stoppedAt,
        pausedAt: ticketListItems.pausedAt,
      })
      .from(ticketLists)
      .innerJoin(ticketListItems, eq(ticketListItems.listId, ticketLists.id))
      .where(
        and(
          eq(ticketLists.id, listId),
          eq(ticketListItems.issueNumber, issueNumber),
        ),
      )
      .for("share", { of: [ticketLists, ticketListItems] }),
  )
  return row
}

/**
 * Claims a ticket of a list and makes its `queued` run (spec 5.3). The claim,
 * the run counter and the run commit together or not at all. Under the lock
 * of the loop it checks again what a tick read before: the list is approved,
 * the ticket is not cancelled, the ticket has no claim, and the loop has no
 * live run. After the commit, the caller hands the run to the executor. If
 * the service stops first, `recover` starts the queued run.
 */
export async function claimTicket(
  db: Db,
  claim: NewTicketClaim,
): Promise<ClaimResult> {
  const result = await inTransaction<ClaimResult>(db, async (client) => {
    const tx = ormOf(client)
    await takeLoopLock(client)
    const ticket = await lockListedTicket(tx, claim.listId, claim.issueNumber)
    if (!ticket) {
      throw new Error(
        `The issue ${claim.issueNumber} is not on the ticket list ${claim.listId}.`,
      )
    }
    if (ticket.state !== "approved") {
      return { claimed: false, reason: "not_approved" }
    }
    if (ticket.cancelledAt !== null) {
      return { claimed: false, reason: "cancelled" }
    }
    if (ticket.stoppedAt !== null) {
      return { claimed: false, reason: "stopped" }
    }
    // Under the lock, a pause either committed before this check or sees
    // the claim and is refused (`pauseTicket`).
    if (ticket.pausedAt !== null) {
      return { claimed: false, reason: "paused" }
    }
    const { rows: held } = await run(
      tx.execute<{ claimed: boolean; busy: boolean }>(
        sql`SELECT
          EXISTS (SELECT 1 FROM ${ticketClaims}
                  WHERE repository = ${ticket.repository}
                    AND issue_number = ${claim.issueNumber}) AS claimed,
          EXISTS (SELECT 1 FROM ${ticketClaims} WHERE state = 'running') AS busy`,
      ),
    )
    if (held[0]?.claimed) return { claimed: false, reason: "claimed" }
    if (held[0]?.busy) return { claimed: false, reason: "busy" }
    // A new claim is attempt 1, the default of ticket_claims.attempt. The
    // ticket on the run gives `pr.open` the branch of this attempt.
    const created = await createRunIn(client, {
      ...claim.run,
      trigger: {
        kind: "ticket",
        detail: { repository: ticket.repository, issue: claim.issueNumber },
      },
      ticket: { issue: claim.issueNumber, attempt: 1 },
    })
    const [row] = await run(
      tx
        .insert(ticketClaims)
        .values({
          repository: ticket.repository,
          issueNumber: claim.issueNumber,
          listId: claim.listId,
          runId: created.id,
        })
        .returning(),
    )
    if (!row) throw new Error("The insert of the claim returned no row.")
    await notifyTicketChangeIn(client, "claim")
    return { claimed: true, claim: toClaim(row), run: created }
  })
  return result
}

/** The claims of the tickets of these repositories. */
export async function listTicketClaims(
  db: Db,
  repositories: readonly string[],
): Promise<TicketClaim[]> {
  if (repositories.length === 0) return []
  const rows = await run(
    db.orm
      .select()
      .from(ticketClaims)
      .where(inArray(ticketClaims.repository, [...repositories])),
  )
  return rows.map(toClaim)
}

/**
 * True when the loop has a live run: a claim in `running`, in any repository
 * (spec 5.5). A run that waits in the queue for budget, or for an approval,
 * counts too.
 */
export async function loopHasLiveRun(db: Db): Promise<boolean> {
  return hasRunningClaim(db.orm)
}

/**
 * The blockers that the owner released on a blocker card, for each list
 * (spec 5.4). A release marks the blocker done for its list only. A card
 * that asks again, after the blocker opened and closed again, holds no
 * release.
 */
export async function releasedBlockers(
  db: Db,
  listIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const released = new Map<string, Set<string>>()
  if (listIds.length === 0) return released
  const rows = await run(
    db.orm
      .select({
        listId: ticketCards.listId,
        blockerNodeId: ticketCards.blockerNodeId,
      })
      .from(ticketCards)
      .where(
        and(
          inArray(ticketCards.listId, [...listIds]),
          eq(ticketCards.state, "answered"),
          eq(ticketCards.answer, "release"),
        ),
      ),
  )
  for (const row of rows) {
    const set = released.get(row.listId) ?? new Set<string>()
    set.add(row.blockerNodeId)
    released.set(row.listId, set)
  }
  return released
}

/**
 * Stores what a tick found for each ticket that it read (spec 5.2): the
 * waiting reason, or null for a ready ticket. It writes only a ticket whose
 * reason changed, or that no tick read before, and then tells the console.
 */
export async function recordTicketWaits(
  db: Db,
  listId: string,
  waits: readonly {
    item: Pick<TicketItem, "issueNumber" | "waitReason" | "checkedAt">
    reason: string | null
  }[],
): Promise<void> {
  const changed = waits.filter(
    ({ item, reason }) => item.checkedAt === null || item.waitReason !== reason,
  )
  if (changed.length === 0) return
  await inTransaction<void>(db, async (client) => {
    const tx = ormOf(client)
    for (const { item, reason } of changed) {
      await run(
        tx
          .update(ticketListItems)
          .set({ waitReason: reason, checkedAt: sql`now()` })
          .where(
            and(
              eq(ticketListItems.listId, listId),
              eq(ticketListItems.issueNumber, item.issueNumber),
            ),
          ),
      )
    }
    await notifyTicketChangeIn(client, "list")
  })
}

/** Why the owner cannot pause or resume a ticket now. */
export type PauseRefusal =
  | "not_found"
  | "not_approved"
  | "cancelled"
  | "stopped"
  | "claimed"

export type PauseResult =
  | { applied: true; list: TicketList }
  | { applied: false; reason: PauseRefusal }

/**
 * Pauses or resumes one ticket of an approved list (spec 5.2). The pause
 * holds only before the claim: under the lock of the loop, a ticket with a
 * claim is refused, so a pause and a claim never cross. A pause of a paused
 * ticket, or a resume of one that is not paused, changes nothing.
 */
export async function pauseTicket(
  db: Db,
  key: { listId: string; issueNumber: number; paused: boolean },
): Promise<PauseResult> {
  return inTransaction<PauseResult>(db, async (client) => {
    const tx = ormOf(client)
    await takeLoopLock(client)
    const ticket = await lockListedTicket(tx, key.listId, key.issueNumber)
    if (!ticket) return { applied: false, reason: "not_found" }
    if (ticket.state !== "approved") {
      return { applied: false, reason: "not_approved" }
    }
    if (ticket.cancelledAt !== null) {
      return { applied: false, reason: "cancelled" }
    }
    if (ticket.stoppedAt !== null) {
      return { applied: false, reason: "stopped" }
    }
    const [claim] = await run(
      tx
        .select({ state: ticketClaims.state })
        .from(ticketClaims)
        .where(claimIs(ticket.repository, key.issueNumber)),
    )
    if (claim) return { applied: false, reason: "claimed" }
    if ((ticket.pausedAt !== null) !== key.paused) {
      await run(
        tx
          .update(ticketListItems)
          // The reason of the last tick is stale now, so the card says
          // "Checking" until the next tick reads the ticket again.
          .set({
            pausedAt: key.paused ? sql`now()` : null,
            waitReason: null,
            checkedAt: null,
          })
          .where(
            and(
              eq(ticketListItems.listId, key.listId),
              eq(ticketListItems.issueNumber, key.issueNumber),
            ),
          ),
      )
      await notifyTicketChangeIn(client, "list")
    }
    const [row] = await run(
      tx.select().from(ticketLists).where(eq(ticketLists.id, key.listId)),
    )
    if (!row) throw new Error("The list is gone.")
    return {
      applied: true,
      list: toList(row, await readItems(tx, [key.listId])),
    }
  })
}

/**
 * Stops a ticket that changed since the approval of its list (spec 5.1). A
 * ticket with a claim, or one that stopped already, keeps its state. True
 * when this call stopped it.
 */
export async function stopTicket(
  db: Db,
  stop: { listId: string; issueNumber: number; reason: string },
): Promise<boolean> {
  const stopped = await inTransaction<boolean>(db, async (client) => {
    const tx = ormOf(client)
    // Under the lock, a claim of the ticket either committed before this
    // check or sees the stop.
    await takeLoopLock(client)
    const rows = await run(
      tx
        .update(ticketListItems)
        .set({ stoppedAt: sql`now()`, stopReason: stop.reason })
        .from(ticketLists)
        .where(
          and(
            eq(ticketListItems.listId, stop.listId),
            eq(ticketListItems.issueNumber, stop.issueNumber),
            eq(ticketLists.id, ticketListItems.listId),
            isNull(ticketListItems.stoppedAt),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(ticketClaims)
                .where(
                  and(
                    eq(ticketClaims.repository, ticketLists.repository),
                    eq(ticketClaims.issueNumber, ticketListItems.issueNumber),
                  ),
                ),
            ),
          ),
        )
        .returning({ issueNumber: ticketListItems.issueNumber }),
    )
    if (rows.length === 0) return false
    await notifyTicketChangeIn(client, "list")
    return true
  })
  return stopped
}

/**
 * Closes an approved list whose tickets have all ended: each one is `done`,
 * released or cancelled (spec 5.1). True when this call closed it. The
 * claims stay.
 */
export async function closeEndedTicketList(
  db: Db,
  listId: string,
): Promise<boolean> {
  const closed = await inTransaction<boolean>(db, async (client) => {
    const tx = ormOf(client)
    await takeLoopLock(client)
    const open = tx
      .select({ one: sql`1` })
      .from(ticketListItems)
      .leftJoin(
        ticketClaims,
        and(
          eq(ticketClaims.repository, ticketLists.repository),
          eq(ticketClaims.issueNumber, ticketListItems.issueNumber),
        ),
      )
      .where(
        and(
          eq(ticketListItems.listId, ticketLists.id),
          isNull(ticketListItems.cancelledAt),
          sql`COALESCE(${ticketClaims.state}, '') NOT IN ('done', 'released')`,
        ),
      )
    const rows = await run(
      tx
        .update(ticketLists)
        .set({
          state: "closed",
          closedAt: sql`now()`,
          version: sql`${ticketLists.version} + 1`,
        })
        .where(
          and(
            eq(ticketLists.id, listId),
            eq(ticketLists.state, "approved"),
            notExists(open),
          ),
        )
        .returning({ id: ticketLists.id }),
    )
    if (rows.length === 0) return false
    await notifyTicketChangeIn(client, "list")
    return true
  })
  return closed
}

/**
 * How long a `kept` list is read again after it closed. GitHub closes a
 * sub-issue a moment after its pull request merges, and the owner may close
 * one by hand soon after, so the first read can see an open sub-issue.
 */
export const specKeptRetryMs = 60 * 60 * 1000

/**
 * The closed lists whose spec issue is not settled: not yet tried, half done
 * (`commented`), refused (`blocked`), or kept open within the last hour. The
 * fresh lists come first: no failed write, no failed read, and not kept.
 * So lists that fail at each tick, or wait out their hour as kept, never take
 * the whole limit from a list that just closed. The oldest first in each
 * group.
 */
export async function listUnsettledSpecs(
  db: Db,
  limit = 20,
): Promise<TicketList[]> {
  const rows = await run(
    db.orm
      .select()
      .from(ticketLists)
      .where(
        and(
          eq(ticketLists.state, "closed"),
          or(
            isNull(ticketLists.specCloseState),
            inArray(ticketLists.specCloseState, ["commented", "blocked"]),
            and(
              eq(ticketLists.specCloseState, "kept"),
              gt(ticketLists.closedAt, new Date(Date.now() - specKeptRetryMs)),
            ),
          ),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${ticketLists.specCloseFailure} IS NULL AND ${ticketLists.specReadFailedAt} IS NULL AND ${ticketLists.specCloseState} IS DISTINCT FROM 'kept' THEN 0 ELSE 1 END`,
        ticketLists.closedAt,
        ticketLists.id,
      )
      .limit(limit),
  )
  const items = await itemsOf(
    db.orm,
    rows.map((row) => row.id),
  )
  return rows.map((row) => toList(row, items.get(row.id) ?? []))
}

/**
 * Stores the state of the spec close of a closed list, and tells the console.
 * `closedByService` stamps the time of the close. No other store touches
 * that time, so a later note never erases it. A null state is a list whose
 * close the next tick tries again.
 */
export async function setSpecClose(
  db: Db,
  listId: string,
  change: {
    state: SpecCloseState | null
    note: string | null
    failure?: SpecCloseFailure | null
    /** The facts of the GitHub writes. A fact is set, never cleared. */
    commentPostedAt?: Date
    closeSentAt?: Date
    closedAt?: Date
    /** A read that failed (a time), or one that went through (null). */
    readFailedAt?: Date | null
  },
): Promise<void> {
  await inTransaction(db, async (client) => {
    await run(
      ormOf(client)
        .update(ticketLists)
        .set({
          specCloseState: change.state,
          specCloseNote: change.note,
          specCloseFailure: change.failure ?? null,
          ...(change.commentPostedAt !== undefined && {
            specCommentPostedAt: change.commentPostedAt,
          }),
          ...(change.closeSentAt !== undefined && {
            specCloseSentAt: change.closeSentAt,
          }),
          ...(change.closedAt !== undefined && {
            specClosedAt: change.closedAt,
          }),
          ...(change.readFailedAt !== undefined && {
            specReadFailedAt: change.readFailedAt,
          }),
        })
        .where(
          and(eq(ticketLists.id, listId), eq(ticketLists.state, "closed")),
        ),
    )
    await notifyTicketChangeIn(client, "list")
  })
}

/**
 * True when the service closed the spec issue through some list of it after
 * \`after\` (the close of the asking list). An older close was undone by a
 * reopen, so it says nothing about the close now.
 */
export async function serviceClosedSpec(
  db: Db,
  repository: string,
  specIssue: number,
  after: Date | null,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ id: ticketLists.id })
      .from(ticketLists)
      .where(
        and(
          sql`lower(${ticketLists.repository}) = ${repository.toLowerCase()}`,
          eq(ticketLists.specIssue, specIssue),
          after === null
            ? isNotNull(ticketLists.specClosedAt)
            : gt(ticketLists.specClosedAt, after),
        ),
      )
      .limit(1),
  )
  return rows.length > 0
}

/** How long the Tickets card shows a closed list whose spec settled. */
export const closedListShownMs = 24 * 60 * 60 * 1000

/**
 * The closed lists that the Tickets card shows: the ones whose spec close is
 * not settled (not tried, half done or failed), and the ones that closed
 * within the last day. The unsettled ones come first, so the limit never
 * drops one for a newer settled list. The newest first in each group.
 * `unsettled: false` leaves the unsettled ones out: with no spec client,
 * nothing settles them, and the card must not say the spec closes next.
 */
export async function listRecentClosedLists(
  db: Db,
  { unsettled: withUnsettled = true, limit = 20 } = {},
): Promise<TicketList[]> {
  const unsettled = or(
    isNull(ticketLists.specCloseState),
    inArray(ticketLists.specCloseState, ["commented", "blocked"]),
  )
  const rows = await run(
    db.orm
      .select()
      .from(ticketLists)
      .where(
        and(
          eq(ticketLists.state, "closed"),
          withUnsettled
            ? or(
                unsettled,
                gt(
                  ticketLists.closedAt,
                  new Date(Date.now() - closedListShownMs),
                ),
              )
            : and(
                not(unsettled ?? sql`false`),
                gt(
                  ticketLists.closedAt,
                  new Date(Date.now() - closedListShownMs),
                ),
              ),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${unsettled} THEN 0 ELSE 1 END`,
        desc(ticketLists.closedAt),
        ticketLists.id,
      )
      .limit(limit),
  )
  const items = await itemsOf(
    db.orm,
    rows.map((row) => row.id),
  )
  return rows.map((row) => toList(row, items.get(row.id) ?? []))
}

/**
 * Moves the `running` claim of a ticket run that ends (spec 5.3), in the
 * transaction of the run's end write, so a run never ends with its claim
 * left at `running`. Null when the run is not the current run of a running
 * claim, as a manual run of the same agent.
 */
export async function settleTicketClaimIn(
  client: PoolClient,
  ended: RunRecord,
  resultUrl: string | null,
): Promise<TicketClaim | null> {
  if (ended.trigger.kind !== "ticket") return null
  if (
    ended.state !== "succeeded" &&
    ended.state !== "failed" &&
    ended.state !== "cancelled"
  ) {
    return null
  }
  const [claim] = await run(
    ormOf(client)
      .select()
      .from(ticketClaims)
      .where(
        and(
          eq(ticketClaims.runId, ended.id),
          eq(ticketClaims.state, "running"),
        ),
      )
      .for("update"),
  )
  if (!claim) return null
  const move = claimMoveOnRunEnd(
    { state: ended.state, number: ended.number },
    claim.repository,
    resultUrl,
  )
  return writeMove(client, claim, move)
}

async function writeMove(
  client: PoolClient,
  claim: ClaimRow,
  move: ClaimMove,
): Promise<TicketClaim> {
  const prUrl = move.state === "pr_open" ? move.prUrl : null
  const [row] = await run(
    ormOf(client)
      .update(ticketClaims)
      .set({
        state: move.state,
        reason: move.state === "needs_human" ? move.reason : null,
        prUrl: sql`COALESCE(${prUrl}, ${ticketClaims.prUrl})`,
        // A claim that leaves or enters `pr_open` has no check state yet.
        prChecks: null,
        updatedAt: sql`now()`,
      })
      .where(claimIs(claim.repository, claim.issueNumber))
      .returning(),
  )
  if (!row) throw new Error("The move of the claim returned no row.")
  await notifyTicketChangeIn(client, "claim")
  return toClaim(row)
}

/** A claim at `pr_open`, with the agent of its run for the branch name. */
export type OpenPullRequestClaim = TicketClaim & {
  prUrl: string
  agentId: string
}

/** The claims at `pr_open`, of every repository (spec 5.2 step 1). */
export async function listOpenPullRequestClaims(
  db: Db,
): Promise<OpenPullRequestClaim[]> {
  const rows = await run(
    db.orm
      .select({ ...getTableColumns(ticketClaims), agentId: runs.agentId })
      .from(ticketClaims)
      .innerJoin(runs, eq(runs.id, ticketClaims.runId))
      .where(eq(ticketClaims.state, "pr_open"))
      .orderBy(ticketClaims.repository, ticketClaims.issueNumber),
  )
  return rows.map((row) => ({
    ...toClaim(row),
    prUrl: row.prUrl ?? "",
    agentId: row.agentId,
  }))
}

/**
 * Moves a `pr_open` claim on what a tick read of its pull request (spec
 * 5.3). Null when the claim moved or got a new run since the read.
 */
export async function movePullRequestClaim(
  db: Db,
  claim: Pick<TicketClaim, "repository" | "issueNumber" | "runId">,
  move: Exclude<ClaimMove, { state: "pr_open" }>,
): Promise<TicketClaim | null> {
  const moved = await inTransaction<TicketClaim | null>(db, async (client) => {
    const [row] = await run(
      ormOf(client)
        .select()
        .from(ticketClaims)
        .where(
          and(
            claimIs(claim.repository, claim.issueNumber),
            eq(ticketClaims.runId, claim.runId),
            eq(ticketClaims.state, "pr_open"),
          ),
        )
        .for("update"),
    )
    if (!row) return null
    return writeMove(client, row, move)
  })
  return moved
}

/**
 * Stores the check state that a tick read for the pull request of a claim at
 * `pr_open`. It writes, and tells the console, only when the state changed.
 * It keeps `updated_at`, as that is when the pull request opened. False when
 * nothing changed, or the claim moved or got a new run since the read.
 */
export async function recordPullRequestChecks(
  db: Db,
  claim: Pick<TicketClaim, "repository" | "issueNumber" | "runId">,
  checks: PullChecks,
): Promise<boolean> {
  return inTransaction(db, async (client) => {
    const rows = await run(
      ormOf(client)
        .update(ticketClaims)
        .set({ prChecks: checks })
        .where(
          and(
            claimIs(claim.repository, claim.issueNumber),
            eq(ticketClaims.runId, claim.runId),
            eq(ticketClaims.state, "pr_open"),
            sql`${ticketClaims.prChecks} IS DISTINCT FROM ${checks}`,
          ),
        )
        .returning({ issueNumber: ticketClaims.issueNumber }),
    )
    if (rows.length === 0) return false
    await notifyTicketChangeIn(client, "claim")
    return true
  })
}

/**
 * Why the owner's retry or release of a claim did not apply. `moved`: the
 * claim is not at `needs_human` with the attempt that the owner saw.
 * `not_listed`: no approved list holds the ticket, or it is cancelled or
 * stopped there. `busy`: the loop has a live run (spec 5.5).
 */
export type ClaimAnswerRefusal =
  | "not_found"
  | "moved"
  | "not_listed"
  | "busy"
  // A continue whose source workspace went before the transaction.
  | "workspace_gone"

/**
 * A continue of the failed attempt (retry from a workspace spec 4.2): the new
 * run forks the failed session on a copy of its workspace, and holds that
 * workspace until its copy is done.
 */
export type ClaimContinue = {
  /** The failed run of the claim. */
  retryOf: string
  chain: string
  fork: RunFork
  detail: ContinueDetail
}

export type RetryClaimResult =
  | { retried: true; claim: TicketClaim; run: RunRecord }
  | { retried: false; reason: ClaimAnswerRefusal; claim?: TicketClaim }

// Locks a claim at `needs_human` with the attempt that the owner saw.
async function lockAnswerableClaim(
  tx: Orm,
  key: { repository: string; issueNumber: number; attempt: number },
): Promise<
  | { ok: true; row: ClaimRow }
  | { ok: false; reason: "not_found" | "moved"; claim?: TicketClaim }
> {
  const [row] = await run(
    tx
      .select()
      .from(ticketClaims)
      .where(claimIs(key.repository, key.issueNumber))
      .for("update"),
  )
  if (!row) return { ok: false, reason: "not_found" }
  if (row.state !== "needs_human" || row.attempt !== key.attempt) {
    return { ok: false, reason: "moved", claim: toClaim(row) }
  }
  return { ok: true, row }
}

/**
 * The owner's retry of a claim at `needs_human` (spec 5.3 step 3): under
 * the lock of the loop, the attempt goes up by 1, the claim goes back to
 * `running`, and its new run is made, in one transaction. The claim moves to
 * `listId`, the approved list that holds the ticket now, whose pinned text
 * the run reads. The caller ran the checks of steps 1 and 2 first.
 */
export async function retryTicketClaim(
  db: Db,
  retry: {
    repository: string
    issueNumber: number
    /** The attempt that the owner saw. The new run is attempt + 1. */
    attempt: number
    listId: string
    run: Omit<NewRun, "trigger" | "retryOf" | "fork" | "ticket">
    continued?: ClaimContinue
  },
): Promise<RetryClaimResult> {
  const result = await inTransaction<RetryClaimResult>(db, async (client) => {
    const tx = ormOf(client)
    await takeLoopLock(client)
    const locked = await lockAnswerableClaim(tx, retry)
    if (!locked.ok) {
      return { retried: false, reason: locked.reason, claim: locked.claim }
    }
    const listed = await lockListedTicket(tx, retry.listId, retry.issueNumber)
    if (
      listed?.state !== "approved" ||
      listed.cancelledAt !== null ||
      listed.stoppedAt !== null ||
      listed.repository !== retry.repository
    ) {
      return {
        retried: false,
        reason: "not_listed",
        claim: toClaim(locked.row),
      }
    }
    if (await hasRunningClaim(tx)) {
      return { retried: false, reason: "busy", claim: toClaim(locked.row) }
    }
    const { continued } = retry
    if (continued !== undefined) {
      // The claim names the failed run under its lock. Its workspace must
      // still be there, of the repository of the claim, so the copy works.
      const source = await lockWorkspaceIn(client, continued.retryOf)
      if (
        locked.row.runId !== continued.retryOf ||
        source === null ||
        source.state === "removed" ||
        source.copyPending ||
        source.repository?.toLowerCase() !== retry.repository
      ) {
        return {
          retried: false,
          reason: "workspace_gone",
          claim: toClaim(locked.row),
        }
      }
    }
    // The next attempt, read under the lock, so the run gets a new branch.
    const created = await createRunIn(client, {
      ...retry.run,
      trigger: {
        kind: "ticket",
        detail:
          continued === undefined
            ? { repository: retry.repository, issue: retry.issueNumber }
            : (continued.detail satisfies Json),
      },
      ticket: { issue: retry.issueNumber, attempt: locked.row.attempt + 1 },
      ...(continued === undefined
        ? {}
        : {
            retryOf: continued.retryOf,
            chain: continued.chain,
            fork: continued.fork,
          }),
    })
    // The copy of the workspace keeps it until the copy is done.
    if (continued !== undefined) {
      await holdWorkspaceIn(client, continued.retryOf, created.id)
    }
    const [row] = await run(
      tx
        .update(ticketClaims)
        .set({
          state: "running",
          attempt: sql`${ticketClaims.attempt} + 1`,
          runId: created.id,
          listId: retry.listId,
          reason: null,
          prUrl: null,
          updatedAt: sql`now()`,
        })
        .where(claimIs(retry.repository, retry.issueNumber))
        .returning(),
    )
    if (!row) throw new Error("The retry of the claim returned no row.")
    await notifyTicketChangeIn(client, "claim")
    return { retried: true, claim: toClaim(row), run: created }
  })
  return result
}

/**
 * The owner's release of a claim at `needs_human`: the loop lets go of the
 * ticket for good. No list runs it again, and its list counts it as ended.
 * Its dependents are not released (see 0027_ticket_release.sql): they wait
 * until the owner closes its issue, which asks a blocker card.
 */
export async function releaseTicketClaim(
  db: Db,
  key: { repository: string; issueNumber: number; attempt: number },
): Promise<
  | { released: true; claim: TicketClaim }
  | { released: false; reason: "not_found" | "moved"; claim?: TicketClaim }
> {
  const result = await inTransaction<
    | { released: true; claim: TicketClaim }
    | { released: false; reason: "not_found" | "moved"; claim?: TicketClaim }
  >(db, async (client) => {
    const tx = ormOf(client)
    await takeLoopLock(client)
    const locked = await lockAnswerableClaim(tx, key)
    if (!locked.ok) {
      return { released: false, reason: locked.reason, claim: locked.claim }
    }
    const [row] = await run(
      tx
        .update(ticketClaims)
        .set({ state: "released", reason: null, updatedAt: sql`now()` })
        .where(claimIs(key.repository, key.issueNumber))
        .returning(),
    )
    if (!row) throw new Error("The release of the claim returned no row.")
    await notifyTicketChangeIn(client, "claim")
    return { released: true, claim: toClaim(row) }
  })
  return result
}

/** How a blocker closed with no merged pull request (spec 5.4). */
export type CardCloseReason =
  | "not_planned"
  | "duplicate"
  | "no_merged_pull_request"

export type TicketCardState = "pending" | "answered" | "closed"

export type TicketCard = {
  id: string
  listId: string
  /** The repository of the list. */
  repository: string
  blocker: PinnedBlocker
  closeReason: CardCloseReason
  state: TicketCardState
  /** Goes up by 1 with each change. An answer must name it. */
  version: number
  answer: "release" | "cancel" | null
  answerNote: string | null
  answeredAt: Date | null
  createdAt: Date
  /**
   * The tickets of the list that a cancel drops, in list order: each open
   * one (no claim, not cancelled, not stopped) that waits on the blocker,
   * directly or through others that cannot merge.
   */
  dependents: number[]
}

/**
 * The tickets of a list that a cancel of a blocker drops, in list order: each
 * open ticket (no claim, not cancelled, not stopped) that waits on the
 * blocker, directly or through other tickets of the list. The push, the
 * cancel and the button of the console count this one set. A ticket that waits on a dropped ticket could never
 * run. The cancel keeps a ticket with a claim. The walk stops at one that
 * can still merge, as the tickets after it can still run. A `released` claim
 * never merges, so the walk goes on through it.
 */
function dependentsOf(items: readonly ItemRow[], nodeId: string): number[] {
  const waiting = new Set<string>([nodeId])
  const found = new Set<number>()
  for (let grew = true; grew;) {
    grew = false
    for (const item of items) {
      if (found.has(item.issueNumber) || waiting.has(item.nodeId)) continue
      const state = item.claimState
      if (state !== null && state !== "released") continue
      if (item.blockedBy.some((b) => waiting.has(b.nodeId))) {
        // A cancelled or stopped ticket never runs again, so the walk goes on
        // through it, and the cancel leaves it as it is.
        const open =
          state === null && item.cancelledAt === null && item.stoppedAt === null
        if (open) found.add(item.issueNumber)
        waiting.add(item.nodeId)
        grew = true
      }
    }
  }
  return items.map((item) => item.issueNumber).filter((n) => found.has(n))
}

function toCard(
  row: CardRow,
  repository: string,
  items: readonly ItemRow[],
): TicketCard {
  return {
    id: row.id,
    listId: row.listId,
    repository,
    blocker: {
      nodeId: row.blockerNodeId,
      repository: row.blockerRepository,
      number: row.blockerNumber,
    },
    closeReason: row.closeReason as CardCloseReason,
    state: row.state as TicketCardState,
    version: row.version,
    answer: row.answer as TicketCard["answer"],
    answerNote: row.answerNote,
    answeredAt: row.answeredAt,
    createdAt: row.createdAt,
    dependents: dependentsOf(items, row.blockerNodeId),
  }
}

/** A blocker of a waiting ticket, as a tick read it. */
export type SeenBlocker = PinnedBlocker & {
  /**
   * How the blocker closed with no merged pull request. Null when it is open
   * or a merge closed it: then it asks no card, and ends a card that asks.
   */
  closed: CardCloseReason | null
}

/**
 * Keeps one card per blocker of a list (spec 5.4). A blocker that closed with
 * no merged pull request gets a pending card. One that opens again, or that a
 * merge closed since, ends its card and drops its answer: a release does not
 * hold after a new close, and a cancel cannot drop the work of a done blocker.
 * Returns the cards that ask the owner from this call on, one push each.
 */
export async function syncBlockerCards(
  db: Db,
  listId: string,
  blockers: readonly SeenBlocker[],
): Promise<TicketCard[]> {
  if (blockers.length === 0) return []
  let ended = 0
  const cards = await inTransaction<TicketCard[]>(db, async (client) => {
    const tx = ormOf(client)
    // The lock keeps a sync and an answer of one card apart.
    await takeLoopLock(client)
    const [list] = await run(
      tx
        .select({ repository: ticketLists.repository })
        .from(ticketLists)
        .where(
          and(eq(ticketLists.id, listId), eq(ticketLists.state, "approved")),
        ),
    )
    if (!list) return []
    const asked: CardRow[] = []
    for (const blocker of blockers) {
      if (blocker.closed === null) {
        const closed = await run(
          tx
            .update(ticketCards)
            .set({
              state: "closed",
              answer: null,
              answerNote: null,
              answeredAt: null,
              version: sql`${ticketCards.version} + 1`,
            })
            .where(
              and(
                eq(ticketCards.listId, listId),
                eq(ticketCards.blockerNodeId, blocker.nodeId),
                ne(ticketCards.state, "closed"),
              ),
            )
            .returning({ id: ticketCards.id }),
        )
        ended += closed.length
        continue
      }
      const [row] = await run(
        tx
          .insert(ticketCards)
          .values({
            listId,
            blockerNodeId: blocker.nodeId,
            blockerRepository: blocker.repository,
            blockerNumber: blocker.number,
            closeReason: blocker.closed,
          })
          .onConflictDoUpdate({
            target: [ticketCards.listId, ticketCards.blockerNodeId],
            set: {
              state: "pending",
              closeReason: sql`excluded.close_reason`,
              version: sql`${ticketCards.version} + 1`,
            },
            setWhere: eq(ticketCards.state, "closed"),
          })
          .returning(),
      )
      if (row) asked.push(row)
    }
    if (asked.length + ended > 0) {
      await notifyTicketChangeIn(client, "card")
    }
    if (asked.length === 0) return []
    const items = await readItems(tx, [listId])
    return asked.map((row) => toCard(row, list.repository, items))
  })
  return cards
}

/**
 * The blocker cards. `pending` gives only the cards of approved lists, the
 * oldest first: a card of a closed list takes no answer. Any other filter
 * gives the newest first, so the limit cuts the oldest history.
 */
export async function listTicketCards(
  db: Db,
  options: { state?: TicketCardState } = {},
): Promise<TicketCard[]> {
  const pending = options.state === "pending"
  const rows = await run(
    db.orm
      .select({
        ...getTableColumns(ticketCards),
        repository: ticketLists.repository,
      })
      .from(ticketCards)
      .innerJoin(ticketLists, eq(ticketLists.id, ticketCards.listId))
      .where(
        and(
          options.state === undefined
            ? undefined
            : eq(ticketCards.state, options.state),
          pending ? eq(ticketLists.state, "approved") : undefined,
        ),
      )
      .orderBy(
        ...(pending
          ? [ticketCards.createdAt, ticketCards.id]
          : [desc(ticketCards.createdAt), desc(ticketCards.id)]),
      )
      .limit(200),
  )
  const items = await itemsOf(db.orm, [
    ...new Set(rows.map((row) => row.listId)),
  ])
  return rows.map((row) =>
    toCard(row, row.repository, items.get(row.listId) ?? []),
  )
}

export type TicketCardAnswer = {
  cardId: string
  answer: "release" | "cancel"
  /** The version of the card that the owner saw. */
  version: number
  note?: string
}

export type CardAnswerResult =
  | { answered: true; card: TicketCard }
  | {
      answered: false
      reason: AnswerRefusal
      state?: TicketCardState
      version?: number
    }

/**
 * The owner's answer on a blocker card (spec 5.4). Release marks the blocker
 * done for this list. Cancel drops the tickets of the list that wait on it
 * and have no claim. The answer must name the version of the card, and the
 * list must be approved.
 */
export async function answerTicketCard(
  db: Db,
  answer: TicketCardAnswer,
): Promise<CardAnswerResult> {
  const result = await inTransaction<CardAnswerResult>(db, async (client) => {
    const tx = ormOf(client)
    await takeLoopLock(client)
    const [row] = await run(
      tx
        .select({
          ...getTableColumns(ticketCards),
          repository: ticketLists.repository,
          listState: ticketLists.state,
        })
        .from(ticketCards)
        .innerJoin(ticketLists, eq(ticketLists.id, ticketCards.listId))
        .where(eq(ticketCards.id, answer.cardId))
        .for("update", { of: ticketCards }),
    )
    if (!row) return { answered: false, reason: "not_found" }
    const state = row.state as TicketCardState
    if (state !== "pending" || row.listState !== "approved") {
      return {
        answered: false,
        reason: "answered",
        state: row.listState === "approved" ? state : "closed",
        version: row.version,
      }
    }
    if (row.version !== answer.version) {
      return {
        answered: false,
        reason: "changed",
        state,
        version: row.version,
      }
    }
    const [card] = await run(
      tx
        .update(ticketCards)
        .set({
          state: "answered",
          answer: answer.answer,
          answerNote: answer.note ?? null,
          answeredAt: sql`now()`,
          version: sql`${ticketCards.version} + 1`,
        })
        .where(eq(ticketCards.id, row.id))
        .returning(),
    )
    if (!card) throw new Error("The answer of the card returned no row.")
    const items = await readItems(tx, [row.listId])
    if (answer.answer === "cancel") {
      await run(
        tx
          .update(ticketListItems)
          .set({ cancelledAt: sql`now()` })
          .where(
            and(
              eq(ticketListItems.listId, row.listId),
              inArray(
                ticketListItems.issueNumber,
                dependentsOf(items, row.blockerNodeId),
              ),
              isNull(ticketListItems.cancelledAt),
              isNull(ticketListItems.stoppedAt),
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(ticketClaims)
                  .where(
                    and(
                      eq(ticketClaims.repository, row.repository),
                      eq(ticketClaims.issueNumber, ticketListItems.issueNumber),
                    ),
                  ),
              ),
            ),
          ),
      )
    }
    await notifyTicketChangeIn(client, "card")
    return { answered: true, card: toCard(card, row.repository, items) }
  })
  return result
}

/**
 * The agents of each run of a ticket, for the branches of its attempts
 * (spec 5.3 retry step 2).
 */
export async function ticketRunAgents(
  db: Db,
  repository: string,
  issueNumber: number,
): Promise<string[]> {
  const rows = await run(
    db.orm
      .selectDistinct({ agentId: runs.agentId })
      .from(runs)
      .where(
        and(
          eq(runs.triggerKind, "ticket"),
          sql`lower(${runs.triggerDetail}->>'repository') = ${repository}`,
          sql`${runs.triggerDetail}->>'issue' = ${String(issueNumber)}`,
        ),
      )
      .orderBy(runs.agentId),
  )
  return rows.map((row) => row.agentId)
}

/** One run of a ticket, for the attempts that the console shows. */
export type TicketRun = {
  repository: string
  issueNumber: number
  id: string
  agentId: string
  number: number
  state: RunRecord["state"]
  model: string | null
  effort: Effort | null
  startedAt: Date | null
  endedAt: Date | null
}

/** A ticket, by its repository and its issue number. */
export type TicketKey = { repository: string; issueNumber: number }

/**
 * The runs of these tickets, the oldest first, with the repository in lower
 * case. Each attempt of a claim makes one run, so the runs of a ticket are its
 * attempts in order. The index runs_ticket_idx serves the match.
 */
export async function listTicketRuns(
  db: Db,
  tickets: readonly TicketKey[],
): Promise<TicketRun[]> {
  if (tickets.length === 0) return []
  const repositories = tickets.map((ticket) => ticket.repository.toLowerCase())
  const issues = tickets.map((ticket) => String(ticket.issueNumber))
  const rows = await run(
    db.orm
      .select({
        repository: sql<string>`lower(${runs.triggerDetail}->>'repository')`,
        issueNumber: sql<number>`(${runs.triggerDetail}->>'issue')::int`,
        id: runs.id,
        agentId: runs.agentId,
        number: runs.number,
        state: runs.state,
        model: runs.model,
        effort: runs.effort,
        startedAt: runs.startedAt,
        endedAt: runs.endedAt,
      })
      .from(runs)
      .where(
        and(
          eq(runs.triggerKind, "ticket"),
          sql`(lower(${runs.triggerDetail}->>'repository'), ${runs.triggerDetail}->>'issue')
            IN (SELECT * FROM unnest(${sql.param(repositories)}::text[], ${sql.param(issues)}::text[]))`,
        ),
      )
      .orderBy(runs.createdAt, runs.id),
  )
  return rows.map((row) => ({
    ...row,
    state: row.state as RunRecord["state"],
    effort: row.effort as Effort | null,
  }))
}
