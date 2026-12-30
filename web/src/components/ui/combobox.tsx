"use client"

import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"
import { CheckIcon, ChevronsUpDownIcon, SearchIcon } from "lucide-react"

import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

import type React from "react"

export const Combobox: typeof ComboboxPrimitive.Root = ComboboxPrimitive.Root

/**
 * For `autoHighlight`: a row is on as soon as the list opens, the picked one
 * or else the first. The type of Base UI allows this value only on the
 * Autocomplete, but both have the same root, and it takes the value.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the type of the Combobox leaves out a value that its root takes
export const HIGHLIGHT_ON_OPEN = "always" as unknown as boolean

// As the Autocomplete input: the base-nova Input is a single element, so the
// padding for the trigger sits on the field.
export function ComboboxInput({
  className,
  showTrigger = true,
  triggerProps,
  ...props
}: ComboboxPrimitive.Input.Props & {
  showTrigger?: boolean
  ref?: React.Ref<HTMLInputElement>
  triggerProps?: ComboboxPrimitive.Trigger.Props
}): React.ReactElement {
  return (
    <ComboboxPrimitive.InputGroup
      className="relative w-full text-foreground has-disabled:opacity-64"
      data-slot="combobox-input-group"
    >
      <ComboboxPrimitive.Input
        className={cn("h-8", showTrigger && "pe-8", className)}
        data-slot="combobox-input"
        render={<Input />}
        {...props}
      />
      {showTrigger && (
        <ComboboxPrimitive.Trigger
          className="absolute end-0.5 top-1/2 inline-flex size-7 shrink-0 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md border border-transparent opacity-80 outline-none hover:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          data-slot="combobox-trigger"
          {...triggerProps}
        >
          <ComboboxPrimitive.Icon data-slot="combobox-icon">
            <ChevronsUpDownIcon />
          </ComboboxPrimitive.Icon>
        </ComboboxPrimitive.Trigger>
      )}
    </ComboboxPrimitive.InputGroup>
  )
}

/** A button that opens the popup, for a search field inside the popup. */
export const ComboboxTrigger: typeof ComboboxPrimitive.Trigger =
  ComboboxPrimitive.Trigger

/** The search field at the top of a popup that a button opens. */
export function ComboboxSearch({
  className,
  ...props
}: ComboboxPrimitive.Input.Props): React.ReactElement {
  return (
    <div
      data-slot="combobox-search"
      className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-muted-foreground"
    >
      <SearchIcon aria-hidden className="size-4 shrink-0" />
      <ComboboxPrimitive.Input
        className={cn(
          "h-full min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none placeholder:text-muted-foreground",
          className,
        )}
        {...props}
      />
    </div>
  )
}

export function ComboboxPopup({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  ...props
}: ComboboxPrimitive.Popup.Props & {
  align?: ComboboxPrimitive.Positioner.Props["align"]
  sideOffset?: ComboboxPrimitive.Positioner.Props["sideOffset"]
  side?: ComboboxPrimitive.Positioner.Props["side"]
}): React.ReactElement {
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        align={align}
        className="z-50 select-none"
        data-slot="combobox-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <span
          className={cn(
            "relative flex max-h-full max-w-(--available-width) min-w-(--anchor-width) origin-(--transform-origin) rounded-lg border bg-popover shadow-lg/5 transition-[scale,opacity] not-dark:bg-clip-padding before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
            className,
          )}
        >
          <ComboboxPrimitive.Popup
            className="flex max-h-[min(var(--available-height),23rem)] min-w-0 flex-1 flex-col text-foreground"
            data-slot="combobox-popup"
            {...props}
          >
            {children}
          </ComboboxPrimitive.Popup>
        </span>
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  )
}

export function ComboboxList({
  className,
  ...props
}: ComboboxPrimitive.List.Props): React.ReactElement {
  return (
    <ScrollArea overscrollContain scrollbarGutter scrollFade>
      <ComboboxPrimitive.List
        className={cn(
          "not-empty:scroll-py-1 not-empty:p-1 in-data-has-overflow-y:pe-3",
          className,
        )}
        data-slot="combobox-list"
        {...props}
      />
    </ScrollArea>
  )
}

/** An item with a check at the end for the picked value. */
export function ComboboxItem({
  className,
  children,
  ...props
}: ComboboxPrimitive.Item.Props): React.ReactElement {
  return (
    <ComboboxPrimitive.Item
      className={cn(
        "relative flex min-h-8 cursor-default items-center gap-2 rounded-sm py-1 ps-2 pe-8 text-base outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground sm:min-h-7 sm:text-sm data-disabled:pointer-events-none data-disabled:opacity-64",
        className,
      )}
      data-slot="combobox-item"
      {...props}
    >
      {children}
      <ComboboxPrimitive.ItemIndicator
        className="pointer-events-none absolute end-2 flex items-center [&_svg]:size-4"
        data-slot="combobox-item-indicator"
      >
        <CheckIcon />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  )
}

export function ComboboxEmpty({
  className,
  ...props
}: ComboboxPrimitive.Empty.Props): React.ReactElement {
  return (
    <ComboboxPrimitive.Empty
      className={cn(
        "text-center text-base text-muted-foreground not-empty:p-2 sm:text-sm",
        className,
      )}
      data-slot="combobox-empty"
      {...props}
    />
  )
}

export { ComboboxPrimitive }
