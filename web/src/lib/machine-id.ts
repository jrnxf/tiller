import { recall, remember } from "@/lib/remember"

const MACHINE = "reminder-alerts-machine"

/** With no storage, one id for as long as the page lives. */
let unsaved: string | null = null

/** The id of this computer: every window of the app reads the same one. */
export function machineId(): string {
  const kept = recall<string>(MACHINE) ?? unsaved
  if (kept !== null) return kept
  unsaved = crypto.randomUUID()
  remember(MACHINE, unsaved)
  return unsaved
}
