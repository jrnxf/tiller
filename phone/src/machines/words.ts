// The words of a machine and of a pairing that failed.

import type { SourceState } from "@jrnxf/tiller/chat/client"

import type { PairProblem } from "./pairing"
import type { MachineFacts } from "./store"

const NEW_CODE = "Select “Pair a phone” on the Mac to get a new one."

/** `from`: what the owner used, a code of the camera or a link. */
export function problemWords(
  { why, machine }: PairProblem,
  from: "code" | "link",
): string {
  switch (why) {
    case "code":
      return `This ${from} does not work. It may be used or ended. ${NEW_CODE}`
    case "too-many":
      return "Too many tries. Wait a minute, then try again."
    case "off":
      return `${machine} does not answer. It must be on, and this phone must be on its network.`
    case "not-tiller":
      return `${machine} gave an answer that this app does not know. Update tiller there, then try again.`
    case "here":
      return `${machine} is paired already.`
    case "update-app":
      return `Update the app. The tiller of ${machine} is newer than this app.`
    case "update-runner":
      return `Update the runner. The tiller of ${machine} is too old for this app.`
    case "lost":
      return `${machine} stopped in the middle, and the ${from} may be used. ${NEW_CODE}`
    case "keychain":
      return `This phone could not keep the pairing. ${NEW_CODE}`
    case "old-messages":
      return `This phone still has old messages for the address of ${machine} and could not delete them. Restart the app. ${NEW_CODE}`
  }
}

export const NOT_A_LINK =
  "This is not a pairing link. On the Mac, select Copy link."

export type MachineState =
  | "connected"
  | "connecting"
  | "away"
  | "signed-out"
  | "replaced"
  | "update-app"
  | "update-runner"

export function machineState(
  machine: MachineFacts,
  source: SourceState | undefined,
): MachineState {
  if (machine.signedOut || source?.signinRequired === true) return "signed-out"
  if (machine.replaced) return "replaced"
  if (source?.update === "app") return "update-app"
  if (source?.update === "source") return "update-runner"
  if (source === undefined || source.connection === "connecting") {
    return "connecting"
  }
  return source.connection === "open" ? "connected" : "away"
}

const MINUTE = 60_000

/** `heardAt`: when the machine last gave a byte in this run, or null. */
export function stateWords(
  state: MachineState,
  heardAt: number | null,
  now: number,
): string {
  switch (state) {
    case "connected":
      return "Connected"
    case "connecting":
      return "Connecting"
    case "away": {
      if (heardAt === null) return "Does not answer."
      const minutes = Math.floor((now - heardAt) / MINUTE)
      return minutes < 1
        ? "Does not answer."
        : `Does not answer. Last seen ${age(minutes)} ago.`
    }
    case "signed-out":
      return "Does not know this phone"
    case "replaced":
      return "Another machine has its address"
    case "update-app":
      return "Update the app"
    case "update-runner":
      return "Update the runner"
  }
}

/** The largest unit only: `18m`, `3h`, `2d`. */
function age(minutes: number): string {
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / (24 * 60))}d`
}
