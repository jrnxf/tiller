// The queries of the machine screen (spec 7): the samples of the host, and
// the readings of the database.

import { gte, lt, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { machineSamples } from "./schema"

export type MachineSampleRow = {
  at: Date
  load1: number
  freeMemoryBytes: number
  diskFreeBytes: number | null
  dbBytes: number | null
}

export async function insertMachineSample(
  db: Db,
  sample: MachineSampleRow,
): Promise<void> {
  await run(
    db.orm
      .insert(machineSamples)
      .values({
        at: sample.at,
        load1: sample.load1,
        freeMemoryBytes: Math.round(sample.freeMemoryBytes),
        diskFreeBytes:
          sample.diskFreeBytes === null
            ? null
            : Math.round(sample.diskFreeBytes),
        dbBytes: sample.dbBytes === null ? null : Math.round(sample.dbBytes),
        // The counts of the runs of the agents in code: none runs. The
        // columns stay until the tables of those agents go.
        liveRuns: 0,
        queuedRuns: 0,
      })
      .onConflictDoNothing({ target: machineSamples.at }),
  )
}

/** Deletes the samples older than `before`. Returns how many it deleted. */
export async function deleteMachineSamplesBefore(
  db: Db,
  before: Date,
): Promise<number> {
  const rows = await run(
    db.orm
      .delete(machineSamples)
      .where(lt(machineSamples.at, before))
      .returning({ at: machineSamples.at }),
  )
  return rows.length
}

/** The samples since `since`, oldest first. */
export async function listMachineSamples(
  db: Db,
  since: Date,
): Promise<MachineSampleRow[]> {
  return run(
    db.orm
      .select({
        at: machineSamples.at,
        load1: machineSamples.load1,
        freeMemoryBytes: machineSamples.freeMemoryBytes,
        diskFreeBytes: machineSamples.diskFreeBytes,
        dbBytes: machineSamples.dbBytes,
      })
      .from(machineSamples)
      .where(gte(machineSamples.at, since))
      .orderBy(machineSamples.at),
  )
}

export type DatabaseReading = {
  version: string
  sizeBytes: number
  connections: number
  maxConnections: number
}

export async function readDatabase(db: Db): Promise<DatabaseReading> {
  // Server functions only, so the query is SQL.
  const { rows } = await run(
    db.orm.execute<{
      version: string
      size: string
      connections: string
      max_connections: string
    }>(
      sql`SELECT current_setting('server_version') AS version,
            pg_database_size(current_database()) AS size,
            (SELECT count(*) FROM pg_stat_activity
             WHERE datname = current_database()) AS connections,
            current_setting('max_connections') AS max_connections`,
    ),
  )
  const row = rows[0]
  if (!row) throw new Error("The database reading returned no row.")
  return {
    version: row.version,
    sizeBytes: Number(row.size),
    connections: Number(row.connections),
    maxConnections: Number(row.max_connections),
  }
}
