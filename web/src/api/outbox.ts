// The commands that wait on this device for a machine (no server spec 5.5).
// Only a page from the door of a runner has them, as the saved copy
// (`./saved-threads.ts`). Each machine has an outbox of its own, so no command
// of one machine is ever in the queue of another one.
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
import { HOME, isOther, otherMachines } from "./other-machines"
import { savedDevice } from "./saved-device"
import { appThreadList, windowFetch } from "./thread-sources"
import { useThreadListValue } from "@/app/thread-list"

import type { Receipt } from "@jrnxf/tiller/chat/protocol"

import type { CommandAnswer } from "./protocol-client"

/** The outbox of the home, or null for a page with none. */
const homeBox: Outbox | null = atDoor ? startOutbox() : null

function startOutbox(): Outbox {
  const box = openOutbox({
    device: savedDevice,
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

/** The outbox of a machine, by the key of its source. Null: it has none. */
export const outboxAt = (key: string): Outbox | null =>
  key === HOME ? homeBox : (otherMachines.at(key)?.outbox ?? null)

/** The device keeps the commands of its machines. */
export const keepsCommands = homeBox !== null

/** Resolves when each outbox shows what the device kept. */
export const outboxesReady = (): Promise<unknown> =>
  Promise.all(boxes().map(({ box }) => box.ready))

type Box = { machine: string; box: Outbox }

function boxes(): Box[] {
  if (homeBox === null) return []
  return [
    { machine: HOME, box: homeBox },
    ...otherMachines
      .open()
      .flatMap(({ key, outbox }) =>
        outbox === null ? [] : [{ machine: key, box: outbox }],
      ),
  ]
}

/**
 * Sends what waits, now and each time that a machine can answer again. One
 * call for the app, in its shell: the pairing page has no shell. It must ask
 * the machine for nothing, because a 401 there takes the place of the page.
 */
export function useOutboxWake(): void {
  const open = useThreadListValue(({ sources }) =>
    JSON.stringify(
      sources.flatMap(({ config, connection }) =>
        connection === "open" ? [config.key] : [],
      ),
    ),
  )
  const before = React.useRef<readonly string[]>([])
  React.useEffect(() => {
    const now = JSON.parse(open) as string[]
    for (const key of now) {
      if (!before.current.includes(key)) outboxAt(key)?.wake()
    }
    before.current = now
  }, [open])
  React.useEffect(() => {
    const wake = () => {
      for (const { box } of boxes()) box.wake()
    }
    wake()
    const show = () => {
      if (document.visibilityState === "visible") wake()
    }
    // A machine that the owner adds or pairs again has a new outbox.
    const off = otherMachines.subscribe(wake)
    window.addEventListener("online", wake)
    document.addEventListener("visibilitychange", show)
    return () => {
      off()
      window.removeEventListener("online", wake)
      document.removeEventListener("visibilitychange", show)
    }
  }, [])
}

const sourceAt = (key: string) =>
  appThreadList()
    .snapshot()
    .sources.find(({ config }) => config.key === key)

/** The id of the runner of a machine, or null before its first answer. */
export const runnerAt = (key: string): string | null =>
  otherMachines.at(key)?.runner ?? sourceAt(key)?.info?.id ?? null

/** The machine did not answer the last request of the list. */
export const awayAt = (key: string): boolean =>
  (atDoor || isOther(key)) && sourceAt(key)?.connection === "retrying"

/** Sends a command that can wait for the machine. */
export async function sendLater(
  key: string,
  box: Outbox,
  command: QueuedCommand,
): Promise<CommandAnswer> {
  const sent = await box.send({ kind: "command", command }, runnerAt(key))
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
const NOTHING = () => () => undefined

/** The commands that wait for one machine, for a screen. */
export function useOutbox(key: string): OutboxSnapshot {
  const box = outboxAt(key)
  return React.useSyncExternalStore(
    box?.subscribe ?? NOTHING,
    box?.snapshot ?? (() => NONE),
  )
}

/** A row, and the key of the machine that it waits for. */
export type MachineRow = { machine: string; row: OutboxRow }

let parts: readonly OutboxSnapshot[] = []
let rows: readonly MachineRow[] = []

/** The rows of each machine. The value changes only when one of them does. */
function allRows(): readonly MachineRow[] {
  const now = boxes().map(({ machine, box }) => ({
    machine,
    snapshot: box.snapshot(),
  }))
  if (
    now.length !== parts.length ||
    now.some(({ snapshot }, index) => snapshot !== parts[index])
  ) {
    parts = now.map(({ snapshot }) => snapshot)
    rows = now.flatMap(({ machine, snapshot }) =>
      snapshot.rows.map((row) => ({ machine, row })),
    )
  }
  return rows
}

function followRows(listener: () => void): () => void {
  let stops: (() => void)[] = []
  const follow = () => {
    for (const stop of stops) stop()
    stops = boxes().map(({ box }) => box.subscribe(listener))
  }
  follow()
  const off = otherMachines.subscribe(() => {
    follow()
    listener()
  })
  return () => {
    off()
    for (const stop of stops) stop()
  }
}

/** The commands that wait for each machine, for a screen. */
export const useAllWaiting = (): readonly MachineRow[] =>
  React.useSyncExternalStore(followRows, allRows)

/** A new thread that waits: the machine did not make it yet. */
export type WaitingThread = MachineRow & {
  command: QueuedCommand & { type: "thread.create" }
}

/** A new thread that waits on this device, by its id. */
export function waitingThread(thread: string): WaitingThread | null {
  return (
    waitingThreads(allRows()).find(
      ({ command }) => command.thread === thread,
    ) ?? null
  )
}

export function waitingThreads(all: readonly MachineRow[]): WaitingThread[] {
  return all.flatMap(({ machine, row }) =>
    row.body.kind === "command" && row.body.command.type === "thread.create"
      ? [{ machine, row, command: row.body.command }]
      : [],
  )
}
