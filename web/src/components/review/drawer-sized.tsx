// A box whose place or width follows the drawer of the review (review screen
// spec 3.1). Each such box holds the width itself. The CSS says that no child
// takes it over, so a step of a drag styles these few boxes and no row in them.
import * as React from "react"

import { drawerWidth, sizeByDrawer, useDrawer } from "@/lib/review-drawer"

export function DrawerSized({
  ref,
  style,
  ...props
}: Omit<React.ComponentProps<"div">, "ref"> & {
  ref?: (box: HTMLDivElement | null) => void
}) {
  // In the render: a child that measures at the mount runs before the ref.
  const width = useDrawer(drawerWidth)
  const own = React.useCallback(
    (box: HTMLDivElement) => {
      const release = sizeByDrawer(box)
      ref?.(box)
      return () => {
        release()
        ref?.(null)
      }
    },
    [ref],
  )
  return (
    <div
      {...props}
      ref={own}
      style={
        { ...style, "--drawer-width": `${width}px` } as React.CSSProperties
      }
    />
  )
}
