import { router } from "expo-router"

import { closeSheet } from "../ui/sheet"

/** Each link from outside comes here before the router has it. */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string
  initial: boolean
}): string | null {
  if (initial) return path
  closeSheet()
  // The widget and the Live Activity open Home with it. The router would open
  // a second Home over the screen that is there.
  if (/^tiller:\/*$/.test(path)) {
    router.dismissTo("/")
    return null
  }
  return path
}
