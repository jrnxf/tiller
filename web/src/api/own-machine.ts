// The words for the machine of the runner that the page reads: "This Mac" in
// the shell, which sits on it. A page from the door of a runner is on another
// device, so it says the name of the machine.
import { useQuery } from "@tanstack/react-query"

import { atDoor } from "../lib/shell"
import { protocolInfoQuery } from "./protocol-source"
import { savedMachineName } from "./saved-threads"

export type OwnMachine = {
  /** "This Mac", or the name. */
  label: string
  /** In a sentence: "this Mac", or the name. */
  inline: string
}

const THIS_MAC: OwnMachine = { label: "This Mac", inline: "this Mac" }

/** `name`: the name in the info of the runner, when the page has it. */
export function ownMachine(name: string | null | undefined): OwnMachine {
  if (!atDoor) return THIS_MAC
  return name === null || name === undefined
    ? { label: "The machine", inline: "the machine" }
    : { label: name, inline: name }
}

/** The words, for a part of the page that holds no info of the runner. */
export function useOwnMachine(): OwnMachine {
  const { data } = useQuery({ ...protocolInfoQuery, enabled: atDoor })
  // A machine that is off gives no info. Its kept list has the name.
  return ownMachine(data?.name ?? savedMachineName())
}
