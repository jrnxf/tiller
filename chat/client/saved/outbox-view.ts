// The commands that wait on this device (`./outbox.ts`), as the composer of a
// thread shows them. Pure.
import { outgoingLanded, type Outgoing } from "../composer"

import type { SessionInfo } from "../../protocol"
import type { Delivery } from "../delivery"
import type { ThreadEntry } from "../thread-log"
import type { OutboxRow, OutboxSnapshot } from "./outbox"

type SentMessage = Outgoing["command"]

/** The message of a row, or null for another command. */
function messageOf({ body }: OutboxRow): SentMessage | null {
  return body.kind === "command" && body.command.type === "message.send"
    ? body.command
    : null
}

/** The row of a message, also after a retry gave it a new id. */
export function outboxRowOf(
  rows: readonly OutboxRow[],
  { command }: Outgoing,
): OutboxRow | undefined {
  return rows.find(
    (row) =>
      row.id === command.id || messageOf(row)?.draft.id === command.draft.id,
  )
}

/**
 * The messages on their way of a thread, with what the outbox knows of each
 * one: the messages of an earlier page or of another tab join them, and each
 * takes the state of its row. Gives `outgoing` itself when nothing changed.
 * `away`: the machine does not answer, so a message waits from its first
 * moment.
 */
export function withOutbox(
  outgoing: readonly Outgoing[],
  { rows, ended }: OutboxSnapshot,
  now: {
    thread: string
    entries: readonly ThreadEntry[]
    state: SessionInfo | null
    away: boolean
  },
): readonly Outgoing[] {
  let changed = false
  const known = outgoing.flatMap((one): Outgoing[] => {
    const row = outboxRowOf(rows, one)
    const command = row === undefined ? null : messageOf(row)
    const next = (to: Partial<Outgoing>): Outgoing[] => {
      changed = true
      return [{ ...one, ...to }]
    }
    if (row === undefined || command === null) {
      const end = ended.get(one.command.id)
      const dropped = end === "removed" || end === "taken_back"
      if (dropped && (one.state === "held" || one.state === "refused")) {
        changed = true
        return []
      }
      return one.state === "held" ? next({ state: "accepted" }) : [one]
    }
    if (one.state === "accepted") return [one]
    if (row.state === "refused") {
      return one.state === "refused" && one.command.id === row.id
        ? [one]
        : next({ command, ...refusalOf(row) })
    }
    const waits = one.state !== "sending" || now.away
    const state = waits ? "held" : "sending"
    if (one.state === state && one.command.id === row.id) return [one]
    return next({ command, state, reason: null, code: null })
  })
  const added = rows.flatMap((row): Outgoing[] => {
    const command = messageOf(row)
    if (command === null || command.thread !== now.thread) return []
    if (outgoing.some((one) => outboxRowOf([row], one))) return []
    const one: Outgoing = {
      command,
      ...(row.state === "refused"
        ? refusalOf(row)
        : { state: "held", reason: null }),
    }
    return outgoingLanded(one, now.entries, now.state) ? [] : [one]
  })
  return changed || added.length > 0 ? [...known, ...added] : outgoing
}

const refusalOf = (row: OutboxRow) =>
  ({
    state: "refused",
    reason: row.reason?.message ?? "The machine refused it.",
    code: row.reason?.code ?? null,
  }) as const

/** The app that holds the outbox, for the words about a loss. */
export type OutboxWords = {
  /** What loses a message that no storage took. */
  restart: string
  device: string
}

const PAGE: OutboxWords = {
  restart: "a reload of this page",
  device: "this browser",
}

/** For an app on a phone. */
export const APP_WORDS: OutboxWords = {
  restart: "a restart of the app",
  device: "this phone",
}

/**
 * The line under a command that waits. One that left has no "Take back": no
 * one can say that the machine does not have it.
 */
export function outboxDelivery(row: OutboxRow, machine: string): Delivery {
  const loss = lossOf(row)
  return row.starts === 0
    ? { kind: "waiting", text: `Waiting for ${machine}${loss}`, since: row.at }
    : { kind: "sent", text: `Sent to ${machine}, no answer yet${loss}` }
}

/**
 * What a line about a row that waits adds: no storage took it, or the browser
 * does not give it back now. It goes by itself after the next read.
 */
export const lossOf = (row: OutboxRow, words = PAGE) =>
  row.unsaved === true
    ? ` (${words.restart} loses it)`
    : row.unread === true
      ? ` (it goes when ${words.device} can read it again)`
      : ""

/** Why the machine refused a row, and what a reload does to it. */
export const refusalText = (
  reason: string | null,
  row?: OutboxRow,
  { restart } = PAGE,
) =>
  row?.unsaved === true
    ? `${reason ?? "The machine refused it."} ${restart.charAt(0).toUpperCase()}${restart.slice(1)} loses it.`
    : reason
