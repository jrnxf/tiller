// The transactions of the service, for each query file and each caller that
// writes more than one of them at once.

import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"

import { run, type Db, type Orm } from "./pool"
import * as schema from "./schema"

import type { PoolClient } from "pg"

/** Runs `work` in one transaction on one client of the pool. */
export async function inTransaction<T>(
  db: Db,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect()
  let broken: Error | true | undefined
  // BEGIN, COMMIT and ROLLBACK wrap the Drizzle queries of `work`. Drizzle's
  // own transaction() would hand `work` a builder, not this pool client.
  try {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("BEGIN")
    const result = await work(client)
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("COMMIT")
    return result
  } catch (error) {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("ROLLBACK").catch((rollbackError: unknown) => {
      broken = rollbackError instanceof Error ? rollbackError : true
    })
    throw error
  } finally {
    // A client whose ROLLBACK failed is broken: the pool drops it.
    client.release(broken)
  }
}

/**
 * Runs the reads of `work` on one snapshot of the database, so a write that
 * commits between two of them shows in all or in none. The transaction is
 * read-only.
 */
export async function inSnapshot<T>(
  db: Db,
  work: (tx: Orm) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect()
  let broken: Error | true | undefined
  try {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const result = await work(ormOf(client))
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("COMMIT")
    return result
  } catch (error) {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("ROLLBACK").catch((rollbackError: unknown) => {
      broken = rollbackError instanceof Error ? rollbackError : true
    })
    throw error
  } finally {
    // A client whose ROLLBACK failed is broken: the pool drops it.
    client.release(broken)
  }
}

/**
 * The Drizzle query builder on a client of a transaction. Name it `tx`, so
 * the lint rule asks for run().
 */
export function ormOf(client: PoolClient): Orm {
  return drizzle({ client, schema })
}

/**
 * Runs `work` in the transaction of `tx`. A throw of `work` takes back only
 * its own writes, and the transaction can go on. Without the savepoint, one
 * failed statement ends the whole transaction.
 */
export async function inSavepoint<T>(
  tx: Orm,
  work: () => Promise<T>,
): Promise<T> {
  await run(tx.execute(sql`SAVEPOINT work`))
  try {
    return await work()
  } catch (error) {
    await run(tx.execute(sql`ROLLBACK TO SAVEPOINT work`))
    throw error
  }
}
