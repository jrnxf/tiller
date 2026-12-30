// Lets the browser skip the rows of a file that is out of the view
// (`content-visibility`). The browser then takes the last height that it
// laid out. After a change that height is wrong, and the page would jump when
// the owner scrolls back to the file. So a changed file is laid out once
// before the browser may skip it again.
import * as React from "react"

import type { DiffLine } from "@jrnxf/tiller/chat/client"

import type { DiffLayout } from "@/components/notes/diff-layout"

/** What gives the rows another height, next to the width of their box. */
type Shape = {
  lines: readonly DiffLine[]
  layout: DiffLayout
  wrap: boolean
}

export function useSkipOutOfView({ lines, layout, wrap }: Shape) {
  const ref = React.useRef<HTMLDivElement>(null)
  // In the same step as the new rows: the hold of the line at the top
  // (`keep-line.tsx`) runs after this and measures the true height.
  React.useLayoutEffect(() => {
    const box = ref.current
    if (box === null) return
    let frame = 0
    const layOut = () => {
      cancelAnimationFrame(frame)
      box.style.contentVisibility = "visible"
      // The browser keeps the height at the end of the next frame.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          box.style.contentVisibility = "auto"
        })
      })
    }
    layOut()
    let width = box.clientWidth
    const sizes = new ResizeObserver(() => {
      if (box.clientWidth === width) return
      width = box.clientWidth
      layOut()
    })
    sizes.observe(box)
    return () => {
      cancelAnimationFrame(frame)
      sizes.disconnect()
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the effect reads the height that these give, and not the values
  }, [lines, layout, wrap])
  return ref
}
