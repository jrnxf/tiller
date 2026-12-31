// The new threads that wait on this phone for their machine. The machine did
// not make them yet, so no list has them.
import type {
  OutboxRow,
  OutboxSnapshot,
  QueuedCommand,
} from "@jrnxf/tiller/chat/client"

import type { Machines, OpenMachine } from "./store"

export type WaitingThread = {
  machine: OpenMachine
  row: OutboxRow
  command: QueuedCommand & { type: "thread.create" }
  /** The machine made it, and its list names it at any moment. */
  isStarted: boolean
}

export type WaitingThreads = {
  /** The oldest first. The value is stable. */
  snapshot(): readonly WaitingThread[]
  subscribe(listener: () => void): () => void
}

/** The time in which the list of the machine names a thread that started. */
const STARTED_MS = 5000

const rowsOf = (machine: OpenMachine): WaitingThread[] =>
  machine.outbox
    .snapshot()
    .rows.flatMap((row) =>
      row.body.kind === "command" && row.body.command.type === "thread.create"
        ? [{ machine, row, command: row.body.command, isStarted: false }]
        : [],
    )

export function waitingThreads(machines: Machines): WaitingThreads {
  const listeners = new Set<() => void>()
  const follows = new Map<OpenMachine, () => void>()
  const seen = new Map<OpenMachine, OutboxSnapshot>()
  let all: readonly WaitingThread[] = []

  function match() {
    const open = machines.open()
    let isSame = true
    for (const [machine, stop] of follows) {
      if (open.includes(machine)) continue
      stop()
      follows.delete(machine)
      seen.delete(machine)
      isSame = false
    }
    for (const machine of open) {
      if (follows.has(machine)) continue
      follows.set(machine, machine.outbox.subscribe(read))
      isSame = false
    }
    if (!isSame) read()
  }

  function read() {
    const open = machines.open().filter((one) => follows.has(one))
    const isSame =
      open.every((one) => seen.get(one) === one.outbox.snapshot()) &&
      all.every(({ machine }) => open.includes(machine))
    if (isSame) return
    const before = all
    const rows = open.flatMap(rowsOf)
    // One that just started stays until the list of its machine has it, so its
    // row does not blink.
    const started = before.flatMap((one) => {
      if (rows.some(({ row }) => row.id === one.row.id)) return []
      if (!open.includes(one.machine)) return []
      if (one.isStarted) return [one]
      const { ended } = one.machine.outbox.snapshot()
      return ended.get(one.row.id) === "accepted"
        ? [{ ...one, isStarted: true }]
        : []
    })
    for (const one of started) {
      if (before.includes(one)) continue
      setTimeout(() => {
        all = all.filter((each) => each !== one)
        tell()
      }, STARTED_MS)
    }
    for (const one of open) seen.set(one, one.outbox.snapshot())
    const next = [...started, ...rows]
    if (next.length === 0 && before.length === 0) return
    all = next
    tell()
  }

  function tell() {
    for (const listener of listeners) listener()
  }

  match()
  machines.subscribe(match)

  return {
    snapshot: () => all,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
