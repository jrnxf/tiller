// The reads of one machine through its paired door, as the web app reads a
// runner. A command does not go through here: `thread/send.ts` and
// `home/answers.ts` send those, each with its own rule for a lost answer.
import {
  makeProtocolClient,
  type ProtocolClient,
} from "@shared/machine/protocol-client"
import { sendTo } from "@shared/machine/send-to"

import type { OpenMachine } from "./store"

export type MachineReads = Omit<ProtocolClient, "command">

const clients = new WeakMap<OpenMachine, MachineReads>()

/** One client for each open machine, so a view can keep what it gives. */
export function readsOf(machine: OpenMachine): MachineReads {
  const old = clients.get(machine)
  if (old !== undefined) return old
  const made = makeProtocolClient(sendTo(machine.url, machine.fetch))
  clients.set(machine, made)
  return made
}
