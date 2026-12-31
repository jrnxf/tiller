// The commands that a thread sends, and the messages that are on their way.
//
// Nothing here waits for a connection: a command arrives now, or it fails and
// says so. A message that never left goes back to the composer. One that the
// machine may have keeps its command id for the next try, because a runner
// takes each id once.
import {
  retryOutgoing,
  sendThreadCommand,
  SourceError,
  type Outgoing,
} from "@jrnxf/tiller/chat/client"
import { NotSentError } from "@shared/machine/machine-fetch"
import { useSyncExternalStore } from "react"

import type { Command, FolderBranch } from "@jrnxf/tiller/chat/protocol"

import type { OpenMachine } from "../machines/store"

/** After this time a command counts as lost, as in the web app. */
const COMMAND_LIMIT_MS = 15_000

/** Why a command did not go. `null` when the machine took it. */
export type Failure = {
  reason: string
  code: string | null
  /** It never left the phone, so the machine cannot have it. */
  isUnsent: boolean
  /** The branch of the folder now, of a new thread that did not start. */
  branch?: FolderBranch | null
} | null

export async function sendCommandTo(
  machine: OpenMachine,
  name: string,
  command: Command,
  limitMs = COMMAND_LIMIT_MS,
): Promise<Failure> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), limitMs)
  try {
    const receipt = await sendThreadCommand(
      machine.fetch,
      machine.url,
      command,
      stop.signal,
    )
    return receipt.state === "accepted"
      ? null
      : {
          reason: receipt.reason.message,
          code: receipt.reason.code,
          isUnsent: false,
          ...(receipt.reason.branch === undefined
            ? {}
            : { branch: receipt.reason.branch }),
        }
  } catch (error) {
    if (error instanceof NotSentError) {
      return {
        reason: `No connection to ${name}.`,
        code: null,
        isUnsent: true,
      }
    }
    if (error instanceof SourceError && error.status < 500) {
      return { reason: error.message, code: null, isUnsent: false }
    }
    return {
      reason: `No answer from ${name}. It may have this already. Try again: that is safe.`,
      code: NO_ANSWER,
      isUnsent: false,
    }
  } finally {
    clearTimeout(timer)
  }
}

export const NO_ANSWER = "no_answer"

/** The next try of a message. One that the machine may have keeps its id. */
export const againOf = (message: Outgoing): Outgoing =>
  message.code === NO_ANSWER
    ? { ...message, state: "sending", reason: null, code: null }
    : retryOutgoing(message)

/**
 * A message after a try that failed. Null: it never left the phone, so its
 * words can go back to the field. `before` is the message before the try. The
 * machine may have it from an earlier try, and then only its own answer, with
 * a code, says that it does not.
 */
export function refusalOf(
  before: Outgoing,
  { reason, code, isUnsent }: NonNullable<Failure>,
): Outgoing | null {
  const isUnsure = before.code === NO_ANSWER && code === null
  if (isUnsent && !isUnsure) return null
  return {
    ...before,
    state: "refused",
    reason: isUnsure
      ? `${reason} The machine may have this already. Try again: that is safe.`
      : reason,
    code: isUnsure ? NO_ANSWER : code,
  }
}

// --- The messages on their way ------------------------------------------------

const NONE: readonly Outgoing[] = []
const byThread = new Map<string, readonly Outgoing[]>()
const listeners = new Set<() => void>()

/** They live longer than the screen: a failed one is there on the way back. */
export const outgoing = {
  of: (key: string) => byThread.get(key) ?? NONE,
  change(
    key: string,
    to: (all: readonly Outgoing[]) => readonly Outgoing[],
  ): void {
    const next = to(outgoing.of(key))
    if (next.length === 0) byThread.delete(key)
    else byThread.set(key, next)
    for (const listener of listeners) listener()
  },
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useOutgoing = (key: string) =>
  useSyncExternalStore(subscribe, () => outgoing.of(key))
