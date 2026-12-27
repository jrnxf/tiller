// The changes of the ticket loop across processes (ticket loop spec 5.1).
// Each write of a list, a claim or a card sends one Postgres NOTIFY in its
// own transaction, so the note goes out on the commit and never on a
// rollback. The CLI writes in its own process, so an in-process event alone
// would never reach the service. The service listens on one connection and
// hands each note to the live stream of /api/events.

import { sql } from "drizzle-orm"

import { listenChannel, type ChannelListener } from "./listen"
import { run } from "./pool"
import { ormOf } from "./transaction"

import type { PoolClient } from "pg"

import type { TicketChangeKind } from "../tickets/changes"

const CHANNEL = "agents_ticket_changes"
const kinds: readonly TicketChangeKind[] = ["list", "claim", "card"]

/** Sends one change in the transaction of `client`. */
export async function notifyTicketChangeIn(
  client: PoolClient,
  kind: TicketChangeKind,
): Promise<void> {
  await run(ormOf(client).execute(sql`SELECT pg_notify(${CHANNEL}, ${kind})`))
}

export type TicketChangeListener = ChannelListener

/**
 * Listens to the changes of every process. A lost connection comes back after
 * `retryMs`. The notes sent while it was gone are lost, so a reconnect tells
 * `onChange` of a "list" change and the console reads all the tickets again.
 */
export function listenTicketChanges(
  databaseUrl: string,
  onChange: (kind: TicketChangeKind) => void,
  options: { retryMs?: number; log?: (message: string) => void } = {},
): TicketChangeListener {
  return listenChannel(databaseUrl, {
    channel: CHANNEL,
    applicationName: "agents-ticket-changes",
    label: "ticket change",
    onNote: (payload) => {
      const kind = kinds.find((k) => k === payload)
      if (kind) onChange(kind)
    },
    // A reader reads the list when it starts, so only a reconnect does.
    onConnect: (first) => {
      if (!first) onChange("list")
    },
    ...options,
  })
}
