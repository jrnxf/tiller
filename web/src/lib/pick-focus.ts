import * as React from "react"

type FinalFocus = (closeType: string) => HTMLElement | boolean

/**
 * Where the focus goes when the menu of a chip closes: after a pick to the
 * text field, so the owner types on, and else back to the chip. A touch
 * leaves it at the chip, as the focus in the field opens a keyboard.
 *
 * The menu asks when it is gone, about 100ms after the pick. When the owner
 * opened the next menu by then, the focus stays there.
 */
export function usePickFocus(field: React.RefObject<HTMLElement | null>) {
  const picked = React.useRef(false)
  const menu = React.useRef<HTMLDivElement>(null)
  const finalFocus: FinalFocus = (closeType) => {
    const pick = picked.current
    picked.current = false
    const active = document.activeElement
    const moved =
      active !== null &&
      active !== document.body &&
      menu.current?.contains(active) !== true
    if (moved) return false
    return pick && closeType !== "touch" ? (field.current ?? true) : true
  }
  return {
    /** The menu itself. */
    menu,
    /** The owner picked a row of the open menu. */
    picked: () => {
      picked.current = true
    },
    finalFocus,
  }
}
