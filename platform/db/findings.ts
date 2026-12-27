// The queries of findings (findings spec 5.2 to 5.4 and 5.8).
// 0070_findings.sql has the tables. A report runs its steps in one
// transaction with a row lock, so two runs that see one fact at one time
// agree on one row.

import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lte,
  sql,
  type SQL,
} from "drizzle-orm"

import {
  FindingError,
  type CheckedFindingReport,
  type CheckedFindingUpdate,
  type FindingState,
} from "../findings/check"
import { findingLimits } from "../findings/limits"
import { queueFindingJobs } from "./finding-triggers"
import { run, type Db, type Orm } from "./pool"
import { findings, findingSightings, runs } from "./schema"
import { inTransaction, ormOf } from "./transaction"

/** What a report did to its finding (spec 5.3). */
export type FindingOutcome = "new" | "repeat" | "reopened"

export type FindingRecord = {
  id: string
  kind: string
  repository: string | null
  signature: string
  title: string
  state: FindingState
  count: number
  firstSeenAt: Date
  lastSeenAt: Date
  stateChangedAt: Date
  stateNote: string | null
  link: string | null
  reopenedCount: number
}

export type SightingRecord = {
  findingId: string
  runId: string
  agentId: string
  seenAt: Date
  outcome: FindingOutcome
  pullRequest: number | null
  commit: string | null
  url: string | null
  detail: string | null
}

export type FindingWithSightings = {
  finding: FindingRecord
  /** Newest first. */
  sightings: SightingRecord[]
}

export type ReportedFinding = {
  finding: FindingRecord
  /** The sighting of this run. A replay gets the first one. */
  sighting: SightingRecord
  /** True when this run had reported the finding already. */
  replayed: boolean
}

type FindingRow = typeof findings.$inferSelect
type SightingRow = typeof findingSightings.$inferSelect

function findingOf(row: FindingRow): FindingRecord {
  // The CHECK of the table holds state to FindingState.
  return { ...row, state: row.state as FindingState }
}

function sightingOf(row: SightingRow): SightingRecord {
  // The CHECK of the table holds outcome to FindingOutcome.
  return { ...row, outcome: row.outcome as FindingOutcome }
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function sameRepository(repository: string | null): SQL {
  return repository === null
    ? isNull(findings.repository)
    : eq(findings.repository, repository)
}

async function lockByKey(
  tx: Orm,
  key: Pick<CheckedFindingReport, "kind" | "repository" | "signature">,
): Promise<FindingRow | undefined> {
  const [row] = await run(
    tx
      .select()
      .from(findings)
      .where(
        and(
          eq(findings.kind, key.kind),
          sameRepository(key.repository),
          eq(findings.signature, key.signature),
        ),
      )
      .for("update"),
  )
  return row
}

async function sightingOfRun(
  tx: Orm,
  findingId: string,
  runId: string,
): Promise<SightingRow | undefined> {
  const [row] = await run(
    tx
      .select()
      .from(findingSightings)
      .where(
        and(
          eq(findingSightings.findingId, findingId),
          eq(findingSightings.runId, runId),
        ),
      ),
  )
  return row
}

async function runNumberOf(tx: Orm, runId: string): Promise<number> {
  const [row] = await run(
    tx.select({ number: runs.number }).from(runs).where(eq(runs.id, runId)),
  )
  if (row === undefined) throw new Error(`No run ${runId}`)
  return row.number
}

/**
 * Inserts a new finding, under the cap of open findings of its kind and
 * repository (spec 5.10). Returns the row that another report inserted
 * first, locked, when there is one.
 */
async function insertNew(
  tx: Orm,
  report: CheckedFindingReport,
): Promise<{ row: FindingRow; inserted: boolean }> {
  // Two new keys of one kind and repository at one time must not both pass
  // the cap, and two reports of one new key must not both insert. The lock
  // ends with the transaction.
  await run(
    tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`findings:${report.kind}:${report.repository ?? ""}`}))`,
    ),
  )
  const found = await lockByKey(tx, report)
  if (found) return { row: found, inserted: false }
  const [open] = await run(
    tx
      .select({ count: sql<number>`count(*)::int` })
      .from(findings)
      .where(
        and(
          eq(findings.kind, report.kind),
          sameRepository(report.repository),
          eq(findings.state, "open"),
        ),
      ),
  )
  const cap = findingLimits.openPerKindAndRepository
  if ((open?.count ?? 0) >= cap) {
    throw new FindingError(
      `${report.repository ?? "No repository"} has ${cap} open findings of the kind "${report.kind}", the limit. Call findings.list and reuse the signature of a finding that is the same fact, or mark old findings fixed.`,
    )
  }
  const [row] = await run(
    tx
      .insert(findings)
      .values({
        kind: report.kind,
        repository: report.repository,
        signature: report.signature,
        title: report.title,
      })
      .returning(),
  )
  if (row === undefined) throw new Error("The insert returned no finding")
  return { row, inserted: true }
}

/**
 * Reports a checked finding for a run (spec 5.3, steps 2 to 4), in one
 * transaction. A second report of the same run returns its first sighting
 * and changes nothing. Throws FindingError when a new key would pass the cap
 * of open findings.
 */
export async function reportFinding(
  db: Db,
  sighting: {
    runId: string
    agentId: string
    report: CheckedFindingReport
    /**
     * The agents whose finding trigger the finding starts, as it is after
     * the report (spec 5.6). Their jobs commit with the report.
     */
    startsAgents?: (finding: FindingRecord) => readonly string[]
  },
): Promise<ReportedFinding> {
  const { runId, agentId, report, startsAgents } = sighting
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    let row = await lockByKey(tx, report)
    let outcome: FindingOutcome
    if (row === undefined) {
      const created = await insertNew(tx, report)
      row = created.row
      outcome = created.inserted ? "new" : "repeat"
    } else {
      outcome = "repeat"
    }

    const before = await sightingOfRun(tx, row.id, runId)
    if (before) {
      return {
        finding: findingOf(row),
        sighting: sightingOf(before),
        replayed: true,
      }
    }

    if (outcome !== "new") {
      if (row.state === "fixed") outcome = "reopened"
      const reopen =
        outcome === "reopened"
          ? {
              state: "open",
              reopenedCount: sql`${findings.reopenedCount} + 1`,
              stateChangedAt: sql`now()`,
              stateNote: `Came back in run #${await runNumberOf(tx, runId)}`,
              link: null,
            }
          : {}
      const [updated] = await run(
        tx
          .update(findings)
          .set({
            count: sql`${findings.count} + 1`,
            lastSeenAt: sql`now()`,
            ...reopen,
          })
          .where(eq(findings.id, row.id))
          .returning(),
      )
      if (updated === undefined) throw new Error("The finding went away")
      row = updated
    }

    const [inserted] = await run(
      tx
        .insert(findingSightings)
        .values({
          findingId: row.id,
          runId,
          agentId,
          outcome,
          pullRequest: report.pullRequest,
          commit: report.commit,
          url: report.url,
          detail: report.detail,
        })
        .returning(),
    )
    if (inserted === undefined)
      throw new Error("The insert returned no sighting")
    const finding = findingOf(row)
    await queueFindingJobs(tx, finding, startsAgents?.(finding) ?? [])
    return {
      finding,
      sighting: sightingOf(inserted),
      replayed: false,
    }
  })
}

/**
 * Changes the state, the note or the link of a finding (spec 5.4). Any state
 * can move to any other. Returns null when there is no such finding.
 */
export async function updateFinding(
  db: Db,
  id: string,
  update: CheckedFindingUpdate,
): Promise<FindingRecord | null> {
  if (!uuidPattern.test(id)) return null
  const [row] = await run(
    db.orm
      .update(findings)
      .set({
        ...(update.state === undefined
          ? {}
          : {
              state: update.state,
              stateChangedAt: sql`CASE WHEN ${findings.state} = ${update.state} THEN ${findings.stateChangedAt} ELSE now() END`,
            }),
        ...(update.note === undefined ? {} : { stateNote: update.note }),
        ...(update.link === undefined ? {} : { link: update.link }),
      })
      .where(eq(findings.id, id))
      .returning(),
  )
  return row === undefined ? null : findingOf(row)
}

/**
 * The newest `perFinding` sightings of each finding, newest first. A
 * `perFinding` of null gives them all.
 */
async function sightingsOf(
  db: Db,
  ids: string[],
  perFinding: number | null,
): Promise<Map<string, SightingRecord[]>> {
  const byFinding = new Map<string, SightingRecord[]>()
  if (ids.length === 0 || perFinding === 0) return byFinding
  const ranked = db.orm
    .select({
      ...getTableColumns(findingSightings),
      rank: sql<number>`row_number() OVER (
        PARTITION BY ${findingSightings.findingId}
        ORDER BY ${findingSightings.seenAt} DESC, ${findingSightings.runId}
      )`.as("rank"),
    })
    .from(findingSightings)
    .where(inArray(findingSightings.findingId, ids))
    .as("ranked")
  const rows = await run(
    db.orm
      .select()
      .from(ranked)
      .where(perFinding === null ? undefined : lte(ranked.rank, perFinding))
      .orderBy(ranked.findingId, ranked.rank),
  )
  for (const { rank: _rank, ...row } of rows) {
    const list = byFinding.get(row.findingId) ?? []
    list.push(sightingOf(row))
    byFinding.set(row.findingId, list)
  }
  return byFinding
}

/** One finding with all its sightings, or null when there is none. */
export async function getFinding(
  db: Db,
  id: string,
): Promise<FindingWithSightings | null> {
  if (!uuidPattern.test(id)) return null
  const [row] = await run(
    db.orm.select().from(findings).where(eq(findings.id, id)),
  )
  if (row === undefined) return null
  const sightings = await sightingsOf(db, [id], null)
  return { finding: findingOf(row), sightings: sightings.get(id) ?? [] }
}

export type FindingFilter = {
  /** Default: open and known. */
  states?: FindingState[]
  kind?: string
  /** A repository, or null for the findings of no repository. */
  repository?: string | null
  /** Default: 20. */
  limit?: number
  /** The newest sightings of each finding to add. Default: 5. */
  sightings?: number
}

/**
 * The findings of a filter (spec 5.8): open first, then known, then fixed,
 * and in each group the newest sighting first.
 */
export async function listFindings(
  db: Db,
  filter: FindingFilter = {},
): Promise<FindingWithSightings[]> {
  const states = filter.states ?? ["open", "known"]
  if (states.length === 0) return []
  const rows = await run(
    db.orm
      .select()
      .from(findings)
      .where(
        and(
          inArray(findings.state, states),
          filter.kind === undefined
            ? undefined
            : eq(findings.kind, filter.kind),
          filter.repository === undefined
            ? undefined
            : sameRepository(filter.repository),
        ),
      )
      .orderBy(
        sql`CASE ${findings.state} WHEN 'open' THEN 0 WHEN 'known' THEN 1 ELSE 2 END`,
        desc(findings.lastSeenAt),
        findings.id,
      )
      .limit(filter.limit ?? 20),
  )
  const sightings = await sightingsOf(
    db,
    rows.map((row) => row.id),
    filter.sightings ?? 5,
  )
  return rows.map((row) => ({
    finding: findingOf(row),
    sightings: sightings.get(row.id) ?? [],
  }))
}

/**
 * The outcome of each sighting of a run (spec 5.5). The notifier reads them
 * when the run ends: a run that only saw repeats sends no push.
 */
export async function sightingOutcomesOfRun(
  db: Db,
  runId: string,
): Promise<FindingOutcome[]> {
  const rows = await run(
    db.orm
      .select({ outcome: findingSightings.outcome })
      .from(findingSightings)
      .where(eq(findingSightings.runId, runId)),
  )
  // The CHECK of the table holds outcome to FindingOutcome.
  return rows.map((row) => row.outcome as FindingOutcome)
}

/**
 * The finding of a key and the sighting of a run on it, or null when the run
 * did not report that key. A reconcile of `findings.report` reads it: it
 * locks nothing and changes nothing.
 */
export async function findReported(
  db: Db,
  sighting: {
    runId: string
    key: Pick<CheckedFindingReport, "kind" | "repository" | "signature">
  },
): Promise<{ finding: FindingRecord; sighting: SightingRecord } | null> {
  const { runId, key } = sighting
  const [row] = await run(
    db.orm
      .select({ finding: findings, sighting: findingSightings })
      .from(findings)
      .innerJoin(
        findingSightings,
        and(
          eq(findingSightings.findingId, findings.id),
          eq(findingSightings.runId, runId),
        ),
      )
      .where(
        and(
          eq(findings.kind, key.kind),
          sameRepository(key.repository),
          eq(findings.signature, key.signature),
        ),
      ),
  )
  return row === undefined
    ? null
    : { finding: findingOf(row.finding), sighting: sightingOf(row.sighting) }
}
