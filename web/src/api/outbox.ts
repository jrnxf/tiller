// The commands that wait on this device for the machine of the page (no
// server spec 5.5). Only a page from the door of a runner has them, as the
// saved copy (`./saved-threads.ts`).
import {
  openOutbox,
  type Outbox,
  type OutboxRow,
  type OutboxSnapshot,
  type QueuedCommand,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { atDoor } from "../lib/shell"
import { requireSignin, signinGate } from "./client"
import { appThreadList, windowFetch } from "./thread-sources"
import { useThreadListValue } from "@/app/thread-list"

import type { CommandAnswer, Receipt } from "@jrnxf/tiller/chat/protocol"

/** The outbox of the machine of this page, or null for a page with none. */
export const outbox: Outbox | null = atDoor ? startOutbox() : null

function startOutbox(): Outbox {
  const box = openOutbox({
    base: window.location.origin,
    fetch: windowFetch,
    onSignedOut: requireSignin,
  })
  // A device that hears of its removal keeps no message and sends none later:
  // the next owner of the device must not find them. One that pairs again
  // before it hears of it keeps them, as it keeps the saved copy.
  signinGate.subscribe(() => void box.clear())
  return box
}

/**
 * Sends what waits, now and each time that the machine can answer again. One
 * call for the app, in its shell: the pairing page has no shell. It must ask
 * the machine for nothing, because a 401 there takes the place of the page.
 */
export function useOutboxWake(): void {
  const open = useThreadListValue(({ sources }) =>
    sources.some(({ connection }) => connection === "open"),
  )
  React.useEffect(() => {
    if (open) outbox?.wake()
  }, [open])
  React.useEffect(() => {
    const wake = () => outbox?.wake()
    wake()
    const show = () => {
      if (document.visibilityState === "visible") wake()
    }
    window.addEventListener("online", wake)
    document.addEventListener("visibilitychange", show)
    return () => {
      window.removeEventListener("online", wake)
      document.removeEventListener("visibilitychange", show)
    }
  }, [])
}

/** The id of the runner of this page, or null before its first answer. */
export function doorRunner(): string | null {
  return appThreadList().snapshot().sources[0]?.info?.id ?? null
}

/** The machine of this page did not answer the last request of the list. */
export function doorAway(): boolean {
  return (
    atDoor && appThreadList().snapshot().sources[0]?.connection === "retrying"
  )
}

/** Sends a command that can wait for the machine. */
export async function sendLater(
  box: Outbox,
  command: QueuedCommand,
): Promise<CommandAnswer> {
  const sent = await box.send({ kind: "command", command }, doorRunner())
  switch (sent.state) {
    case "accepted":
      return sent.answer as Receipt
    case "refused":
      return { command: command.id, state: "refused", reason: sent.reason }
    case "waiting":
      return { command: command.id, state: "waiting" }
  }
}

const NONE: OutboxSnapshot = { rows: [], ended: new Map() }

/** The commands that wait, for a screen. */
export function useOutbox(): OutboxSnapshot {
  return React.useSyncExternalStore(
    outbox?.subscribe ?? (() => () => undefined),
    outbox?.snapshot ?? (() => NONE),
  )
}

/** A new thread that waits: the machine did not make it yet. */
export type WaitingThread = {
  row: OutboxRow
  command: QueuedCommand & { type: "thread.create" }
}

/** A new thread that waits on this device, by its id. */
export function waitingThread(thread: string): WaitingThread | null {
  return (
    (outbox === null ? [] : waitingThreads(outbox.snapshot())).find(
      ({ command }) => command.thread === thread,
    ) ?? null
  )
}

export function waitingThreads({ rows }: OutboxSnapshot): WaitingThread[] {
  return rows.flatMap((row) =>
    row.body.kind === "command" && row.body.command.type === "thread.create"
      ? [{ row, command: row.body.command }]
      : [],
  )
}
