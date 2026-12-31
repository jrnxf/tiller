// A new thread that its machine just made, before its screen opens.
import {
  heldMessageOf,
  primeThreadLog,
  type ThreadCreate,
} from "@jrnxf/tiller/chat/client"

import { readsOf } from "../machines/client"
import { draftKey } from "../thread/drafts"
import { outgoing } from "../thread/send"
import { primedLogs } from "../thread/view"

import type { OpenMachine } from "../machines/store"

/**
 * The thread opens with its first lines. When they take longer than this, it
 * opens with the message alone.
 */
const PRIME_MS = 1500

/** Resolves when the screen can open with the message in its place. */
export async function readyStarted(
  machine: OpenMachine,
  command: ThreadCreate,
  isWanted: () => boolean,
): Promise<void> {
  const { thread } = command
  const message = heldMessageOf(command)
  if (message !== null) {
    outgoing.change(draftKey(machine.key, thread), () => [
      { command: message, state: "accepted", reason: null, place: "turn" },
    ])
  }
  if (!isWanted()) return
  const log = await primeThreadLog(readsOf(machine).thread(thread), PRIME_MS)
  if (isWanted()) primedLogs.give(machine.key, thread, { log, message })
}
