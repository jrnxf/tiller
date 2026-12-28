// A test db that runs a hook before or around each statement, so a test can
// make a statement fail or wait, or act after it. The hook sees the statements of `db.query`, of the
// Drizzle builder (`db.orm`, which sends its SQL through the pool) and of a
// client from `db.pool.connect()`. It sees only promise queries: a callback
// query or a query object such as a cursor goes past it.

import { drizzle } from "drizzle-orm/node-postgres"

import * as schema from "@/platform/db/schema"

import type { Pool, PoolClient, QueryConfig } from "pg"

import type { Db } from "@/platform/db/pool"

export type StatementHook = (
  text: string,
  values: readonly unknown[] | undefined,
) => Promise<void> | void

/** Runs around one statement: `send` runs it and gives its result. */
export type StatementWrap = <T>(
  text: string,
  values: readonly unknown[] | undefined,
  send: () => Promise<T>,
) => Promise<T>

type Query = (config: string | QueryConfig, values?: unknown[]) => unknown

function wrapped(query: Query, wrap: StatementWrap): Query {
  return (config, values) => {
    // A callback query and a query object (a cursor) go past the hook, as
    // they give no promise to wait on.
    if (typeof values === "function" || "submit" in Object(config)) {
      return query(config, values)
    }
    const text = typeof config === "string" ? config : config.text
    const params =
      values ?? (typeof config === "string" ? undefined : config.values)
    return wrap(text, params, async () => query(config, values))
  }
}

// A proxy that keeps every member of `target` and replaces some.
function replacing<T extends object>(
  target: T,
  replace: Partial<Record<keyof T, unknown>>,
): T {
  return new Proxy(target, {
    get(inner, prop) {
      if (Object.hasOwn(replace, prop)) {
        return replace[prop as keyof T]
      }
      const value: unknown = Reflect.get(inner, prop, inner)
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(inner)
        : value
    },
  })
}

/** A db that runs `wrap` around each statement. */
export function wrappedDb(db: Db, wrap: StatementWrap): Db {
  const pool = replacing<Pool>(db.pool, {
    query: wrapped(db.pool.query.bind(db.pool) as Query, wrap),
    connect: async () => {
      const client = await db.pool.connect()
      return replacing<PoolClient>(client, {
        query: wrapped(client.query.bind(client) as Query, wrap),
      })
    },
  })
  return {
    ...db,
    pool,
    orm: drizzle({ client: pool, schema }),
    query: (text, values) => wrap(text, values, () => db.query(text, values)),
  }
}

/** A db that runs `hook` before each statement. */
export function hookedDb(db: Db, hook: StatementHook): Db {
  return wrappedDb(db, async (text, values, send) => {
    await hook(text, values)
    return send()
  })
}
