// The machines that the app added over SSH (desktop shell spec 5.26), in
// `remote-machines.json` in the data folder of the shell. It holds the host
// as the owner typed it and the last connect result. No key, no secret: ssh
// keeps those in the owner's own files.

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

import { type RemoteFault, type RemoteMachine } from "../../contract"
import { save } from "../save"
import { fault } from "./faults"

export const MACHINES_FILE = "remote-machines.json"

const faultSchema = z.object({
  kind: z.enum([
    "unknown-key",
    "changed-key",
    "no-sign-in",
    "unreachable",
    "unsupported",
    "no-release",
    "download",
    "checksum",
    "missing",
    "start",
    "stop",
    "replaced",
    "duplicate",
    "version",
    "other",
  ]),
  step: z.enum(["connect", "check", "download", "start"]),
  message: z.string(),
  line: z.string().nullable(),
})

const machineSchema = z.object({
  id: z.string(),
  host: z.string(),
  os: z.string(),
  cpu: z.string(),
  version: z.string(),
  runnerId: z.string().nullable(),
  // A file from before no-server issue 22 has no such field.
  name: z.string().nullable().default(null),
  state: z.enum(["up", "down", "removed"]),
  managed: z.enum(["plain", "other"]).nullable(),
  agents: z.array(z.string()),
  stopsAtLogout: z.boolean(),
  // A file from before runner issue 39 has no such field.
  logoutScope: z.enum(["kept", "no-linger"]).nullable().default(null),
  // A file from before no-server issue 16 has no such field.
  atReboot: z.enum(["starts", "stops"]).nullable().default(null),
  lostEnv: z.array(z.string()).default([]),
  // A file from before no-server issue 17 has no such field.
  pushKey: z.enum(["shared", "own"]).nullable().default(null),
  homeVersion: z.string().nullable().default(null),
  fault: faultSchema.nullable(),
  checkedAt: z.number(),
})

const fileSchema = z.object({ machines: z.array(machineSchema) })

// The schema and the contract type must stay one shape.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const same: Same<z.infer<typeof machineSchema>, RemoteMachine> = true
void same

/**
 * The saved machines, or null for a file that this app cannot read. A write
 * in its place would lose each machine in it, so only a missing file is an
 * empty list.
 */
export function savedMachines(folder: string): RemoteMachine[] | null {
  try {
    const text = readFileSync(join(folder, MACHINES_FILE), "utf8")
    return fileSchema.parse(JSON.parse(text)).machines
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null
  }
}

/** The saved machines, for the screen. A broken file gives none. */
export const readMachines = (folder: string): RemoteMachine[] =>
  savedMachines(folder) ?? []

export async function writeMachines(
  folder: string,
  machines: readonly RemoteMachine[],
): Promise<void> {
  await save(
    join(folder, MACHINES_FILE),
    `${JSON.stringify({ machines }, null, 2)}\n`,
  )
}

/** Puts a machine in the list, in the place of the one with its id or host. */
export function withMachine(
  machines: readonly RemoteMachine[],
  machine: RemoteMachine,
): RemoteMachine[] {
  const index = machines.findIndex(
    (item) => item.id === machine.id || item.host === machine.host,
  )
  if (index < 0) return [...machines, machine]
  return machines.map((item, at) => (at === index ? machine : item))
}

/**
 * Why a card cannot have the runner that its host reported, or null. The id
 * of a runner is its address in the window, so one card has it: the first
 * in the list that holds it. `here` is the runner of this Mac.
 */
export function duplicateFault(
  machines: readonly RemoteMachine[],
  card: { id: string; host: string; runnerId: string | null },
  here: string | null,
): RemoteFault | null {
  if (card.runnerId === null) return null
  if (card.runnerId === here)
    return fault(
      "duplicate",
      "start",
      "The runner there is the one of this Mac.",
    )
  const first = machines.find((item) => item.runnerId === card.runnerId)
  // A host has one card (`withMachine`), so its new card takes the old place.
  return first === undefined || first.id === card.id || first.host === card.host
    ? null
    : fault(
        "duplicate",
        "start",
        `${first.host} has this runner already. Use that machine, or remove it from this Mac first.`,
      )
}
