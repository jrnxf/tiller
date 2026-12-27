// The delivery of the mailbox (hub copy spec 5.8, issue 07). The routes of
// platform/http/routes/mailbox.ts store each command first (rule 4). This
// file sends the stored commands down the line of their runner, settles
// them with the receipts of that line, and puts the ones with no receipt
// back to waiting when a line closes or opens.
//
// Each runner has one chain: each send and each drop of its commands runs
// in it, one at a time and in order. So a drop never runs between the write
// of `sent` and the send of the frame, and a send pass never runs beside
// another one. A send is one transaction (waiting to sent, with the row
// lock), then the socket send of the JSON that the hub stored, never a
// rebuilt one.
//
// The three drops:
// - When the line of the runner closes, unless a newer line replaced it.
// - When a line opens, before its first send. A replaced line closes after
//   the `welcome` of the new line, so a drop at its close would undo the
//   sends of the new line. The drop at open takes back what the old line
//   sent, and the close of the old line changes nothing.
// - Once at the start of the hub: a hub that stopped left its sent rows.
//
// The service sends commands of its own too, for the runs of automations
// (automations spec 5.4): `storeFromService`, and `storeFromServiceIn` in the
// transaction of a fire. They wait in the same list, under the same order
// and cap, with no device. `pass` checks the mode of each one again before
// it goes out (automations spec 5.9).
//
// No log line holds the text of a command.

import {
  type AutomationFrom,
  canonical,
  type Command,
  type CommandType,
  commandErrorMessage,
  commandSchema,
  type DeviceFrom,
  MAILBOX_REFUSAL,
  type Receipt,
  REFUSAL,
  type Refusal,
  waitingFor,
} from "@jrnxf/tiller/chat/protocol"

import { sendRefusal } from "../automations/send-check"
import {
  lockLineCredential,
  lockRunner,
  readRunnerRemoval,
} from "../db/hub-line"
import {
  moveMailboxIn,
  moveMailboxRows,
  readHeldCommand,
  readMailbox,
  readSentRunners,
  type MailboxResult,
} from "../db/mailbox"
import { inTransaction, ormOf } from "../db/transaction"

import type { Db, Orm } from "../db/pool"
import type { CopyBus } from "./bus"
import type { CommandSend } from "./line"

/** The most commands that the mailbox holds for one runner (spec 5.8). */
export const MAILBOX_CAP = 1_000

/**
 * The commands of a runner past which the hub takes no line of a reminder.
 * These lines are never taken back, so a frequent reminder of a Mac that is
 * away for long would fill the mailbox, and the owner could send no message.
 */
export const REMINDER_CAP = MAILBOX_CAP / 2

/** How long `POST /v1/threads/:thread/commands` waits for the receipt. */
export const RECEIPT_WAIT_MS = 5_000

/**
 * The commands that a line open sends before the hub reads the next frame
 * of the line, as its `index`. The rest go on in the chain. A larger page
 * would let the receipts of the runner fill the 32 frames that a line may
 * hold, and the line would close with 1013.
 */
export const OPEN_SEND_PAGE = 16

// How long a stop of the hub waits for the chains to end.
const CLOSE_WAIT_MS = 1_000

/** What the mailbox needs of the line server. */
export type MailboxLine = {
  /** True while the runner has a welcomed line that takes a command now. */
  isReady(runner: string): boolean
  /** The command types that the runner of the line does not know. */
  unknownCommands(runner: string): readonly CommandType[]
  /** Sends one command frame down the line of the runner. */
  sendCommand(runner: string, command: Command): CommandSend
}

/**
 * The largest body of a command. A draft holds at most one entry of 64 KiB
 * (protocol 5.15) with its attachment references, so 128 KiB leaves room.
 */
export const COMMAND_BODY_MAX_BYTES = 128 * 1024

/** The runner of a command of the service never opened a line to this hub. */
export const RUNNER_UNKNOWN = "runner_unknown"

/** The command of the service fails its schema, or is too large. */
export const COMMAND_INVALID = "command_invalid"

/**
 * What became of a command that the mailbox may hold already.
 * - gone: the runner took it, or its sender took it back.
 * - held: the same command waits for its receipt.
 * - refused: the runner refused it, or its id came with another body.
 */
export type HeldRepeat =
  | { kind: "gone" }
  | { kind: "held"; runner: string }
  | { kind: "refused"; reason: Refusal }

/** A command of the service. `from` names the automation and its run. */
export type ServiceCommand = {
  command: Command
  runner: string
  from: AutomationFrom
  at: number
}

/** The answer to a command of the service. */
export type ServiceStore =
  /** The mailbox holds the command, or its runner has it already. */
  { kind: "held" } | { kind: "refused"; reason: Refusal }

/** Writes `from` on the commands whose schema has it. */
export function withFrom(
  command: Command,
  from: DeviceFrom | AutomationFrom,
): Command {
  switch (command.type) {
    case "thread.create":
    case "message.send":
    case "pr.fix":
      return { ...command, from }
    default:
      return command
  }
}

async function repeatOf(
  db: Pick<Db, "orm">,
  command: Command,
): Promise<HeldRepeat> {
  const held = await readHeldCommand(db, command.id)
  if (held === null) return { kind: "gone" }
  if (canonical(held.command) !== canonical(command)) {
    return {
      kind: "refused",
      reason: {
        code: REFUSAL.idReused,
        message: "This command id was sent before with another body.",
      },
    }
  }
  if (held.state === "refused" && held.reason !== null) {
    return { kind: "refused", reason: held.reason }
  }
  return { kind: "held", runner: held.runner }
}

const invalid = (
  message: string,
): Extract<ServiceStore, { kind: "refused" }> => ({
  kind: "refused",
  reason: { code: COMMAND_INVALID, message },
})

/**
 * Stores a command of the service with the checks of `storeFromService`. A
 * held command has the runner that holds it, and what the store moved.
 */
async function storeOfService(
  tx: Orm,
  { command, runner, from, at }: ServiceCommand,
): Promise<
  | { kind: "held"; runner: string; moved?: MailboxResult }
  | { kind: "refused"; reason: Refusal }
> {
  // The runner closes its line on a command that fails the schema, and the
  // hub sends the command again on each new line. So one bad command would
  // keep the Mac off the hub.
  const parsed = commandSchema.safeParse(withFrom(command, from))
  if (!parsed.success) {
    return invalid(commandErrorMessage(command, parsed.error))
  }
  const sent = parsed.data
  if (Buffer.byteLength(JSON.stringify(sent)) > COMMAND_BODY_MAX_BYTES) {
    return invalid(
      `The command is larger than ${COMMAND_BODY_MAX_BYTES} bytes.`,
    )
  }
  // The row of a runner comes with its first line, and it stays.
  if ((await readRunnerRemoval({ orm: tx }, runner)) === null) {
    return {
      kind: "refused",
      reason: {
        code: RUNNER_UNKNOWN,
        message: "This Mac never connected to the hub.",
      },
    }
  }
  const moved = await moveMailboxIn(
    tx,
    { type: "store", command: sent, runner, at },
    {
      cap: sent.type === "reminder.post" ? REMINDER_CAP : MAILBOX_CAP,
      keepRefused: MAILBOX_CAP,
      lock: (locked) => lockRunner(locked, runner),
    },
  )
  if (moved.kind === "moved") return { kind: "held", runner, moved }
  if (moved.reason.code !== MAILBOX_REFUSAL.stored) return moved
  const again = await repeatOf({ orm: tx }, sent)
  if (again.kind === "refused") return again
  // The first store named the runner that holds the command.
  return {
    kind: "held",
    runner: again.kind === "held" ? again.runner : runner,
  }
}

/**
 * `storeFromService` in the transaction of the caller, for the act of an
 * automation: the claim of a due time and its command commit together. It
 * sends nothing and wakes no stream. The caller publishes the thread and
 * kicks the runner after its commit (`onMailboxChange` of a fire).
 */
export async function storeFromServiceIn(
  tx: Orm,
  input: ServiceCommand,
): Promise<ServiceStore> {
  const stored = await storeOfService(tx, input)
  return stored.kind === "refused" ? stored : { kind: "held" }
}

export type HubMailbox = {
  /**
   * Stores a command as waiting, with the device that sent it, in one
   * transaction. Then it sends it when the line of the runner is ready.
   * It refuses a store past `MAILBOX_CAP` waiting and sent commands of the
   * runner. The stores of one runner run in line, under a lock of its row.
   */
  store(input: {
    command: Command
    runner: string
    device: string
    at: number
  }): Promise<MailboxResult>
  /**
   * Stores a command of the service, with no device, and sends it when the
   * line of the runner is ready. `from` names the automation and its run.
   *
   * It takes the same order, cap and lock as `store`. The same command
   * again, as after a restart of the service, is held once. A refusal has
   * the code of `store` (`mailbox_full`, `runner_removed`), the code that
   * the same command got before (from the runner, or `TAKEN_BACK`),
   * `id_reused`, `runner_unknown` or `command_invalid`.
   *
   * `readHeldCommand` of platform/db/mailbox.ts tells where the command is:
   * `waiting`, `sent`, or `refused` with its reason. Null means that the
   * runner took it, once the service has not taken it back itself.
   * `takeBack` takes it back, and removes a refused one.
   */
  storeFromService(input: ServiceCommand): Promise<ServiceStore>
  /** What became of a command whose id a store refused as held already. */
  repeat(command: Command): Promise<HeldRepeat>
  /** Sends the waiting commands of the runner, if its line is ready. */
  kick(runner: string): void
  /**
   * Waits for the receipt of a command, up to `ms`. Null when none came in
   * time, or when the hub stops.
   */
  wait(command: string, ms: number): Promise<Receipt | null>
  /**
   * Takes back a waiting or refused command of `thread`, and removes it. A
   * command of the service that the owner takes back stays, refused with
   * `TAKEN_BACK`, until the service removes it.
   */
  takeBack(
    thread: string,
    command: string,
    by: "owner" | "service",
  ): Promise<MailboxResult>
  /**
   * A line of the runner got its `welcome`: drop each sent command, then
   * send the waiting ones in order. Resolves after the first
   * `OPEN_SEND_PAGE` sends. The rest go on in the chain.
   */
  opened(runner: string): Promise<void>
  /** The line of the runner closed, and no newer line replaced it. */
  closed(runner: string): void
  /**
   * A receipt came on the line of `runner`, proved by `credential`. A
   * receipt whose credential a removal deleted first moves nothing.
   */
  receipt(
    runner: string,
    thread: string,
    receipt: Receipt,
    credential?: string,
  ): Promise<void>
  /**
   * Answers each wait of these commands, which the removal of their runner
   * refused (spec 5.9), so no POST waits for a receipt that never comes.
   */
  settleRefused(commands: readonly string[], reason: Refusal): void
  /**
   * Calls `listener` when the runner refuses a command whose POST answered
   * `waiting` already: no wait holds it, so the device learns of the refusal
   * only from a push (spec 5.11). A command of the service calls none: the
   * owner did not send it, and its sender reads the refusal from the mailbox.
   * The answer removes the listener.
   */
  onRefused(listener: (thread: string, command: string) => void): () => void
  /** Ends each wait, and waits a short time for the chains to end. */
  close(): Promise<void>
}

export type HubMailboxOptions = {
  db: Db
  line: MailboxLine
  bus: CopyBus
  log: (message: string) => void
}

export function createHubMailbox(options: HubMailboxOptions): HubMailbox {
  const { db, line, bus, log } = options
  const chains = new Map<string, Promise<void>>()
  const waits = new Map<string, Set<(receipt: Receipt | null) => void>>()
  const refusedListeners = new Set<(thread: string, command: string) => void>()
  let closing = false

  function publish(result: MailboxResult): void {
    if (result.kind !== "moved") return
    for (const thread of new Set(result.changes.map((c) => c.thread))) {
      bus.publish(thread)
    }
  }

  async function drop(runner: string): Promise<void> {
    publish(await moveMailboxRows(db, { type: "drop", runner }))
  }

  // Once at the start of the hub, before any work of a chain.
  const started = (async () => {
    for (const runner of await readSentRunners(db)) await drop(runner)
  })().catch((error: unknown) => {
    log(`the drop of the start failed: ${String(error)}`)
  })

  function enqueue(runner: string, work: () => Promise<void>): Promise<void> {
    const before = chains.get(runner) ?? started
    const next = before
      .then(() => (closing ? undefined : work()))
      .catch((error: unknown) => {
        log(`${runner}: a mailbox send failed: ${String(error)}`)
      })
    chains.set(runner, next)
    void next.then(() => {
      if (chains.get(runner) === next) chains.delete(runner)
    })
    return next
  }

  /**
   * Sends each waiting command of the runner, in order, while its line is
   * ready. A command that the runner does not know waits for the line of a
   * newer version of it. A run in a mode that is too wide now is refused.
   * `page` is called after `OPEN_SEND_PAGE` sends, or at the end.
   */
  async function pass(runner: string, page?: () => void): Promise<void> {
    let count = 0
    try {
      for (;;) {
        if (closing || !line.isReady(runner)) return
        const skip = line.unknownCommands(runner)
        const next = waitingFor(await readMailbox(db, runner), runner, skip)
        if (next.length === 0) return
        for (const command of next) {
          if (closing || !line.isReady(runner)) return
          // The owner can have narrowed the default mode while it waited.
          const reason = await sendRefusal(db, command, next)
          if (reason !== null) {
            const receipt: Receipt = {
              command: command.id,
              state: "refused",
              reason,
            }
            publish(await moveMailboxRows(db, { type: "receipt", receipt }))
            continue
          }
          const moved = await moveMailboxRows(db, {
            type: "send",
            command: command.id,
            skip,
          })
          // A take back or a receipt moved it first. The next read finds
          // the order of now.
          if (moved.kind === "refused") break
          publish(moved)
          if (line.sendCommand(runner, command) !== "sent") {
            // The frame did not go. Each sent command waits again, and the
            // runner answers a repeat with its first receipt (rule 6).
            await drop(runner)
            return
          }
          count += 1
          if (count === OPEN_SEND_PAGE) page?.()
        }
      }
    } finally {
      page?.()
    }
  }

  function settle(command: string, receipt: Receipt | null): void {
    const listeners = waits.get(command)
    if (listeners === undefined) return
    waits.delete(command)
    for (const listener of listeners) listener(receipt)
  }

  async function store(input: {
    command: Command
    runner: string
    device: string
    at: number
  }): Promise<MailboxResult> {
    const { command, runner, device, at } = input
    await started
    const result = await moveMailboxRows(
      db,
      { type: "store", command, runner, at },
      {
        device,
        cap: MAILBOX_CAP,
        lock: (tx) => lockRunner(tx, runner),
      },
    )
    publish(result)
    return result
  }

  function kick(runner: string): void {
    if (closing || !line.isReady(runner)) return
    void enqueue(runner, () => pass(runner))
  }

  return {
    store,
    async storeFromService(input) {
      await started
      const stored = await inTransaction(db, (client) =>
        storeOfService(ormOf(client), input),
      )
      if (stored.kind === "refused") return stored
      if (stored.moved !== undefined) publish(stored.moved)
      kick(stored.runner)
      return { kind: "held" }
    },
    repeat: (command) => repeatOf(db, command),
    kick,
    wait(command, ms) {
      if (closing) return Promise.resolve(null)
      return new Promise((resolve) => {
        let set = waits.get(command)
        if (set === undefined) {
          set = new Set()
          waits.set(command, set)
        }
        const listeners = set
        const done = (receipt: Receipt | null) => {
          clearTimeout(timer)
          resolve(receipt)
        }
        const timer = setTimeout(() => {
          listeners.delete(done)
          if (listeners.size === 0 && waits.get(command) === listeners) {
            waits.delete(command)
          }
          resolve(null)
        }, ms)
        listeners.add(done)
      })
    },
    settleRefused(commands, reason) {
      for (const command of commands) {
        settle(command, { command, state: "refused", reason })
      }
    },
    async takeBack(thread, command, by) {
      await started
      const result = await moveMailboxRows(
        db,
        { type: "take_back", command },
        { guard: { thread }, keepOfService: by === "owner" },
      )
      publish(result)
      return result
    },
    opened(runner) {
      const { promise, resolve } = Promise.withResolvers<void>()
      void enqueue(runner, async () => {
        await drop(runner)
        await pass(runner, resolve)
      }).finally(resolve)
      return promise
    },
    closed(runner) {
      if (closing) return
      void enqueue(runner, () => drop(runner))
    },
    async receipt(runner, thread, receipt, credential) {
      await started
      const result = await moveMailboxRows(
        db,
        { type: "receipt", receipt },
        {
          guard: { runner, thread },
          ...(credential === undefined
            ? {}
            : { lock: (tx) => lockLineCredential(tx, credential) }),
        },
      )
      publish(result)
      // A receipt of a command of another runner, or one that came again,
      // changes nothing and answers no wait.
      if (result.kind !== "moved" || result.changes.length === 0) return
      // A wait that holds the command answers its POST with the receipt.
      const answered = waits.has(receipt.command)
      settle(receipt.command, receipt)
      if (answered || receipt.state !== "refused") return
      if (result.changes.every((change) => change.device === null)) return
      for (const listener of refusedListeners) {
        try {
          listener(thread, receipt.command)
        } catch (error) {
          log(`a refused listener failed: ${String(error)}`)
        }
      }
    },
    onRefused(listener) {
      refusedListeners.add(listener)
      return () => {
        refusedListeners.delete(listener)
      }
    },
    async close() {
      closing = true
      // A Map lets its loop delete the entry that it is at.
      for (const command of waits.keys()) settle(command, null)
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled([started, ...chains.values()]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLOSE_WAIT_MS)
        }),
      ])
      clearTimeout(timer)
    },
  }
}
