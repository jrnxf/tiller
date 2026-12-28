// The words for the machine of the runner that the page reads: "This Mac" in
// the shell, which sits on it. A machine that the owner added has its name. A
// page from the door of a runner is on another device, so it says the name of
// each machine.
import { useQuery } from "@tanstack/react-query"

import { atDoor } from "../lib/shell"
import {
  HOME,
  isOther,
  otherMachines,
  useOtherMachines,
} from "./other-machines"
import { protocolInfoQuery } from "./protocol-source"
import { savedMachineName } from "./saved-threads"
import { useMachineKey } from "@/app/machine"

export type OwnMachine = {
  /** "This Mac", or the name. */
  label: string
  /** In a sentence: "this Mac", or the name. */
  inline: string
}

const THIS_MAC: OwnMachine = { label: "This Mac", inline: "this Mac" }

/**
 * `name`: the name in the info of the runner, when the page has it. `key`: the
 * key of its source.
 */
export function ownMachine(
  name: string | null | undefined,
  key: string = HOME,
): OwnMachine {
  if (!atDoor && !isOther(key)) return THIS_MAC
  const known =
    otherMachines.all().find((other) => other.key === key)?.name ?? name
  return known === null || known === undefined
    ? { label: "The machine", inline: "the machine" }
    : { label: known, inline: known }
}

/**
 * The words for a machine, by the key of its source: the one of this part of
 * the page, or the one that the caller names.
 */
export function useOwnMachine(machine?: string): OwnMachine {
  const here = useMachineKey()
  const key = machine ?? here
  const others = useOtherMachines()
  const { data } = useQuery({ ...protocolInfoQuery, enabled: atDoor })
  if (key !== HOME) {
    const other = others.find((one) => one.key === key)
    if (other !== undefined) return ownMachine(other.name, key)
  }
  // A machine that is off gives no info. Its kept list has the name.
  return ownMachine(data?.name ?? savedMachineName())
}
