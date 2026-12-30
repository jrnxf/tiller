// What the drags of dnd-kit share.
import * as React from "react"

/**
 * dnd-kit says nothing: its words name the raw id of what moves. A part that
 * speaks its moves does it itself, with the name that the page shows.
 */
export const quietAnnouncements = {
  onDragStart: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
}

/**
 * Escape during a drag only cancels the drag, and closes nothing around it.
 * The drag stops on the `code` of a key, and Base UI and the shell read its
 * `key`: a key with the code alone reaches the drag only.
 */
export function useDragEscape(dragging: boolean): void {
  React.useEffect(() => {
    if (!dragging) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape" }))
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [dragging])
}
