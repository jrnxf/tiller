import * as React from "react"

/** True while the media query matches. False where there is no window. */
export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query)
      list.addEventListener("change", onChange)
      return () => list.removeEventListener("change", onChange)
    },
    [query],
  )
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** The owner asks the system for less motion. */
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)"

/**
 * True while the owner asks for less motion, for code outside a render. A
 * scroll or an animation that moves the page then lands at once, as WCAG
 * 2.3.3 (Animation from Interactions) asks. The browser does not do it for
 * a smooth scroll, and libraries such as the message scroller do not either.
 */
export function reducedMotion(): boolean {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

/**
 * The behavior of a scroll that moves the page for the owner: smooth, or at
 * once under reduced motion. For code outside a render.
 */
export function scrollMotion(): ScrollBehavior {
  return reducedMotion() ? "auto" : "smooth"
}

/** The behavior of a scroll, as `scrollMotion`, for a render. */
export function useScrollMotion(): ScrollBehavior {
  return useMediaQuery(REDUCED_MOTION_QUERY) ? "auto" : "smooth"
}

/** The `md` breakpoint of Tailwind: the sidebar shows, not the sheet. */
export const WIDE_QUERY = "(min-width: 48rem)"

/** Below the `md` breakpoint of Tailwind (48rem): the phone. */
export const PHONE_QUERY = "(max-width: 47.99rem)"

/** True below the `md` breakpoint of Tailwind (48rem). */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY)
}

/** True below the `md` breakpoint now, for code outside a render. */
export function isPhoneNow(): boolean {
  return window.matchMedia(PHONE_QUERY).matches
}
