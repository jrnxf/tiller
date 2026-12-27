// Whether a clamped text (`line-clamp-*`) hides a part of itself, at each
// width.
import * as React from "react"

/** `active`: false while the text shows in full, so the last answer stays. */
export function useIsCut<T extends HTMLElement>(
  active = true,
): [React.RefObject<T | null>, boolean] {
  const ref = React.useRef<T>(null)
  const [cut, setCut] = React.useState(false)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null || !active) return
    const measure = () =>
      setCut(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [active])
  return [ref, cut]
}
