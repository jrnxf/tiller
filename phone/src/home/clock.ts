// One clock for each age on Home: one timer, and only the cells that read it
// draw again. It is the clock of the web app (web/src/lib/clock.ts): the phone
// has a React of its own, so the two apps can share no hook.
import { useSyncExternalStore } from "react"

const listeners = new Set<() => void>()
let now = Date.now()
let timer: ReturnType<typeof setInterval> | null = null

function subscribe(listener: () => void) {
  listeners.add(listener)
  timer ??= setInterval(() => {
    now = Date.now()
    for (const each of listeners) each()
  }, 1000)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

/** The time of the last tick. With no reader it reads the time itself. */
function clockNow(): number {
  if (timer === null && Date.now() - now >= 1000) now = Date.now()
  return now
}

/**
 * A value read from the time now, such as the age of a row. The clock reads it
 * each second, and the cell draws again only when the value changes.
 */
export const useClockValue = <T extends string | number | boolean | null>(
  read: (now: number) => T,
): T => useSyncExternalStore(subscribe, () => read(clockNow()))

/** The time now in steps of `stepMs`, for a rule that seconds do not move. */
export const useSlowNow = (stepMs: number): number =>
  useClockValue((at) => Math.floor(at / stepMs) * stepMs)
