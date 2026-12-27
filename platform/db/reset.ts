// The command that clears the database, for the owner during development.
//
//   tiller reset              shows what a reset deletes, and changes nothing
//   tiller reset --all --yes  deletes every table and applies the migrations again
//
// platform/cli.ts runs it. In this repository, `bun run db:reset` does too.
//
// `--yes` alone deleted the run history of the agents in code, which is gone.
// It is refused, so an old habit never deletes the threads.

import { count, sql } from "drizzle-orm"

import { migrate } from "./migrate"
import { run, type Db } from "./pool"
import * as schema from "./schema"

export const resetUsage = `Usage:
  tiller reset [--all --yes]`

export type ResetResult = { output: string; code: 0 | 1 }

/** The rows that the owner would miss first. */
const reported = {
  threads: schema.threadCopies,
  automations: schema.automations,
  "paired devices and runners": schema.accessCredentials,
}

async function report(db: Db): Promise<string> {
  const lines: string[] = []
  for (const [name, table] of Object.entries(reported)) {
    const [row] = await run(db.orm.select({ count: count() }).from(table))
    lines.push(`  ${name}: ${row?.count ?? 0}`)
  }
  return lines.join("\n")
}

/** The service writes its heartbeat each 15 s while it runs. */
async function serviceIsUp(db: Db): Promise<boolean> {
  const [row] = await run(
    db.orm
      .select({
        up: sql<boolean>`${schema.serviceHeartbeat.beatAt} > now() - interval '1 minute'`,
      })
      .from(schema.serviceHeartbeat),
  )
  return row?.up === true
}

async function resetAll(db: Db, databaseUrl: string): Promise<string[]> {
  // The role of the service owns the database, so it owns the public schema
  // (PostgreSQL 15 and later). V1 uses no extension that a drop would lose.
  // The queue makes its own schema again at the next start of the service.
  await run(db.orm.execute(sql`DROP SCHEMA IF EXISTS graphile_worker CASCADE`))
  await run(db.orm.execute(sql`DROP SCHEMA public CASCADE`))
  await run(db.orm.execute(sql`CREATE SCHEMA public`))
  return migrate(databaseUrl)
}

export async function runReset(
  args: readonly string[],
  deps: { db: Db; databaseUrl: string },
): Promise<ResetResult> {
  const known = new Set(["--all", "--yes"])
  if (args.some((arg) => !known.has(arg))) {
    return { output: resetUsage, code: 1 }
  }
  if (!args.includes("--yes")) {
    return {
      output: `A reset deletes every table. The database now holds:\n${await report(deps.db)}\nRun tiller reset --all --yes to delete it all.`,
      code: 0,
    }
  }
  if (!args.includes("--all")) {
    return {
      output: `A reset deletes every table, so --yes needs --all. Nothing was deleted.\n${resetUsage}`,
      code: 1,
    }
  }
  if (await serviceIsUp(deps.db)) {
    return {
      output:
        "The service is running. Stop it first, because a reset also deletes the job queue.",
      code: 1,
    }
  }
  const applied = await resetAll(deps.db, deps.databaseUrl)
  return {
    output: `Deleted every table and applied ${applied.length} migrations. Start the service again.`,
    code: 0,
  }
}
