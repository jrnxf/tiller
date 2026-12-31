import { closeSheet } from "../ui/sheet"

/** Each link from outside comes here before the router has it. */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string
  initial: boolean
}): string {
  if (!initial) closeSheet()
  return path
}
