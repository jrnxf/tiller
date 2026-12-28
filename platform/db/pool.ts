import { sql } from "drizzle-orm"
import { DrizzleQueryError } from "drizzle-orm/errors"
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres"
import { Pool, type PoolConfig, type QueryResultRow } from "pg"

import * as schema from "./schema"

export type Orm = NodePgDatabase<typeof schema>

export type Db = {
  pool: Pool
  /**
   * The Drizzle query builder on the same pool. Await a query with `run`. A
   * test double that wraps `query` or `pool` does not reach it: use hookedDb
   * in platform/testing/faulty-db.ts.
   */
  orm: Orm
  /**
   * Runs one statement with positional parameters and returns the rows. The
   * service code uses it for two queries that Drizzle cannot write as well:
   * the batch insert of session entries and the loose index scan of
   * latestWindowSamples. Tests use it to read and set rows.
   */
  query: <Row extends QueryResultRow>(
    text: string,
    values?: unknown[],
  ) => Promise<Row[]>
  /** Ends the pool. It returns when every connection is closed. */
  close: () => Promise<void>
}

// Raw SQL stays inside platform/db/. Other modules call typed functions that
// wrap this helper.
export function createDb(
  databaseUrl: string,
  options: {
    onError?: (error: Error) => void
    pool?: Pick<PoolConfig, "application_name" | "max">
  } = {},
): Db {
  const pool = new Pool({ ...options.pool, connectionString: databaseUrl })
  // An idle client can fail when the server restarts. Without a listener the
  // process would crash. Log the message only: the error text of some drivers
  // can include the connection string.
  pool.on("error", (error) => {
    if (options.onError) options.onError(error)
    else console.error(`Database pool error: ${error.message}`)
  })
  // `pool.end` returns before its connections are closed. A server that stops
  // then ends them itself, and the pool reports an error for each.
  let connections = 0
  let allClosed: (() => void) | undefined
  pool.on("connect", () => connections++)
  pool.on("remove", () => {
    if (--connections === 0) allClosed?.()
  })
  return {
    pool,
    orm: drizzle({ client: pool, schema }),
    query: async <Row extends QueryResultRow>(
      text: string,
      values?: unknown[],
      // oxlint-disable-next-line tiller/no-raw-sql -- the db.query helper
    ) => (await pool.query<Row>(text, values)).rows,
    close: async () => {
      await pool.end()
      if (connections > 0) {
        await new Promise<void>((resolve) => {
          allClosed = resolve
        })
      }
    },
  }
}

/**
 * Awaits a Drizzle query and throws the error of the driver when it fails.
 * Drizzle wraps that error in one whose message holds every parameter of the
 * query, and a route logs the message of an error it does not know. The plain
 * query helper above throws the driver error, so a failed query logs the same
 * text on both paths.
 */
export async function run<T>(query: PromiseLike<T>): Promise<T> {
  try {
    return await query
  } catch (error) {
    throw error instanceof DrizzleQueryError && error.cause
      ? error.cause
      : error
  }
}

/** Asks the database for one row, and throws when it cannot answer. */
export async function ping(db: Db): Promise<void> {
  await run(db.orm.execute(sql`SELECT 1`))
}
