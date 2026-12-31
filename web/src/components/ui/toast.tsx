"use client"

import { Toast as ToastPrimitive } from "@base-ui/react/toast"
import { XIcon } from "lucide-react"
import * as React from "react"

import { buttonVariants } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { keyLabel, keyRow, matchesKey } from "@/lib/keys"
import { isTextTarget } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

export type ToastData = {
  /** The action takes back an act: ⌘Z presses it too, and its key shows. */
  undo?: boolean
}

/**
 * The one toast manager of the app. Code outside React (a mutation callback)
 * adds a toast with `toast.add`, and `Toaster` shows it.
 */
export const toast = ToastPrimitive.createToastManager<ToastData>()

/** When the page last took typed text, from `performance.now()`. */
let typedAt = -Infinity

/**
 * ⌘Z presses the Undo of the newest toast that offers one. In a text field
 * the field keeps ⌘Z for its own text once the owner types after the toast
 * shows, so ⌘Z takes back the newest act either way.
 */
function useUndoKey(
  toasts: ReturnType<
    typeof ToastPrimitive.useToastManager<ToastData>
  >["toasts"],
  actions: Map<string, HTMLButtonElement>,
  shownAt: Map<string, number>,
) {
  React.useEffect(() => {
    const onInput = () => {
      typedAt = performance.now()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (!matchesKey(event, "undo-toast")) return
      const newest = toasts.find(
        (item) =>
          item.data?.undo === true && item.transitionStatus !== "ending",
      )
      if (newest === undefined) return
      const button = actions.get(newest.id)
      if (button === undefined) return
      const since = shownAt.get(newest.id) ?? Infinity
      if (isTextTarget(event.target) && typedAt > since) return
      event.preventDefault()
      button.click()
    }
    document.addEventListener("input", onInput, true)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("input", onInput, true)
      document.removeEventListener("keydown", onKey)
    }
  }, [toasts, actions, shownAt])
}

function ToastList() {
  const { toasts } = ToastPrimitive.useToastManager<ToastData>()
  const [actions] = React.useState(() => new Map<string, HTMLButtonElement>())
  const [shownAt] = React.useState(() => new Map<string, number>())
  React.useEffect(() => {
    const ids = new Set(toasts.map((item) => item.id))
    for (const item of toasts) {
      if (!shownAt.has(item.id)) shownAt.set(item.id, performance.now())
    }
    for (const id of shownAt.keys()) if (!ids.has(id)) shownAt.delete(id)
  }, [toasts, shownAt])
  useUndoKey(toasts, actions, shownAt)
  const undoKey = keyLabel(keyRow("undo-toast").chord)
  return toasts.map((item) => (
    <ToastPrimitive.Root
      key={item.id}
      toast={item}
      data-slot="toast"
      className={cn(
        "pointer-events-auto flex w-full items-center gap-2 rounded-lg bg-popover py-2 pr-2 pl-3.5 text-[0.8125rem] leading-5 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden",
        "transition-[opacity,translate,height,padding,margin] duration-150 data-ending-style:translate-y-2 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0",
        // A toast that leaves gives back its room (its height, and the gap
        // when a toast sits above it) as it fades, so the toasts above it
        // slide down and do not jump when it unmounts. Base UI clears
        // --toast-height on a toast that leaves, so the height animates from
        // auto, which needs interpolate-size. A browser without it would drop
        // the height in one frame at full opacity, so there the toast keeps
        // the plain fade and slide.
        "[interpolate-size:allow-keywords] supports-[interpolate-size:allow-keywords]:data-ending-style:h-0 supports-[interpolate-size:allow-keywords]:data-ending-style:overflow-hidden supports-[interpolate-size:allow-keywords]:data-ending-style:py-0 supports-[interpolate-size:allow-keywords]:not-first:data-ending-style:-mt-2",
        "data-limited:hidden",
      )}
    >
      <ToastPrimitive.Content className="min-w-0 flex-1">
        <ToastPrimitive.Title className="truncate font-medium num" />
        <ToastPrimitive.Description className="text-xs text-muted-foreground" />
      </ToastPrimitive.Content>
      {item.actionProps && (
        <ToastPrimitive.Action
          ref={(button) => {
            if (button === null) actions.delete(item.id)
            else actions.set(item.id, button)
          }}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          // Base UI puts the children of `actionProps` over our own, so the
          // key goes in through `render`.
          render={(props) => (
            <button type="button" {...props}>
              {props.children}
              {item.data?.undo === true && (
                <Kbd className="-mr-1">{undoKey}</Kbd>
              )}
            </button>
          )}
        />
      )}
      <ToastPrimitive.Close
        aria-label="Close"
        className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
      >
        <XIcon />
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  ))
}

/**
 * The toasts, at the bottom right on a wide screen and the bottom on a phone.
 * They sit one layer over the dialogs (z-50): a dialog mounts later, so on the
 * same layer the open Settings would hide a toast of its own.
 */
export function Toaster({ children }: { children?: React.ReactNode }) {
  return (
    <ToastPrimitive.Provider toastManager={toast} limit={3}>
      {children}
      <ToastPrimitive.Portal>
        <ToastPrimitive.Viewport
          data-slot="toast-viewport"
          // A bar at the bottom of the page keeps its buttons free.
          className="pointer-events-none fixed inset-x-4 bottom-4 z-60 mb-[var(--toast-room,0px)] flex flex-col gap-2 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-88"
        >
          <ToastList />
        </ToastPrimitive.Viewport>
      </ToastPrimitive.Portal>
    </ToastPrimitive.Provider>
  )
}
