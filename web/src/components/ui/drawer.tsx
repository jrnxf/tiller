import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer"
import * as React from "react"

import { NestedBackdropContext } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

// A bottom sheet of the phone on the Base UI Drawer: it follows the finger
// and a swipe down closes it.

function Drawer({ ...props }: DrawerPrimitive.Root.Props) {
  return <DrawerPrimitive.Root data-slot="drawer" {...props} />
}

function DrawerTrigger({ ...props }: DrawerPrimitive.Trigger.Props) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />
}

function DrawerClose({ ...props }: DrawerPrimitive.Close.Props) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />
}

function DrawerContent({
  className: given,
  children,
  backdrop = true,
  stands = false,
  ...props
}: DrawerPrimitive.Popup.Props & {
  /** False for a sheet that keeps the page above it in view and in reach. */
  backdrop?: boolean
  /** True for a sheet that was on the page before: it opens with no motion. */
  stands?: boolean
}) {
  // With no backdrop, an edge keeps the sheet apart from the page under it,
  // also in the dark theme, where the shadow does not show.
  const className = backdrop ? given : cn("ring-1 ring-border", given)
  return (
    <DrawerPrimitive.Portal>
      {backdrop && (
        <DrawerPrimitive.Backdrop
          data-slot="drawer-overlay"
          className="fixed inset-0 z-50 bg-black/35 opacity-[calc(1-var(--drawer-swipe-progress,0))] transition-opacity duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:opacity-0 data-starting-style:opacity-0 data-swiping:duration-0"
        />
      )}
      <DrawerPrimitive.Viewport
        data-slot="drawer-viewport"
        className="pointer-events-none fixed inset-0 z-50 flex items-end"
      >
        <DrawerPrimitive.Popup
          data-slot="drawer-content"
          className={cn(
            "pointer-events-auto relative flex max-h-[85dvh] w-full [transform:translateY(var(--drawer-swipe-movement-y,0px))] flex-col rounded-t-[14px] bg-background text-sm text-foreground shadow-[0_-10px_30px_-10px_rgb(0_0_0/0.3)] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] outline-none data-ending-style:[transform:translateY(100%)] data-ending-style:duration-[calc(var(--drawer-swipe-strength,1)*300ms)] data-starting-style:[transform:translateY(100%)] data-swiping:duration-0",
            // With reduced motion the sheet fades in its place. It still
            // follows the finger. The fade waits for `data-closed`: at the
            // release of a swipe the drawer has the ending style before its
            // owner closes it, or keeps it open.
            "motion-reduce:transition-opacity motion-reduce:data-ending-style:[transform:translateY(var(--drawer-swipe-movement-y,0px))] motion-reduce:data-ending-style:duration-200 motion-reduce:data-starting-style:[transform:none] motion-reduce:data-starting-style:opacity-0 motion-reduce:data-closed:opacity-0",
            stands &&
              "data-starting-style:[transform:none] motion-reduce:data-starting-style:opacity-100",
            className,
          )}
          {...props}
        >
          <div
            aria-hidden
            data-slot="drawer-grab"
            className="mx-auto mt-2 h-[5px] w-9 shrink-0 rounded-full bg-foreground/10"
          />
          <NestedBackdropContext value>{children}</NestedBackdropContext>
        </DrawerPrimitive.Popup>
      </DrawerPrimitive.Viewport>
    </DrawerPrimitive.Portal>
  )
}

function DrawerBody({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Content>) {
  return (
    <DrawerPrimitive.Content
      data-slot="drawer-body"
      className={cn(
        "flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-[max(1.25rem,env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    />
  )
}

function DrawerTitle({ className, ...props }: DrawerPrimitive.Title.Props) {
  return (
    <DrawerPrimitive.Title
      data-slot="drawer-title"
      className={cn(
        "mt-1 text-[17px] font-semibold text-foreground",
        className,
      )}
      {...props}
    />
  )
}

function DrawerDescription({
  className,
  ...props
}: DrawerPrimitive.Description.Props) {
  return (
    <DrawerPrimitive.Description
      data-slot="drawer-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Drawer,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerBody,
  DrawerTitle,
  DrawerDescription,
}
