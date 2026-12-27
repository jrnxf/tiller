// The delivery line of a message that this device sent through the mailbox
// of the hub (thread screens spec 5.10, issue 07). The line follows the
// command: at the hub, sent down the line, taken by the Mac (by its name
// from the hub when known), or refused.
// Only the device that sent the command knows its id, so only that device
// shows the line (spec 5.14). Pure, so `bun test` covers it.
import {
  type Command,
  mailboxCommandSchema,
  type Draft,
  type MailboxCommand,
  type QueuedDraft,
  REFUSAL,
  type Refusal,
} from "../protocol"
import { outgoingLanded, type Outgoing } from "./composer"
import { deviceOf, fromLine, noticeFromOf, type NoticeFrom } from "./sender"

import type { SessionInfo } from "../protocol"
import type { ThreadEntry } from "./thread-log"

/**
 * A `message.send` that this device sent to the hub, as it keeps it in
 * local storage, so the line survives a reload.
 */
export type SentCommand = {
  /** The command id: the mailbox lists the command by it. */
  command: string
  /** The draft id: the `user.message` and the queue name the draft by it. */
  draft: string
  /**
   * The mailbox of a `session` frame has listed the command. One that was
   * never listed waits still: the hub answered the send with `waiting`, and
   * no frame shows it yet. A listed command that then leaves the mailbox
   * was accepted or taken back: `handed` and the line of the runner tell
   * which (`deliveryOf`).
   */
  listed: boolean
  /**
   * A frame listed the command as sent or refused, or the hub refused a
   * take back as sent. It only goes up: each tab of the device writes it,
   * and a tab whose stream is behind must not clear it. A tab that sees the
   * command waiting again after it saw it sent keeps that in the tab
   * (`DeliveryInput.waitingAgain`).
   */
  handed?: boolean
  /**
   * When a `session` frame first listed the draft in `queued`, for the
   * time of a message that the queue took. Unset until then.
   */
  queuedAt?: number
}

/**
 * The line under the message.
 * - waiting: at the hub, since `since` (ms on the clock of this device, null
 *   when no frame lists it yet). "Take back" sends the `DELETE` of the
 *   mailbox.
 * - sent: the hub sent it, or the runner accepted it. No "Take back": the
 *   hub refuses to take back a command that it sent (`mailbox_sent`).
 * - taken: in the queue or in the conversation, with the time.
 * - refused: the runner refused it, or the hub did for a runner that the
 *   owner removed ("The Mac was removed from the hub"). "Remove" sends the
 *   `DELETE` too.
 * - taken_back: another device of the owner took it back from the hub.
 *   The page that sent it still holds the draft, to send again or to edit.
 */
export type Delivery =
  | { kind: "waiting"; text: string; since: number | null }
  | { kind: "sent"; text: string }
  | { kind: "taken"; text: string; at: number | null }
  | { kind: "refused"; text: string; reason: Refusal }
  | { kind: "taken_back"; text: string }

/**
 * The name of the runner in the line when the hub gives none (hub copy spec
 * 5.12): "the Mac", as the place pill says.
 */
const MAC = "the Mac"

/**
 * The name of a runner as the hub gives it (`owner.name`), trimmed. Null
 * for none or a blank name, so the line says "the Mac" and never
 * "Waiting for ".
 */
function ownerNameOf(owner: unknown): string | null {
  if (typeof owner !== "object" || owner === null) return null
  const name = (owner as { name?: unknown }).name
  if (typeof name !== "string") return null
  const trimmed = name.trim()
  return trimmed === "" ? null : trimmed
}

/**
 * The name of the runner of a thread, from `owner.name` of a `session` frame
 * of a hub (hub copy spec 5.12), such as "Studio Mac". Null for a runner,
 * which leaves the owner out, or a hub that gives no name.
 */
export function runnerNameOf(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null
  return ownerNameOf((state as { owner?: unknown }).owner)
}

/** The line of a message that another device took back from the hub. */
export const TAKEN_BACK = "Taken back on another device"

export type DeliveryInput = {
  /** The `mailbox` of the latest `session` frame. */
  mailbox: readonly MailboxCommand[]
  /** The `queued` of the latest `session` frame. */
  queued: readonly QueuedDraft[]
  entries: readonly ThreadEntry[]
  /**
   * The name of the runner (`runnerNameOf`): "Waiting for Studio Mac". Null
   * or unset for "the Mac".
   */
  name?: string | null
  /**
   * The clock of the hub minus the clock of this device, in ms, for the
   * age of a waiting command. 0 when unknown.
   */
  clockOffsetMs?: number
  /**
   * Whether the line of the runner to the hub is open in the latest frame
   * (`owner.open`, `lineOpenOf`). Null or unset when the frame does not say,
   * or when no frame came yet.
   */
  lineOpen?: boolean | null
  /**
   * The commands that this device takes back now, until each `DELETE`
   * answers. The hub wakes the streams before it answers, so the frame
   * without the command can come first: it still waits, as no other device
   * took it.
   */
  takingBack?: ReadonlySet<string>
  /**
   * The commands that this tab saw sent or refused and then waiting again:
   * the line dropped, and the hub put them back, so another device can take
   * them back now. The tab keeps them, not local storage, so two tabs with
   * frames of different ages do not undo each other's writes.
   */
  waitingAgain?: ReadonlySet<string>
  /**
   * The reason of each command that a frame of this tab listed as refused.
   * A Remove keeps the refused line until its `DELETE` answers.
   */
  refusedBefore?: ReadonlyMap<string, Refusal>
  /**
   * The latest frame names a copy entry that the log does not hold yet
   * (`copyBehindOf`). On a resume the hub sends the state before the
   * entries, so a message that the Mac took can be gone from the mailbox
   * while its `user.message` is still on its way.
   */
  behind?: boolean
}

/**
 * `owner.open` of a `session` frame of a hub, or null: a runner leaves the
 * owner out, and an empty log (a stream `reset`) has no state.
 */
export function lineOpenOf(state: unknown): boolean | null {
  if (typeof state !== "object" || state === null) return null
  const owner = (state as { owner?: unknown }).owner
  if (typeof owner !== "object" || owner === null) return null
  const open = (owner as { open?: unknown }).open
  return typeof open === "boolean" ? open : null
}

/**
 * Whether the `copy` mark of a `session` frame of a hub names an entry past
 * the last one of the log: the entries up to it are still on their way.
 * False for a runner, which leaves the mark out.
 */
export function copyBehindOf(
  state: unknown,
  entries: readonly ThreadEntry[],
): boolean {
  if (typeof state !== "object" || state === null) return false
  const copy = (state as { copy?: unknown }).copy
  if (typeof copy !== "object" || copy === null) return false
  const seq = (copy as { seq?: unknown }).seq
  if (typeof seq !== "number") return false
  return seq > (entries.at(-1)?.seq ?? 0)
}

/**
 * The commands that are waiting again after they were sent or refused (the
 * line dropped, and the hub put them back), from the last set, the states
 * of the frame before (empty on a new mount) and the states of this frame.
 * A command that the frame before did not list counts as sent when the
 * store marks it handed: the page opened, or came back to the thread, after
 * the drop. Returns `all` itself when nothing changed, so a frame with the
 * same states does not render again.
 */
export function waitingAgainOf(
  all: ReadonlySet<string>,
  before: ReadonlyMap<string, MailboxCommand["state"]>,
  now: ReadonlyMap<string, MailboxCommand["state"]>,
  sent: readonly SentCommand[],
): ReadonlySet<string> {
  const next = new Set(all)
  for (const [id, state] of now) {
    const was =
      before.get(id) ??
      (sent.some((s) => s.command === id && s.handed === true)
        ? "sent"
        : undefined)
    if (state !== "waiting") next.delete(id)
    else if (was !== undefined && was !== "waiting") next.add(id)
  }
  const same = next.size === all.size && [...next].every((id) => all.has(id))
  return same ? all : next
}

/** The `user.message` of a draft, by its draft id. */
function messageOf(
  entries: readonly ThreadEntry[],
  draft: string,
): ThreadEntry | undefined {
  return entries.find(
    ({ event }) =>
      event.type === "user.message" &&
      (event as { draftId?: unknown }).draftId === draft,
  )
}

/** The delivery line of a command that this device sent. */
export function deliveryOf(sent: SentCommand, input: DeliveryInput): Delivery {
  const mac = input.name ?? MAC
  const message = messageOf(input.entries, sent.draft)
  if (message !== undefined) {
    return { kind: "taken", text: `Taken by ${mac}`, at: message.at }
  }
  if (input.queued.some((q) => q.draftId === sent.draft)) {
    return {
      kind: "taken",
      text: `Taken by ${mac}`,
      at: sent.queuedAt ?? null,
    }
  }
  const held = input.mailbox.find((m) => m.command.id === sent.command)
  if (held === undefined) {
    // Never listed: the hub holds it, and no frame shows it yet.
    if (!sent.listed) {
      return { kind: "waiting", text: `Waiting for ${mac}`, since: null }
    }
    // This device takes it back now: the frame without it can come before
    // the `DELETE` answers, on an open line or a closed one. A Remove of a
    // refused command keeps its refused line.
    if (input.takingBack?.has(sent.command) === true) {
      const reason = input.refusedBefore?.get(sent.command)
      return reason === undefined
        ? { kind: "waiting", text: `Waiting for ${mac}`, since: null }
        : refusedOf(reason, mac)
    }
    const handed =
      sent.handed === true && input.waitingAgain?.has(sent.command) !== true
    // Last listed as waiting, and gone while the line of the runner is
    // closed: the hub sends a command only on an open line, so it cannot
    // have reached the Mac. Another device took it back.
    // - The entries of the frame must be in first: on a resume the state
    //   comes before them, and the `user.message` can still be on its way.
    //   Until then the line still waits.
    // - On an open line the hub can have sent it, and the frame that showed
    //   it sent can have gone by (frames fold): the line stays "Sent" until
    //   the message lands. So a take back that this device sees only with
    //   the line open (held for backpressure, or a resume after the Mac
    //   woke) leaves "Sent to the Mac" for good, until a reload. A
    //   tombstone of the hub would close it (hub copy issue 22).
    if (!handed && input.lineOpen === false) {
      return input.behind === true
        ? { kind: "waiting", text: `Waiting for ${mac}`, since: null }
        : { kind: "taken_back", text: TAKEN_BACK }
    }
    // Sent and gone: the runner accepted it, and the line stays "Sent" until
    // the queue or the conversation shows it. A refused command that the
    // hub deleted past the newest 1,000 refused commands of its runner (hub
    // copy spec 5.8) shows "Sent" too: this device cannot tell it from an
    // accepted one.
    return { kind: "sent", text: `Sent to ${mac}` }
  }
  switch (held.state) {
    case "waiting":
      return {
        kind: "waiting",
        text: `Waiting for ${mac}`,
        since: held.at - (input.clockOffsetMs ?? 0),
      }
    case "sent":
      return { kind: "sent", text: `Sent to ${mac}` }
    case "refused":
      return refusedOf(held.reason, mac)
  }
}

function refusedOf(reason: Refusal, mac: string): Delivery {
  // Only the fallback starts with a small letter: a real name keeps its
  // case ("mac-gaps").
  const subject = mac === MAC ? "The Mac" : mac
  // The hub refused it for the runner (hub copy spec 5.9): the line says so
  // in place of the delivery line.
  if (reason.code === REFUSAL.runnerRemoved) {
    return {
      kind: "refused",
      text: `${subject} was removed from the hub`,
      reason,
    }
  }
  return {
    kind: "refused",
    text: `${subject} refused it: ${reason.message}`,
    reason,
  }
}

/**
 * The `mailbox` of a `session` frame: a hub adds it to the state (protocol
 * 5.3). A runner leaves it out, and an entry that does not parse is left
 * out too.
 */
export function mailboxOf(state: unknown): MailboxCommand[] {
  if (typeof state !== "object" || state === null) return []
  const list = (state as { mailbox?: unknown }).mailbox
  if (!Array.isArray(list)) return []
  return list.flatMap((item) => {
    const parsed = mailboxCommandSchema.safeParse(item)
    return parsed.success ? [parsed.data as MailboxCommand] : []
  })
}

/**
 * A message that waits in the mailbox and that this device did not send (hub
 * copy spec 5.8): this device shows it as pending, with "Take back".
 */
export type WaitingMessage = {
  /** The command id, for the `DELETE` of the mailbox. */
  command: string
  draft: Draft
  /**
   * "From your phone", or null when no device of the owner sent it: see
   * `notice`.
   */
  from: string | null
  /**
   * The sender when it is not the owner, such as an automation of the hub
   * (automations spec 5.4). The message then shows as a notice.
   */
  notice: NoticeFrom | null
  delivery: Extract<Delivery, { kind: "waiting" }>
}

/**
 * The message that a command of the mailbox carries, or null. The first
 * message of a thread waits in its `thread.create`, and shows as any other.
 */
export function heldMessageOf(command: Command): Outgoing["command"] | null {
  if (command.type === "message.send") return command
  if (command.type !== "thread.create") return null
  const { id, thread, message, from } = command
  return {
    type: "message.send",
    id,
    thread,
    draft: message,
    how: "auto",
    ...(from === undefined ? {} : { from }),
  }
}

/**
 * The waiting messages of the mailbox that no command of this device sent,
 * in the order of the mailbox. `own` holds the command ids of this device:
 * the kept ones, and the ones on their way. The hub lists a command before
 * it answers the POST of its sender, so the kept ones alone show a message
 * of this device twice. A sent or refused command is the Mac's or
 * its sender's to settle, so it shows none.
 */
export function othersWaiting(
  mailbox: readonly MailboxCommand[],
  own: ReadonlySet<string>,
  clockOffsetMs = 0,
  name: string | null = null,
): WaitingMessage[] {
  return mailbox.flatMap((held) => {
    const command = heldMessageOf(held.command)
    if (held.state !== "waiting" || command === null) return []
    if (own.has(command.id)) return []
    const device = deviceOf(command)
    return [
      {
        command: command.id,
        draft: command.draft,
        from: device === null ? null : fromLine(device),
        notice: noticeFromOf(command),
        delivery: {
          kind: "waiting",
          text: `Waiting for ${name ?? MAC}`,
          since: held.at - clockOffsetMs,
        },
      },
    ]
  })
}

/**
 * The messages of this device that the mailbox lists and that the list of
 * messages on their way lacks: after a reload, they show again as on their
 * way. A message that the stream returned already is left out, though a
 * frame can still list it (the copy of the runner can reach the hub before
 * the receipt deletes the row): it is not on its way.
 */
export function restoredOutgoing(
  mailbox: readonly MailboxCommand[],
  ownCommands: ReadonlySet<string>,
  outgoing: readonly Outgoing[],
  entries: readonly ThreadEntry[],
  state: SessionInfo | null,
): Outgoing[] {
  return mailbox.flatMap((m) => {
    const command = heldMessageOf(m.command)
    if (command === null || !ownCommands.has(command.id)) return []
    if (
      outgoing.some(
        (o) =>
          o.command.id === command.id ||
          o.command.draft.id === command.draft.id,
      )
    ) {
      return []
    }
    const restored: Outgoing = { command, state: "held", reason: null }
    return outgoingLanded(restored, entries, state) ? [] : [restored]
  })
}
