// The commands that a thread sends, and the messages that are on their way.
//
// A message goes through the outbox of its machine, so it can wait for a
// connection. Each other command goes from here: an answer to an approval or
// to a question, and a stop. It arrives now, or it fails and says so. Later, it
// could approve or stop something else.
import {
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
  /**
   * Drops the messages of each other machine. A new pairing has the same key,
   * and an old message would show there as sent.
   */
  keepOnly(machines: readonly string[]): void {
    const gone = [...byThread.keys()].filter(
      (key) => !machines.some((machine) => key.startsWith(`${machine}/`)),
    )
    for (const key of gone) outgoing.change(key, () => NONE)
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
