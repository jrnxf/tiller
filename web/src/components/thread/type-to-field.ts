// In an open thread, a letter goes to the field of the composer from
// anywhere on the page (desktop shell spec 5.16): the owner writes with no
// click on the field first. The press moves the focus before the browser
// types, so the browser puts the character in the field by itself. A dead
// key, an input method and ⌘V go the same way.
import * as React from "react"

import { isMac } from "@/lib/keys"
import { keysGoTo } from "@/lib/review-drawer"
import { isTextTarget, openLayer } from "@/lib/shortcut"

type Press = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "isComposing"
> & { getModifierState?: (key: string) => boolean }

/**
 * Whether a press puts text in a field: a character, a dead key, a key of an
 * input method, or a paste. Space is not one: it scrolls the conversation
 * and presses a button.
 */
export function typesText(event: Press, mac: boolean = isMac): boolean {
  const { key, metaKey, ctrlKey, altKey } = event
  const mod = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey
  if (mod && !altKey && key.toLowerCase() === "v") return true
  // AltGr types a character, and Windows reports it as Ctrl and Alt.
  if (event.getModifierState?.("AltGraph") !== true) {
    if (metaKey || ctrlKey) return false
    // ⌥ types a character on a Mac only.
    if (altKey && !mac) return false
  }
  if (event.isComposing || key === "Dead" || key === "Process") return true
  // One character: a named key, such as Enter or F5, has more letters.
  return key !== " " && [...key].length === 1
}

/** Whether the field shows, takes text, and no layer or page covers it. */
function takesText(field: HTMLElement): boolean {
  return (
    field.isContentEditable &&
    field.closest("[inert]") === null &&
    field.checkVisibility({ visibilityProperty: true }) &&
    document.querySelector(openLayer) === null
  )
}

/** Sends the letters that no other field takes to the field of the thread. */
export function useTypeToField(
  field: React.RefObject<HTMLElement | null>,
  focus: () => void,
  on: boolean,
) {
  React.useEffect(() => {
    if (!on) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !typesText(event)) return
      if (isTextTarget(event.target)) return
      // The review beside the chat has keys of its own: J, K, V.
      if (keysGoTo() === "review") return
      if (field.current === null || !takesText(field.current)) return
      // The letter is text now, so no one-key key of the page takes it.
      event.stopPropagation()
      focus()
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
  }, [field, focus, on])
}
