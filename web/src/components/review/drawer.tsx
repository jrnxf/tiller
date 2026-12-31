// The drawer of the review on a wide window (review screen spec 3.1). It is
// beside the app in the page, not in it, so the app can go out of view and
// take no focus while the review covers it. The box is as wide as the window
// and only its place changes, so a move lays nothing out.
import { Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react"
import * as React from "react"
import { createPortal } from "react-dom"

import { DrawerSized } from "./drawer-sized"
import { ICON, IconButton } from "./header"
import { WidthEdge } from "@/components/width-edge"
import {
  DRAWER,
  dragDrawer,
  drawerMax,
  drawerWidth,
  dropDrawer,
  endMove,
  expandDrawer,
  holdDrawer,
  keepDrawer,
  leaveDrawer,
  setGrowButton,
  useDrawer,
  useDrawerHost,
} from "@/lib/review-drawer"
import { cn } from "@/lib/utils"

export function ReviewDrawer({
  threadId,
  onClose,
  children,
}: {
  threadId: string
  onClose: () => void
  children: React.ReactNode
}) {
  const host = useDrawerHost()
  const wide = useDrawer((drawer) => drawer.wide)
  const fits = useDrawer((drawer) => drawer.fits)
  const moving = useDrawer((drawer) => drawer.moving)
  const leaving = useDrawer((drawer) => drawer.leaving)
  const enters = useDrawer((drawer) => drawer.enters)
  const width = useDrawer(drawerWidth)
  React.useLayoutEffect(() => holdDrawer(threadId), [threadId])
  if (host === null) return null
  const marks = {
    "data-place": leaving ? "out" : wide ? "full" : "side",
    "data-moving": moving ? "" : undefined,
    "data-enters": enters ? "" : undefined,
  }
  return createPortal(
    <>
      {/* Its own box, so the two buttons stay at the corner of the window
          while the drawer grows under them. */}
      <DrawerSized
        {...marks}
        data-slot="review-drawer-acts"
        className="pointer-events-auto absolute top-0 right-3 z-20 flex h-13 items-center gap-0.5"
      >
        {fits && (
          <IconButton
            ref={setGrowButton}
            label={wide ? "Collapse the changes" : "Expand the changes"}
            shortcut="review-expand"
            // An owner who writes goes on: the press leaves the focus in the
            // message or the note.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => expandDrawer(!wide, event.detail > 0)}
          >
            {wide ? (
              <Minimize2Icon className={cn("size-3.5", ICON)} />
            ) : (
              <Maximize2Icon className={cn("size-3.5", ICON)} />
            )}
          </IconButton>
        )}
        <IconButton
          label="Close the changes"
          shortcut={wide && fits ? undefined : "escape"}
          onClick={(event) => leaveDrawer(event.detail > 0, onClose)}
        >
          <XIcon className={ICON} />
        </IconButton>
      </DrawerSized>
      <DrawerSized
        {...marks}
        data-slot="review-drawer"
        className="pointer-events-auto absolute inset-y-0 left-0 w-screen bg-background"
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget) endMove()
        }}
      >
        <DrawerSized
          className={cn(
            "relative h-full",
            wide ? "w-screen" : "w-(--drawer-width)",
          )}
        >
          {children}
        </DrawerSized>
        {!wide && (
          <WidthEdge
            slot="review-drawer-edge"
            label="Width of the changes"
            side="right"
            width={width}
            min={DRAWER.min}
            maxAt={drawerMax}
            measure={drawerWidth}
            onDrag={dragDrawer}
            onDone={dropDrawer}
            onReset={() => keepDrawer(DRAWER.initial)}
            className="-left-1 z-30"
          />
        )}
      </DrawerSized>
    </>,
    host,
  )
}
