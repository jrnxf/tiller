// A row of the table `runs`. No code writes the table after the removal of the
// agents in code, and four tables that stay still point at it until it goes
// (docs/specs/remove-agents-in-code, issue 17).

import { randomUUID } from "node:crypto"

/** A `Db`, or the client of an open transaction. */
type Target = { query: (text: string, values?: unknown[]) => Promise<unknown> }

/** Inserts one run and returns its id. */
export async function insertRunRow(
  target: Target,
  row: {
    agentId: string
    trigger?: "manual" | "schedule" | "webhook" | "reminder"
    detail?: Record<string, unknown>
    state?: "queued" | "succeeded"
  },
): Promise<string> {
  const id = randomUUID()
  await target.query(
    `INSERT INTO runs
       (id, chain, agent_id, number, state, trigger_kind, trigger_detail, title, pool)
     SELECT $1, $1, $2, count(*) + 1, $3, $4, $5, 'Run', 'api'
     FROM runs WHERE agent_id = $2`,
    [
      id,
      row.agentId,
      row.state ?? "queued",
      row.trigger ?? "manual",
      row.detail === undefined ? null : JSON.stringify(row.detail),
    ],
  )
  return id
}
