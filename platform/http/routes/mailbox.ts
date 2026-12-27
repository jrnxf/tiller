// The command routes of the hub (hub copy spec 5.8, issue 07). A device
// sends a command of a thread to the hub, and the hub keeps it in the
// mailbox until the runner of the thread takes it.
//
// - `POST /v1/threads/:thread/commands` stores the command, then sends it
//   down the line when the line is open, and waits up to 5s for the
//   receipt. The hub writes `from` from the credential of the request, so a
//   client cannot claim another device (the owner's pick 6.1.4).
// - `DELETE /v1/threads/:thread/mailbox/:command` takes back a command that
//   the hub has not sent.
//
// The guard lets only a device credential reach these paths: they have no
// runner mark and take no token. Each device is the owner's (one owner holds
// the hub), so any signed-in device may send to any thread and take back any
// command, as the spec says. Comparable products: Happy stores the message
// on its server and the machine reads from its last `seq`. T3 Code keeps a
// durable outbox with retries. Happy writes `sentFrom` on each message, and
// Paseo keeps the author in its queue rows (spec 2.5).

import {
  type Command,
  commandErrorMessage,
  commandSchema,
  type DeviceFrom,
  MAILBOX_REFUSAL,
  type Receipt,
  refuseServiceCommand,
  refuseUnknownCommand,
} from "@jrnxf/tiller/chat/protocol"

import { readDevice } from "../../db/access"
import { readCopyRow } from "../../db/copy-reads"
import { readRunnerRemoval, RUNNER_REMOVED } from "../../db/hub-line"
import { MAILBOX_FULL, readHeldCreate } from "../../db/mailbox"
import { createWake } from "../../hub/bus"
import {
  COMMAND_BODY_MAX_BYTES,
  RECEIPT_WAIT_MS,
  withFrom,
} from "../../hub/mailbox"
import { readBody, uuidPattern } from "../request"
import { HttpError, type Route, type RouteContext } from "../router"
import {
  noStoreHeaders,
  problem,
  threadUnknown,
  versionRefusal,
} from "./threads"

import type { Db } from "../../db/pool"
import type { LineServer } from "../../hub/line"

/**
 * The most requests of one credential that wait for a receipt at once.
 * One more stores its command and answers `waiting` at once, as the copy
 * streams stop at 32 for each credential (spec 5.7).
 */
export const RECEIPT_WAITS_MAX = 32

/**
 * The longest wait for the copy of a new thread after its receipt. The
 * runner sends the copy right after the receipt, on the same line.
 */
const COPY_WAIT_MS = 5_000

/** The longest device name that the hub writes in `from`. */
const DEVICE_NAME_MAX = 100

const answer = (body: unknown) =>
  Response.json(body, { headers: noStoreHeaders })
const held = (command: string) => answer({ command, state: "waiting" })

/** The device credential of the request, or the answer that refuses it. */
function deviceOf(context: RouteContext): string | Response {
  const { credential } = context
  if (credential === null || credential.kind !== "device") {
    return problem(
      403,
      "credential_kind",
      "This path takes a device credential.",
    )
  }
  return credential.id
}

export function mailboxRoutes(deps: { db: Db; line: LineServer }): Route[] {
  const { db, line } = deps
  const { mailbox } = line
  /** The requests of each credential that wait for a receipt. */
  const waiting = new Map<string, number>()

  /**
   * The runner of the thread of a command: the runner that a
   * `thread.create` names, else the runner of the copy of the thread, else
   * the runner of a `thread.create` of the thread that waits in the mailbox.
   */
  async function runnerOf(command: Command): Promise<string | null> {
    if (command.type === "thread.create") return command.runner
    const copy = await readCopyRow(db, command.thread)
    if (copy !== null) {
      return copy.copy.goneAt === null ? copy.copy.runnerId : null
    }
    return (await readHeldCreate(db, command.thread))?.runner ?? null
  }

  /**
   * Waits for the copy of a thread that its runner just made. The app opens
   * the thread at the receipt, and a read before the copy finds no thread.
   */
  async function copyOf(thread: string, signal: AbortSignal): Promise<void> {
    const wake = createWake()
    const off = line.bus.onThread(thread, () => wake.wake())
    const endsAt = Date.now() + COPY_WAIT_MS
    try {
      while (!signal.aborted && (await readCopyRow(db, thread)) === null) {
        const left = endsAt - Date.now()
        if (left <= 0 || !(await wake.wait(left, signal))) return
      }
    } finally {
      off()
    }
  }

  /** Waits for the receipt, within the wait limit of the credential. */
  async function receiptOf(
    device: string,
    runner: string,
    command: Command,
    signal: AbortSignal,
  ): Promise<Response> {
    const { id } = command
    // A closed line sends nothing now: the command waits for the next line.
    if (!line.isReady(runner)) return held(id)
    const count = waiting.get(device) ?? 0
    if (count >= RECEIPT_WAITS_MAX) {
      mailbox.kick(runner)
      return held(id)
    }
    waiting.set(device, count + 1)
    try {
      // The wait starts before the send, so no receipt comes before it.
      const receipt = mailbox.wait(id, RECEIPT_WAIT_MS)
      mailbox.kick(runner)
      const got = await receipt
      if (got === null) return held(id)
      if (command.type === "thread.create" && got.state === "accepted") {
        await copyOf(command.thread, signal)
      }
      return answer(got)
    } finally {
      const left = (waiting.get(device) ?? 1) - 1
      if (left > 0) waiting.set(device, left)
      else waiting.delete(device)
    }
  }

  /**
   * A command whose id the mailbox holds already. The same body is a repeat,
   * as after a drop: it waits as the first one does, or gets the refusal
   * that the runner gave. Another body gets `id_reused`.
   */
  async function repeat(
    device: string,
    command: Command,
    signal: AbortSignal,
  ): Promise<Response> {
    const again = await mailbox.repeat(command)
    // The runner took it between the store and this read.
    if (again.kind === "gone") return held(command.id)
    if (again.kind === "refused") {
      const refused: Receipt = {
        command: command.id,
        state: "refused",
        reason: again.reason,
      }
      return answer(refused)
    }
    return receiptOf(device, again.runner, command, signal)
  }

  async function post(context: RouteContext): Promise<Response> {
    const refused = versionRefusal(context)
    if (refused !== null) return refused
    const device = deviceOf(context)
    if (device instanceof Response) return device
    const thread = context.params.thread ?? ""
    if (!uuidPattern.test(thread)) return threadUnknown()
    let body: unknown
    try {
      body = await readBody(context.request, COMMAND_BODY_MAX_BYTES)
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) {
        return problem(400, "body_invalid", "The body is not JSON.")
      }
      if (error instanceof HttpError && error.status === 413) {
        return problem(413, "payload_too_large", error.message)
      }
      throw error
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return problem(400, "body_invalid", "The body is not a JSON object.")
    }
    // The hub writes `from`. A `from` of the client is dropped.
    const bare = Object.fromEntries(
      Object.entries(body).filter(([key]) => key !== "from"),
    )
    if (bare.thread !== thread) {
      return problem(
        400,
        "thread_mismatch",
        "The thread of the body is not the thread of the path.",
      )
    }
    const unknown = refuseUnknownCommand(bare)
    if (unknown !== null) return answer(unknown)
    const parsed = commandSchema.safeParse(bare)
    if (!parsed.success) {
      return problem(
        400,
        "command_invalid",
        commandErrorMessage(bare, parsed.error),
      )
    }
    const ofService = refuseServiceCommand(parsed.data)
    if (ofService !== null) {
      return problem(403, ofService.code, ofService.message)
    }
    // A copy that is gone, or a copy on another runner, holds the id of the
    // thread already. A live copy on the same runner does not refuse here:
    // the app sends a `thread.create` again with the same ids after a lost
    // answer, and the runner gives its kept receipt (protocol rule 6). The
    // code is the one that the runner gives (`HOST_REFUSAL` of
    // runner/thread/host.ts).
    if (parsed.data.type === "thread.create") {
      const copy = await readCopyRow(db, thread)
      if (
        copy !== null &&
        (copy.copy.goneAt !== null || copy.copy.runnerId !== parsed.data.runner)
      ) {
        return problem(
          409,
          "thread_exists",
          "The hub holds this thread on another Mac, or held it once.",
        )
      }
    }
    const runner = await runnerOf(parsed.data)
    if (runner === null) return threadUnknown()
    const removal = await readRunnerRemoval(db, runner)
    if (removal === null) return threadUnknown()
    if (removal.removed) {
      return problem(409, RUNNER_REMOVED.code, RUNNER_REMOVED.message)
    }
    const row = await readDevice(db, device)
    if (row === null) {
      return problem(401, "signin_required", "Sign in again.")
    }
    const from: DeviceFrom = {
      kind: "device",
      device,
      name: Array.from(row.name).slice(0, DEVICE_NAME_MAX).join(""),
      client: row.client,
    }
    // Only the commands whose schema has `from` get it. The runner takes the
    // `device` kind as the owner (runner/watch/watch.ts, runner/queue).
    const command: Command = withFrom(parsed.data, from)
    const stored = await mailbox.store({
      command,
      runner,
      device,
      at: Date.now(),
    })
    if (stored.kind === "refused") {
      switch (stored.reason.code) {
        case MAILBOX_REFUSAL.stored:
          return repeat(device, command, context.request.signal)
        case MAILBOX_FULL:
          return problem(429, MAILBOX_FULL, stored.reason.message)
        default:
          return problem(409, stored.reason.code, stored.reason.message)
      }
    }
    return receiptOf(device, runner, command, context.request.signal)
  }

  async function takeBack(context: RouteContext): Promise<Response> {
    const refused = versionRefusal(context)
    if (refused !== null) return refused
    const device = deviceOf(context)
    if (device instanceof Response) return device
    const thread = context.params.thread ?? ""
    const command = context.params.command ?? ""
    if (!uuidPattern.test(thread) || !uuidPattern.test(command)) {
      return problem(
        404,
        MAILBOX_REFUSAL.unknown,
        "The mailbox does not hold this command.",
      )
    }
    const result = await mailbox.takeBack(thread, command, "owner")
    if (result.kind === "moved") {
      return answer({ command, state: "taken_back" })
    }
    const status = result.reason.code === MAILBOX_REFUSAL.unknown ? 404 : 409
    return problem(status, result.reason.code, result.reason.message)
  }

  return [
    {
      method: "POST",
      path: "/v1/threads/:thread/commands",
      handler: post,
    },
    {
      method: "DELETE",
      path: "/v1/threads/:thread/mailbox/:command",
      handler: takeBack,
    },
  ]
}
