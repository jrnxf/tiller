// The mailbox of the hub (thread protocol spec 5.6). A command for a runner
// whose line is closed waits on the hub, and the hub sends it down the line
// later. This file holds the states of a command there and one pure function
// that moves a command between them. No I/O and no clock: the time that a
// command came is data in the event that stores it. The hub keeps the list in
// a table and calls `moveMailbox` for each event.
import { z } from "zod"

import {
  type Command,
  commandSchema,
  type CommandType,
  type Receipt,
  type Refusal,
  receiptSchema,
  refusalSchema,
} from "./commands"

import type { Expect, Proof } from "./schema"

/**
 * The states of a command in the mailbox.
 * - waiting: at the hub. The runner does not have it yet.
 * - sent: the hub sent it down the line. No receipt came yet.
 * - accepted: the runner took it. It leaves the mailbox.
 * - refused: the runner refused it. It stays, with its reason, until its
 *   sender removes it. A store of a new command for its runner deletes the
 *   refused commands of that runner past the newest 1,000 (hub copy spec 5.8).
 *   A refused `reminder.post` leaves the mailbox: no one reads its reason.
 * - taken_back: its sender took it back before the send. It leaves the
 *   mailbox.
 */
export const mailboxStateSchema = z.enum([
  "waiting",
  "sent",
  "accepted",
  "refused",
  "taken_back",
])
export type MailboxState =
  | "waiting"
  | "sent"
  | "accepted"
  | "refused"
  | "taken_back"

const held = {
  /** The command, as the sender made it. */
  command: commandSchema,
  /** The id of the runner that owns the thread of the command. */
  runner: z.string(),
  /** The time in milliseconds on the clock of the hub when the command came. */
  at: z.number(),
}

/**
 * A command that the mailbox holds. Only three states stay in the list. An
 * accepted command and one that its sender took back leave it.
 */
export const mailboxCommandSchema = z.discriminatedUnion("state", [
  z.looseObject({ ...held, state: z.literal("waiting") }),
  z.looseObject({ ...held, state: z.literal("sent") }),
  z.looseObject({
    ...held,
    state: z.literal("refused"),
    reason: refusalSchema,
  }),
])

type Held = { command: Command; runner: string; at: number }
export type MailboxCommand =
  | (Held & { state: "waiting" })
  | (Held & { state: "sent" })
  | (Held & { state: "refused"; reason: Refusal })

/**
 * The commands that the hub holds, in the order in which they came. The
 * order of the commands of one runner is the order of this list.
 */
export type Mailbox = readonly MailboxCommand[]

/**
 * What happens to the mailbox.
 * - store: a command came for a runner. It waits, after each command that
 *   came before it.
 * - send: the hub sent a waiting command down the line of its runner. `skip`
 *   names the command types that the runner does not know. They wait still,
 *   and hold back no later command.
 * - receipt: the runner answered a sent command.
 * - drop: the line of a runner closed. Each command of the runner that has
 *   no receipt waits again, in its place.
 * - take_back: the sender takes back a waiting command, or removes a refused
 *   one. A command that the hub has sent cannot be taken back here. The app
 *   sends a normal command for it, such as `queue.remove`. A `reminder.post`
 *   is never taken back: its line is still true when it is late
 *   (automations spec 5.6).
 * - remove: the owner removed the runner from the hub (hub copy spec 5.9).
 *   Each waiting and sent command of the runner is refused with `reason`,
 *   since it can never reach a Mac.
 */
export type MailboxEvent =
  | { type: "store"; command: Command; runner: string; at: number }
  | { type: "send"; command: string; skip?: readonly CommandType[] }
  | { type: "receipt"; receipt: Receipt }
  | { type: "drop"; runner: string }
  | { type: "take_back"; command: string }
  | { type: "remove"; runner: string; reason: Refusal }

/** The codes of the refusals of the mailbox. */
export const MAILBOX_REFUSAL = {
  /** The mailbox holds a command with this id already. */
  stored: "mailbox_stored",
  /** The mailbox does not hold the command. */
  unknown: "mailbox_unknown",
  /** The command is not the next waiting command of its runner. */
  outOfOrder: "mailbox_out_of_order",
  /** The command is in the wrong state for the event. */
  notWaiting: "mailbox_not_waiting",
  /** The hub has sent the command, so the mailbox cannot take it back. */
  sent: "mailbox_sent",
  /** The line of a reminder is never taken back. */
  kept: "mailbox_kept",
} as const

/**
 * The answer of the hub to a command that it keeps in its mailbox, because
 * the line of the runner is closed. The receipt comes later.
 */
export const heldAnswerSchema = z.looseObject({
  command: z.uuid(),
  state: z.literal("waiting"),
})
export type HeldAnswer = { command: string; state: "waiting" }

/** The answer to `POST /v1/threads/:thread/commands`: a receipt, or held. */
export const commandAnswerSchema = z.union([heldAnswerSchema, receiptSchema])
export type CommandAnswer = Receipt | HeldAnswer

/** A command that changed state, with its new state. */
export type MailboxChange = { command: string; state: MailboxState }

/**
 * The result of an event. A moved result holds the new list and each command
 * that changed. A refused result holds the list as it was.
 */
export type MailboxMove =
  | { kind: "moved"; mailbox: Mailbox; changes: readonly MailboxChange[] }
  | { kind: "refused"; mailbox: Mailbox; reason: Refusal }

/**
 * The waiting commands of a runner, in the order in which the hub sends them,
 * with no command of a type in `skip`.
 */
export function waitingFor(
  mailbox: Mailbox,
  runner: string,
  skip: readonly CommandType[] = [],
): Command[] {
  return mailbox
    .filter((held) => held.runner === runner && held.state === "waiting")
    .map((held) => held.command)
    .filter((command) => !skip.includes(command.type))
}

/**
 * The list after a refusal of the commands in `ids`. The line of a reminder
 * leaves it: its sender does not wait for an answer, so no one would read the
 * reason, and no one would remove it.
 */
function refuseIn(
  mailbox: Mailbox,
  ids: ReadonlySet<string>,
  reason: Refusal,
): MailboxMove {
  return moved(
    mailbox.flatMap((h): MailboxCommand[] => {
      if (!ids.has(h.command.id)) return [h]
      if (h.command.type === "reminder.post") return []
      return [{ ...h, state: "refused", reason }]
    }),
    [...ids].map((command) => ({ command, state: "refused" })),
  )
}

/** Moves the commands of the mailbox for one event. */
export function moveMailbox(
  mailbox: Mailbox,
  event: MailboxEvent,
): MailboxMove {
  switch (event.type) {
    case "store": {
      if (find(mailbox, event.command.id)) {
        return refused(
          mailbox,
          MAILBOX_REFUSAL.stored,
          "The mailbox holds this command already.",
        )
      }
      const held: MailboxCommand = {
        command: event.command,
        runner: event.runner,
        at: event.at,
        state: "waiting",
      }
      return moved(
        [...mailbox, held],
        [{ command: event.command.id, state: "waiting" }],
      )
    }
    case "send": {
      const held = find(mailbox, event.command)
      if (!held) return unknown(mailbox)
      if (held.state !== "waiting") {
        return refused(
          mailbox,
          MAILBOX_REFUSAL.notWaiting,
          `The command is ${held.state}, not waiting.`,
        )
      }
      if (
        waitingFor(mailbox, held.runner, event.skip)[0]?.id !== event.command
      ) {
        return refused(
          mailbox,
          MAILBOX_REFUSAL.outOfOrder,
          "A command of the runner that came before it waits still.",
        )
      }
      return moved(
        mailbox.map((h) => (h === held ? { ...h, state: "sent" } : h)),
        [{ command: event.command, state: "sent" }],
      )
    }
    case "receipt": {
      const { receipt } = event
      const held = find(mailbox, receipt.command)
      // A receipt that came again, as after a drop, finds its command gone
      // (accepted) or refused already. It changes nothing. A waiting command
      // can take a late receipt too: the runner had it before the drop, so
      // the receipt settles it and it is not sent again.
      if (!held || held.state === "refused") return moved(mailbox, [])
      if (receipt.state === "accepted") {
        return moved(
          mailbox.filter((h) => h !== held),
          [{ command: receipt.command, state: "accepted" }],
        )
      }
      return refuseIn(mailbox, new Set([receipt.command]), receipt.reason)
    }
    case "drop": {
      const changes: MailboxChange[] = []
      const next = mailbox.map((h): MailboxCommand => {
        if (h.runner !== event.runner || h.state !== "sent") return h
        changes.push({ command: h.command.id, state: "waiting" })
        return { ...h, state: "waiting" }
      })
      return moved(next, changes)
    }
    case "remove": {
      const ids = mailbox
        .filter((h) => h.runner === event.runner && h.state !== "refused")
        .map((h) => h.command.id)
      return refuseIn(mailbox, new Set(ids), event.reason)
    }
    case "take_back": {
      const held = find(mailbox, event.command)
      if (!held) return unknown(mailbox)
      if (held.state === "sent") {
        return refused(
          mailbox,
          MAILBOX_REFUSAL.sent,
          "The hub has sent this command. Send a command to undo it.",
        )
      }
      if (held.command.type === "reminder.post") {
        return refused(
          mailbox,
          MAILBOX_REFUSAL.kept,
          "The line of a reminder cannot be taken back.",
        )
      }
      return moved(
        mailbox.filter((h) => h !== held),
        [{ command: event.command, state: "taken_back" }],
      )
    }
  }
}

function find(mailbox: Mailbox, id: string): MailboxCommand | undefined {
  return mailbox.find((held) => held.command.id === id)
}

function moved(
  mailbox: Mailbox,
  changes: readonly MailboxChange[],
): MailboxMove {
  return { kind: "moved", mailbox, changes }
}

function refused(mailbox: Mailbox, code: string, message: string): MailboxMove {
  return { kind: "refused", mailbox, reason: { code, message } }
}

function unknown(mailbox: Mailbox): MailboxMove {
  return refused(
    mailbox,
    MAILBOX_REFUSAL.unknown,
    "The mailbox does not hold this command.",
  )
}

// Each line fails tsc when a type and its schema differ.
export type MailboxProofs = [
  Expect<Proof<MailboxState, typeof mailboxStateSchema>>,
  Expect<Proof<MailboxCommand, typeof mailboxCommandSchema>>,
  Expect<Proof<HeldAnswer, typeof heldAnswerSchema>>,
  Expect<Proof<CommandAnswer, typeof commandAnswerSchema>>,
]
