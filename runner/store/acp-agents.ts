// The rows of the ACP agents of the owner (more drivers issue 11, spec 5.10)
// and the receipts of the commands of the runner itself. runner/providers
// owns the check of each agent. This file reads and writes only the two
// tables.
import { asc, eq } from "drizzle-orm"

import { run } from "./run"
import { acpAgents, runnerReceipts } from "./schema"

import type { Receipt } from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** One choice of the last session of an agent: a mode or a model. */
export type AgentChoice = { value: string; label: string }

/** One agent, as its row holds it. */
export type AcpAgentRow = {
  id: string
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  addedAt: number
  /** The lists of the last session, or null before one. */
  modes: AgentChoice[] | null
  models: AgentChoice[] | null
}

export type NewAcpAgentRow = Omit<AcpAgentRow, "modes" | "models">

/** A receipt of a runner command, with the digest of its command. */
export type RunnerReceipt = { digest: string; receipt: Receipt }

export type AcpAgentRows = {
  /** The key of the HMAC digest of each receipt (`./receipt-key.ts`). */
  readonly receiptKey: Uint8Array
  /** Each agent, the oldest first. */
  list(): AcpAgentRow[]
  get(id: string): AcpAgentRow | null
  /** Writes the agent and the receipt of its add in one transaction. */
  add(row: NewAcpAgentRow, receipt: RunnerReceipt): void
  /**
   * Removes the agent and writes the receipt of the remove in one
   * transaction, then moves the WAL into the database and empties it, so no
   * file keeps the old row. False when no agent has the id: nothing was
   * written.
   */
  remove(id: string, receipt: RunnerReceipt): boolean
  /** Writes the receipt of a command that changed nothing. */
  keepReceipt(receipt: RunnerReceipt): void
  /** The receipt of a runner command, or null when it has none. */
  receipt(command: string): RunnerReceipt | null
  /** Keeps the lists of the last session of an agent. */
  saveLists(
    id: string,
    lists: { modes: AgentChoice[]; models: AgentChoice[] },
  ): void
}

function choices(text: string | null): AgentChoice[] | null {
  return text === null ? null : (JSON.parse(text) as AgentChoice[])
}

function rowOf(row: typeof acpAgents.$inferSelect): AcpAgentRow {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    args: JSON.parse(row.args) as string[],
    env: JSON.parse(row.env) as Record<string, string>,
    addedAt: row.addedAt,
    modes: choices(row.modes),
    models: choices(row.models),
  }
}

function receiptRow(receipt: RunnerReceipt) {
  return {
    command: receipt.receipt.command,
    digest: receipt.digest,
    receipt: JSON.stringify(receipt.receipt),
  }
}

export type AcpAgentRowsOptions = {
  receiptKey: Uint8Array
  /**
   * Runs `PRAGMA wal_checkpoint(TRUNCATE)`. With `secure_delete` on, the
   * delete zeroes the row in its page, but the WAL keeps the frame of the
   * insert until a checkpoint.
   */
  checkpoint: () => void
}

export function acpAgentRows(
  orm: BunSQLiteDatabase,
  options: AcpAgentRowsOptions,
): AcpAgentRows {
  return {
    receiptKey: options.receiptKey,

    list() {
      const rows = run(() =>
        orm.select().from(acpAgents).orderBy(asc(acpAgents.addedAt)).all(),
      )
      return rows.map(rowOf)
    },

    get(id) {
      const row = run(() =>
        orm.select().from(acpAgents).where(eq(acpAgents.id, id)).get(),
      )
      return row === undefined ? null : rowOf(row)
    },

    add(row, receipt) {
      orm.transaction(
        (tx) => {
          run(() =>
            tx
              .insert(acpAgents)
              .values({
                id: row.id,
                name: row.name,
                command: row.command,
                args: JSON.stringify(row.args),
                env: JSON.stringify(row.env),
                addedAt: row.addedAt,
              })
              .run(),
          )
          run(() => tx.insert(runnerReceipts).values(receiptRow(receipt)).run())
        },
        { behavior: "immediate" },
      )
    },

    remove(id, receipt) {
      const removed = orm.transaction(
        (tx) => {
          const gone = run(() =>
            tx
              .delete(acpAgents)
              .where(eq(acpAgents.id, id))
              .returning({ id: acpAgents.id })
              .all(),
          )
          if (gone.length === 0) return false
          run(() => tx.insert(runnerReceipts).values(receiptRow(receipt)).run())
          return true
        },
        { behavior: "immediate" },
      )
      if (removed) options.checkpoint()
      return removed
    },

    keepReceipt(receipt) {
      run(() =>
        orm
          .insert(runnerReceipts)
          .values(receiptRow(receipt))
          .onConflictDoNothing()
          .run(),
      )
    },

    receipt(command) {
      const row = run(() =>
        orm
          .select()
          .from(runnerReceipts)
          .where(eq(runnerReceipts.command, command))
          .get(),
      )
      return row === undefined
        ? null
        : { digest: row.digest, receipt: JSON.parse(row.receipt) as Receipt }
    },

    saveLists(id, lists) {
      run(() =>
        orm
          .update(acpAgents)
          .set({
            modes: JSON.stringify(lists.modes),
            models: JSON.stringify(lists.models),
          })
          .where(eq(acpAgents.id, id))
          .run(),
      )
    },
  }
}
