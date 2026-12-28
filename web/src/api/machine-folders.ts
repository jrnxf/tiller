// The folders of a machine that the owner added over SSH, for Settings,
// Repositories (no-server issue 23). Each write goes through the bridge to the
// socket of that machine. The list is the answer that New thread reads, so a
// folder that the owner trusts here shows there at once.
import {
  needsTrust,
  RepositoryRefusal,
  trustedFolders,
} from "@jrnxf/tiller/chat/client"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { machineFactsQuery } from "./new-thread-facts"
import { otherClient } from "./protocol-source"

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

/** Runs one write on the machine, then reads its list again. */
function useMachineWrite<Input, Answer>(
  machine: string,
  name: string,
  write: (client: ProtocolClient, input: Input) => Promise<Answer>,
) {
  const queries = useQueryClient()
  return useMutation({
    mutationFn: async (input: Input) => {
      const noAnswer = `${name} did not answer. Try again when it is back.`
      const client = otherClient(machine)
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
    // Also after a failure: a write with no answer can be on the machine.
    onSettled: () => queries.invalidateQueries(machineFactsQuery(machine)),
  })
}

/** Adds a folder of the machine by its path, with the mark. */
export const useTrustMachineFolder = (machine: string, name: string) =>
  useMachineWrite(machine, name, (client, folder: string) =>
    client.addRepository(folder, true),
  )

/** Takes a folder off the list of the machine, with its mark. */
export const useRemoveMachineFolder = (machine: string, name: string) =>
  useMachineWrite(machine, name, (client, id: string) =>
    client.removeRepository(id),
  )
