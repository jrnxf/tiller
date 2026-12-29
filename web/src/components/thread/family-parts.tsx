// The parts that the Tree and the Timeline of a thread share (thread family
// spec 5): the mark of a state, and the button of one item.
import {
  familyName,
  type FamilyState,
  type FamilySubagent,
  type FamilyThread,
} from "@jrnxf/tiller/chat/client"
import { CheckIcon, MinusIcon, XIcon } from "lucide-react"
import * as React from "react"

import { cn } from "@/lib/utils"

export type FamilyPart = FamilyThread | FamilySubagent

/** What a view of the family gets. Each view draws `family` as it is. */
export type FamilyViewProps = {
  family: {
    parent: FamilyThread
    children: readonly FamilyThread[]
  }
  now: number
  /** The key of the selected item. */
  selected: string
  onSelect: (key: string) => void
  /** Opens the item in its thread, as the button of the footer. */
  onOpen: (item: FamilyPart) => void
}

/** The width of an element, before the first paint and at each change. */
export function useWidth(
  ref: React.RefObject<HTMLElement | null>,
): number | null {
  const [width, setWidth] = React.useState<number | null>(null)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    const read = () => setWidth(element.clientWidth)
    read()
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** The mark of a state. A finished part is quiet: most of a run is that. */
export function FamilyMark({
  state,
  small = false,
}: {
  state: FamilyState
  small?: boolean
}) {
  const size = small ? "size-3" : "size-3.5"
  if (state === "failed") {
    return <XIcon aria-hidden className={cn("shrink-0 text-fail", size)} />
  }
  if (state === "finished") {
    return (
      <CheckIcon
        aria-hidden
        className={cn("shrink-0 text-muted-foreground", size)}
      />
    )
  }
  if (state === "stopped") {
    return (
      <MinusIcon
        aria-hidden
        className={cn("shrink-0 text-muted-foreground", size)}
      />
    )
  }
  return (
    <span
      aria-hidden
      className={cn("flex shrink-0 items-center justify-center", size)}
    >
      <span
        className={cn(
          "rounded-full",
          state === "needs"
            ? "size-2 bg-attn"
            : "animate-spin-slow border border-dashed border-live motion-reduce:animate-none",
          state !== "needs" && (small ? "size-2.5" : "size-3"),
        )}
      />
    </span>
  )
}

/**
 * The button of one item. The view is one tab stop: only the selected item
 * takes Tab, and the focus and the selection are one. Enter opens the item,
 * as the footer does.
 */
export function FamilyButton({
  item,
  now,
  selected,
  onSelect,
  onOpen,
  onMove,
  ...props
}: Pick<FamilyViewProps, "now" | "selected" | "onSelect" | "onOpen"> & {
  item: FamilyPart
  /** The item that a key goes to from this one, or null to do nothing. */
  onMove: (from: string, key: string) => string | null
} & Omit<React.ComponentProps<"button">, "onSelect">) {
  const on = item.key === selected
  return (
    <button
      type="button"
      data-family-item={item.key}
      aria-label={familyName(item, now)}
      aria-current={on || undefined}
      tabIndex={on ? 0 : -1}
      title={item.title}
      onClick={() => onSelect(item.key)}
      onFocus={() => onSelect(item.key)}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
          return
        }
        if (event.key === "Enter") {
          event.preventDefault()
          onOpen(item)
          return
        }
        const to = onMove(item.key, event.key)
        if (to === null) return
        event.preventDefault()
        // The focus takes the selection with it.
        event.currentTarget
          .closest("[data-family]")
          ?.querySelector<HTMLElement>(`[data-family-item="${CSS.escape(to)}"]`)
          ?.focus()
      }}
      {...props}
    />
  )
}
