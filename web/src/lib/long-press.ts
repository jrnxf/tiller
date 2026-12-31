// The long press of a finger, which opens the menu of a row or of a message.
// Safari on a phone sends no contextmenu, so a timer finds the press.

/** The press of a finger that opens a menu, as long as on Android. */
const LONG_PRESS_MS = 500

/**
 * Runs `open` at the place of a long press on the element. A finger that moves
 * scrolls the page, and the browser then cancels its pointer. Gives the end
 * of the listeners.
 */
export function onLongPress(
  element: HTMLElement,
  open: (x: number, y: number) => void,
): () => void {
  let press: ReturnType<typeof setTimeout> | undefined
  /** A finger is down, and its menu did not open yet. */
  let down = false
  let held = false
  const stop = () => {
    clearTimeout(press)
    down = false
  }
  const hold = (x: number, y: number) => {
    stop()
    held = true
    open(x, y)
  }
  const onPress = (event: PointerEvent) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return
    const { clientX, clientY } = event
    stop()
    held = false
    down = true
    press = setTimeout(() => hold(clientX, clientY), LONG_PRESS_MS)
  }
  // Android sends a contextmenu for the same press: the first one wins.
  const onContext = (event: MouseEvent) => {
    if (!down && !held) return
    event.preventDefault()
    if (down) hold(event.clientX, event.clientY)
  }
  // The release of a long press gives no click: a click would press what is
  // under the finger and close the menu.
  const onRelease = (event: TouchEvent) => {
    if (held) event.preventDefault()
    held = false
  }
  element.addEventListener("pointerdown", onPress)
  element.addEventListener("pointerup", stop)
  element.addEventListener("pointercancel", stop)
  element.addEventListener("contextmenu", onContext)
  element.addEventListener("touchend", onRelease, { passive: false })
  return () => {
    stop()
    element.removeEventListener("pointerdown", onPress)
    element.removeEventListener("pointerup", stop)
    element.removeEventListener("pointercancel", stop)
    element.removeEventListener("contextmenu", onContext)
    element.removeEventListener("touchend", onRelease)
  }
}
