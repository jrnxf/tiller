// The folders of a machine. In the Mac app: the ones of a machine that the
// owner added over SSH, for Settings, Repositories (no-server issue 23), over
// the bridge to the socket of that machine. In a browser: the add of a folder
// at the door of the runner that serves the page, which that runner takes only
// while "Paired devices may add folders" is on (runner spec 5.11). The list is
// the answer that New thread reads, so a new folder shows there at once.
import {
  needsTrust,
  RepositoryRefusal,
  trustedFolders,
} from "@jrnxf/tiller/chat/client"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useId } from "react"

import { atDoor } from "../lib/shell"
import { machineFactsQuery } from "./new-thread-facts"
import { HOME } from "./other-machines"
import { machineClient, protocolRepositoriesQuery } from "./protocol-source"

import type { Repository } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "./protocol-client"

export type MachineFolder = Repository & {
  /** A mark covers it: its own, or the one of a folder above it. */
  covered: boolean
  /** Its removal takes the trust away: no other mark covers it. */
  losesTrust: boolean
}

/** The folders by path, each with what its trust depends on. */
export function machineFolders(rows: readonly Repository[]): MachineFolder[] {
  return rows
    .map((row) => {
      const others = rows.filter((one) => one.id !== row.id)
      const covered = !needsTrust(row.folder, trustedFolders(rows, []))
      return {
        ...row,
        covered,
        losesTrust:
          covered && needsTrust(row.folder, trustedFolders(others, [])),
      }
    })
    .toSorted((a, b) => a.folder.localeCompare(b.folder))
}

/** `on`: the machine answers. The list of one that is off is not read. */
export function useMachineFolders(machine: string, on: boolean) {
  return useQuery({
    ...machineFactsQuery(machine),
    enabled: on,
    select: (facts) =>
      facts === null ? null : machineFolders(facts.repositories),
  })
}

/** The switch can change on the Mac while a page is open. */
const SWITCH_POLL_MS = 15_000

/**
 * A browser may add a folder on `machine`, as the runner says it. The runner
 * checks its switch again at each add. Null: this page has no such way, or no
 * answer came yet. A door takes no add from a page of another origin, so only
 * the machine that serves the page can give one.
 */
export function useAddsAtDoor(machine: string): boolean | null {
  const here = atDoor && machine === HOME
  const { data } = useQuery({
    ...machineFactsQuery(machine),
    enabled: here,
    refetchInterval: SWITCH_POLL_MS,
    select: (facts) => facts?.addFolders ?? false,
  })
  return here ? (data ?? null) : null
}

/** The most time that a done write waits for the new list. */
const READ_MS = 3000

/** Runs one write on the machine, then reads its list again. */
function useMachineWrite<Input, Answer>(
  machine: string,
  name: string,
  write: (client: ProtocolClient, input: Input) => Promise<Answer>,
  mutationKey?: readonly unknown[],
) {
  const queries = useQueryClient()
  return useMutation({
    ...(mutationKey && { mutationKey }),
    // The machine is often this one, so a device with no network tries too. A
    // write that waits for the network holds its form with no end.
    networkMode: "always",
    mutationFn: async (input: Input) => {
      const noAnswer = `${name} did not answer. Try again when it is back.`
      const client = await machineClient(machine)
      if (client === null) throw new Error(noAnswer)
      try {
        return await write(client, input)
      } catch (error) {
        // The runner says why it refuses. The words of the bridge for a
        // machine that is off do not name it.
        if (error instanceof RepositoryRefusal && error.status < 499) {
          throw error
        }
        throw new Error(noAnswer, { cause: error })
      }
    },
    // Also after a failure: a write with no answer can be on the machine. The
    // reason of a failure shows at once, and waits for no read.
    onSettled: async (_answer, error) => {
      const reads = Promise.all([
        queries.invalidateQueries(machineFactsQuery(machine)),
        machine === HOME &&
          queries.invalidateQueries(protocolRepositoriesQuery),
      ])
      // The write is done. A machine that goes silent now holds no form.
      if (error === null)
        await Promise.race([
          reads,
          new Promise((done) => setTimeout(done, READ_MS)),
        ])
    },
  })
}

/**
 * Adds a folder of the machine by its path, with the mark. `runs` says at the
 * call if the add of this form runs. `isPending` says it only after the next
 * render, and a key pressed before that render reads the old value.
 */
export function useTrustMachineFolder(machine: string, name: string) {
  const queries = useQueryClient()
  // One key for each form: the add of a form that is gone holds no other form.
  const mutationKey = ["trust-machine-folder", useId()]
  const trust = useMachineWrite(
    machine,
    name,
    (client, folder: string) => client.addRepository(folder, true),
    mutationKey,
  )
  return { trust, runs: () => queries.isMutating({ mutationKey }) > 0 }
}

/** Takes a folder off the list of the machine, with its mark. */
export const useRemoveMachineFolder = (machine: string, name: string) =>
  useMachineWrite(machine, name, (client, id: string) =>
    client.removeRepository(id),
  )
