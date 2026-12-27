// The command that clears the database, for the owner during development.
//
//   tiller reset              shows what a reset deletes, and changes nothing
//   tiller reset --yes        deletes the run history
//   tiller reset --all --yes  deletes every table and applies the migrations again
//
// platform/cli.ts runs it. In this repository, `bun run db:reset` does too.
//
// The run history is each run with its steps, events, approvals, tool calls and
// transcripts, the run numbers of each agent, the missed slots and the machine
// samples. A history reset keeps the agent store, the phone subscriptions and
// the schedule controls. It also keeps the claimed schedule slots and the
// webhook delivery ids, without their run links, so a reset never starts a
// slot or a delivery again. The ticket lists and their claims go: a claim
// cannot be without its run, and with no approved list the loop starts no
// ticket until the owner approves a new list.

import { count, inArray, isNotNull, sql } from "drizzle-orm"

import { migrate } from "./migrate"
import { run, type Db } from "./pool"
import * as schema from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type { PgTable } from "drizzle-orm/pg-core"

export const resetUsage = `Usage:
  tiller reset [--all] [--yes]`

/** The tables that a history reset empties, in the order of the report. */
const history = {
  runs: schema.runs,
  run_steps: schema.runSteps,
  run_events: schema.runEvents,
  approvals: schema.approvals,
  blocked_attempts: schema.blockedAttempts,
  tool_calls: schema.toolCalls,
  session_entries: schema.sessionEntries,
  agent_run_counters: schema.agentRunCounters,
  missed_slots: schema.missedSlots,
  machine_samples: schema.machineSamples,
  ticket_lists: schema.ticketLists,
  ticket_claims: schema.ticketClaims,
} satisfies Record<string, PgTable>

export const historyTables = Object.keys(history) as (keyof typeof history)[]

/** The states of a run that a process can still change. */
const liveStates = ["queued", "running", "waiting"]

export type ResetResult = { output: string; code: 0 | 1 }

async function countRows(db: Db): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (const table of historyTables) {
    const [row] = await run(
      db.orm.select({ count: count() }).from(history[table] as PgTable),
    )
    counts.set(table, row?.count ?? 0)
  }
  return counts
}

function report(counts: Map<string, number>): string {
  return historyTables
    .map((table) => `  ${table}: ${counts.get(table) ?? 0}`)
    .join("\n")
}

async function liveRuns(db: Db): Promise<number> {
  const [row] = await run(
    db.orm
      .select({ count: count() })
      .from(schema.runs)
      .where(inArray(schema.runs.state, liveStates)),
  )
  return row?.count ?? 0
}

async function resetHistory(db: Db): Promise<void> {
  // inTransaction keeps the error of the reset when the ROLLBACK fails too.
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // The slot and delivery rows stay, so a reset never fires them again.
    // Their foreign keys are ON DELETE RESTRICT, so the links go first. A slot
    // with no run and no matching run can be claimed again after 5 minutes,
    // so each slot gets the `infinity` time that markSlotMissed uses.
    await run(
      tx
        .update(schema.scheduleSlots)
        .set({ runId: null, claimedAt: "infinity" })
        .where(isNotNull(schema.scheduleSlots.runId)),
    )
    await run(
      tx
        .update(schema.webhookDeliveries)
        .set({ runId: null })
        .where(isNotNull(schema.webhookDeliveries.runId)),
    )
    // A claim always has its run (ON DELETE RESTRICT). The tickets and the
    // blocker cards of a list go with the list (ON DELETE CASCADE).
    await run(tx.delete(schema.ticketClaims))
    await run(tx.delete(schema.ticketLists))
    // TRUNCATE refuses a table that another table references, even with no
    // linked rows, so the runs go by DELETE. The steps, events, approvals and
    // tool calls of a run go with it (ON DELETE CASCADE).
    await run(tx.delete(schema.runs))
    await run(
      tx.execute(
        sql`TRUNCATE ${schema.sessionEntries}, ${schema.agentRunCounters},
          ${schema.missedSlots}, ${schema.machineSamples} RESTART IDENTITY`,
      ),
    )
  })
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
  const all = args.includes("--all")
  const yes = args.includes("--yes")

  const live = await liveRuns(deps.db)
  if (live > 0) {
    return {
      output: `${live} run(s) are queued, running or waiting. Cancel them or stop the service, then reset.`,
      code: 1,
    }
  }

  const counts = await countRows(deps.db)
  if (!yes) {
    const scope = all
      ? "every table, including the agent store, the phone subscriptions and the schedule controls"
      : "the run history"
    return {
      output: `A reset deletes ${scope}. The history now holds:\n${report(counts)}\nRun it again with --yes to delete.`,
      code: 0,
    }
  }

  if (all) {
    if (await serviceIsUp(deps.db)) {
      return {
        output:
          "The service is running. Stop it first, because --all also deletes the job queue.",
        code: 1,
      }
    }
    const applied = await resetAll(deps.db, deps.databaseUrl)
    return {
      output: `Deleted every table and applied ${applied.length} migrations. Start the service again.`,
      code: 0,
    }
  }
  await resetHistory(deps.db)
  return {
    output: `Deleted the run history:\n${report(counts)}\nThe next run of each agent is #1.`,
    code: 0,
  }
}
