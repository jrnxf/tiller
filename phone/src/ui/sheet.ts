// The sheet that is open. A link that opens over a sheet would become a sheet
// too, with no way back, so a link closes it first (src/app/+native-intent.ts).
import { useEffect, useEffectEvent } from "react"

let open: (() => void) | null = null

/** For the screen of a sheet. `close` takes it and its pages away. */
export function useSheet(close: () => void) {
  const now = useEffectEvent(close)
  useEffect(() => {
    const mine = () => now()
    open = mine
    return () => {
      if (open === mine) open = null
    }
  }, [])
}

export function closeSheet() {
  open?.()
  open = null
}
