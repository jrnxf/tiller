import * as React from "react"

/**
 * One clock for each age of the thread list: one timer for the page, and
 * only the cells that read it draw again.
 */
const clock = (() => {
  const listeners = new Set<() => void>()
  let now = Date.now()
  let timer: ReturnType<typeof setInterval> | null = null
  return {
    subscribe(listener: () => void) {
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
    },
    now: () => {
      // With no reader, no timer moves `now`, so the first read of a view
      // would get the time of the last tick, minutes old at phone width. It
      // reads the time then, at most once a second, so two reads in a row
      // agree, as React needs.
      if (timer === null && Date.now() - now >= 1000) now = Date.now()
      return now
    },
  }
})()

const still = () => () => {}

/**
 * The time now, in ms. It changes once a second, or not at all while
 * `ticks` is false.
 */
export function useClock(ticks = true): number {
  return React.useSyncExternalStore(
    ticks ? clock.subscribe : still,
    clock.now,
    clock.now,
  )
}

/**
 * A value read from the time now, such as the age text of a row. The clock
 * reads it each second, and the cell draws again only when the value
 * changes: "18m" draws once a minute, not once a second. The value must
 * compare with `Object.is`, so it is a string, a number or a boolean.
 */
export function useClockValue<T extends string | number | boolean | null>(
  read: (now: number) => T,
  ticks = true,
): T {
  const get = () => read(clock.now())
  return React.useSyncExternalStore(ticks ? clock.subscribe : still, get, get)
}

const MINUTE = 60_000
const STEP = 10_000

/**
 * The time now for a view that writes how far away `times` are. Under a
 * minute the words count seconds ("in 9s", "9s ago"), so it moves each second
 * then. Else it moves each 10s, and the view does not draw again for nothing.
 */
export function useNearClock(
  times: readonly (number | null | undefined)[],
): number {
  return useClockValue((now) => {
    const near = times.some(
      (at) =>
        typeof at === "number" &&
        now >= at - MINUTE &&
        // One step longer, or the slower clock goes back to the seconds.
        now < at + MINUTE + STEP,
    )
    return near ? now : Math.floor(now / STEP) * STEP
  })
}
