// The rows that the line of a runner writes beside the copy (hub copy spec
// 5.5): one `hub_runners` row for each runner that ever opened a line, and
// the read of the seen marks that the hub sends after an `index`.

import {
  HUB_WAITING_THREADS_MAX,
  type LineMachine,
  REFUSAL,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"
import { asc, count, eq, gt, inArray, isNull, min, sql } from "drizzle-orm"

import { messageWaits } from "./mailbox"
import { run, type Db } from "./pool"
import {
  accessCredentials,
  hubRunners,
  mailboxCommands,
  threadCopies,
  threadSeen,
} from "./schema"

/** The refusal of a command to a thread of a removed runner (spec 5.9). */
export const RUNNER_REMOVED: Refusal = {
  code: REFUSAL.runnerRemoved,
  message: "The Mac was removed from the hub.",
}

// Each column names its table: drizzle writes a column of a select with one
// table by its name alone, and in the subquery a bare "id" is the id of the
// credential.
const runnerColumn = (column: string) =>
  sql`${hubRunners}.${sql.identifier(column)}`
const credentialColumn = (column: string) =>
  sql`${accessCredentials}.${sql.identifier(column)}`
/**
 * True for a runner that the owner removed and that has not paired again:
 * it has a removal mark and no runner credential (spec 5.9). A runner that
 * paired again keeps its mark until its line opens, and is not removed. A
 * query that selects it reads `hub_runners`.
 */
export const runnerRemoved = sql<boolean>`(${runnerColumn("removed_at")} is not null and not exists (select 1 from ${accessCredentials} where ${credentialColumn("runner_id")} = ${runnerColumn("id")} and ${credentialColumn("kind")} = 'runner'))`

/** Writes the time of the last frame of a runner. */
export async function heardRunner(
  db: Db,
  runner: string,
  at: Date,
): Promise<void> {
  await run(
    db.orm
      .update(hubRunners)
      .set({ heardAt: at })
      .where(eq(hubRunners.id, runner)),
  )
}

/** Keeps the last `machine` frame of a runner, for Machines (spec 5.12). */
export async function storeMachine(
  db: Db,
  runner: string,
  machine: LineMachine,
  at: Date,
): Promise<void> {
  await run(
    db.orm
      .update(hubRunners)
      .set({ machine, heardAt: at })
      .where(eq(hubRunners.id, runner)),
  )
}

/** What each of these runners named in its last `hello` (`RUNNER_FEATURES`). */
export async function readRunnerFeatures(
  db: Db,
  runners: readonly string[],
): Promise<Map<string, string[]>> {
  if (runners.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select({ id: hubRunners.id, features: hubRunners.features })
      .from(hubRunners)
      .where(inArray(hubRunners.id, [...runners])),
  )
  return new Map(rows.map(({ id, features }) => [id, features]))
}

/** The name of a runner, or null for one that never opened a line. */
export async function readRunnerName(
  db: Db,
  runner: string,
): Promise<string | null> {
  const [row] = await run(
    db.orm
      .select({ name: hubRunners.name })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner)),
  )
  return row?.name ?? null
}

/**
 * Whether a runner that opened a line is removed (`runnerRemoved`), or null
 * for a runner that never did (hub copy spec 5.9).
 */
export async function readRunnerRemoval(
  db: Pick<Db, "orm">,
  runner: string,
): Promise<{ removed: boolean } | null> {
  const [row] = await run(
    db.orm
      .select({ removed: runnerRemoved })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner)),
  )
  return row ?? null
}

/**
 * Locks the row of a runner until the end of the transaction of `tx`, so
 * that the stores of its mailbox run in line (hub copy spec 5.8). Gives
 * `RUNNER_REMOVED` for a runner that is removed (`runnerRemoved`): a removal
 * waits for this lock, so a store that checked the runner before a removal
 * cannot leave a command that waits for good (spec 5.9).
 */
export async function lockRunner(
  tx: Db["orm"],
  runner: string,
): Promise<Refusal | null> {
  const [locked] = await run(
    tx
      .select({ id: hubRunners.id })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner))
      .for("no key update"),
  )
  if (locked === undefined) return null
  // A second statement, so it reads after the lock: a removal that held the
  // row deleted the credential too, and the first statement would read the
  // credential from before the wait.
  const [row] = await run(
    tx
      .select({ removed: runnerRemoved })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner)),
  )
  return row?.removed === true ? RUNNER_REMOVED : null
}

/** The refusal of a receipt of a line whose credential was removed. */
const LINE_REMOVED: Refusal = {
  code: "line_removed",
  message: "The credential of this line was removed.",
}

/**
 * Locks the credential of a line until the end of the transaction of `tx`,
 * so a receipt and the removal of its runner run in line (hub copy spec
 * 5.9). Gives a refusal when the credential is gone: a removal committed
 * first and refused the commands of the runner, so no receipt of that line
 * moves them. The removal from the app and from the host command line both
 * delete the credential in the transaction of the refusals, so both get
 * this order, also before the line closes.
 */
export async function lockLineCredential(
  tx: Db["orm"],
  credential: string,
): Promise<Refusal | null> {
  const [row] = await run(
    tx
      .select({ id: accessCredentials.id })
      .from(accessCredentials)
      .where(eq(accessCredentials.id, credential))
      .for("key share"),
  )
  return row === undefined ? LINE_REMOVED : null
}

/**
 * The runners whose line opened or closed after a list cursor (hub copy
 * issue 13): a stream that comes back with that cursor sends their copies
 * again.
 */
export async function readLineChangedRunners(
  db: Db,
  cursor: number,
): Promise<string[]> {
  const rows = await run(
    db.orm
      .select({ id: hubRunners.id })
      .from(hubRunners)
      .where(gt(hubRunners.lineChange, cursor)),
  )
  return rows.map((row) => row.id)
}

/** The seen mark of the hub for each of these threads that has one. */
export async function readSeenMarks(
  db: Db,
  threads: readonly string[],
): Promise<Map<string, number>> {
  if (threads.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select({ thread: threadSeen.threadId, seq: threadSeen.seq })
      .from(threadSeen)
      .where(inArray(threadSeen.threadId, [...threads])),
  )
  return new Map(rows.map((row) => [row.thread, row.seq]))
}

/** A runner row for `GET /v1/runners` (hub copy spec 5.12). */
export type HubRunnerRow = {
  id: string
  name: string
  version: number
  heardAt: Date
  machine: unknown
  /** Marked removed, with no credential: it has not paired again. */
  removed: boolean
  /** Its copies that are not gone. */
  threads: number
  /** Its commands that wait in the mailbox. */
  waiting: number
  /**
   * The threads of its waiting commands, oldest command first, at most
   * `HUB_WAITING_THREADS_MAX`.
   */
  waitingThreads: { thread: string; title: string | null; gone: boolean }[]
  /** The count of the threads with a waiting command past the list. */
  waitingThreadsMore: number
}

/** Each runner that ever opened a line, with its counts, by name. */
export async function readHubRunners(db: Db): Promise<HubRunnerRow[]> {
  const runners = await run(
    db.orm
      .select({
        id: hubRunners.id,
        name: hubRunners.name,
        version: hubRunners.version,
        heardAt: hubRunners.heardAt,
        machine: hubRunners.machine,
        removed: runnerRemoved,
      })
      .from(hubRunners)
      .orderBy(asc(hubRunners.name)),
  )
  const copies = await run(
    db.orm
      .select({ runner: threadCopies.runnerId, count: count() })
      .from(threadCopies)
      .where(isNull(threadCopies.goneAt))
      .groupBy(threadCopies.runnerId),
  )
  const waiting = await run(
    db.orm
      .select({ runner: mailboxCommands.runnerId, count: count() })
      .from(mailboxCommands)
      .where(messageWaits)
      .groupBy(mailboxCommands.runnerId),
  )
  const first = min(mailboxCommands.position)
  const waitingThreads = await run(
    db.orm
      .select({
        runner: mailboxCommands.runnerId,
        thread: mailboxCommands.threadId,
        // An empty title is none, as a summary with no title.
        title: sql<
          string | null
        >`nullif(max(${threadCopies.summary}->>'title'), '')`,
        gone: sql<boolean>`coalesce(bool_or(${threadCopies.goneAt} is not null), false)`,
      })
      .from(mailboxCommands)
      .leftJoin(
        threadCopies,
        eq(threadCopies.threadId, mailboxCommands.threadId),
      )
      .where(messageWaits)
      .groupBy(mailboxCommands.runnerId, mailboxCommands.threadId)
      .orderBy(asc(first)),
  )
  const copyCount = new Map(copies.map((row) => [row.runner, row.count]))
  const waitCount = new Map(waiting.map((row) => [row.runner, row.count]))
  const threadsOf = new Map<string, HubRunnerRow["waitingThreads"]>()
  for (const row of waitingThreads) {
    const list = threadsOf.get(row.runner) ?? []
    list.push({ thread: row.thread, title: row.title, gone: row.gone })
    threadsOf.set(row.runner, list)
  }
  return runners.map((row) => ({
    id: row.id,
    name: row.name,
    version: row.version,
    heardAt: row.heardAt,
    machine: row.machine,
    removed: row.removed,
    threads: Number(copyCount.get(row.id) ?? 0),
    waiting: Number(waitCount.get(row.id) ?? 0),
    waitingThreads: (threadsOf.get(row.id) ?? []).slice(
      0,
      HUB_WAITING_THREADS_MAX,
    ),
    waitingThreadsMore: Math.max(
      0,
      (threadsOf.get(row.id)?.length ?? 0) - HUB_WAITING_THREADS_MAX,
    ),
  }))
}
