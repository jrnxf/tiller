// Esc in the field of the composer stops the turn (desktop shell spec 5.16).
// An open layer takes its Esc first, and the same press never stops the turn
// too.
import * as React from "react"

import { matchesKey } from "@/lib/keys"
import { openLayer } from "@/lib/shortcut"

/**
 * How long Esc rests after a stop. A queued message starts the next turn at
 * once, and the second press of a quick double Esc must not stop that one.
 */
const REST_MS = 1000

/**
 * Gives the Esc of the field: the editor calls it when no list of its own
 * took the press. It gives true when the press stopped the turn. `stop` is
 * null while no turn can stop.
 */
export function useStopKey(
  stop: (() => void) | null,
): (event: KeyboardEvent) => boolean {
  // The last press that met no open layer. The capture phase of the window
  // sees it before the layer closes on the same press.
  const clear = React.useRef<KeyboardEvent | null>(null)
  const stopped = React.useRef(Number.NEGATIVE_INFINITY)
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesKey(event, "stop-turn")) return
      const open = document.querySelector(openLayer) !== null
      clear.current = open ? null : event
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
  }, [])
  return (event) => {
    // A held Esc that closed a layer goes on as a repeat. The code 229 is a
    // key of an input method.
    if (event !== clear.current || event.repeat) return false
    if (event.isComposing || event.keyCode === 229) return false
    if (event.timeStamp - stopped.current < REST_MS) return false
    if (stop === null) return false
    stopped.current = event.timeStamp
    stop()
    return true
  }
}
