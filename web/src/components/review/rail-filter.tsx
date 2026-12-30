// The row above the tree of the rail (review screen spec 3.7): the filter by
// name, and "Hide viewed". Both leave files out of the rail and the scroll.
import { EyeOffIcon, SearchIcon, XIcon } from "lucide-react"
import * as React from "react"

import { ICON, IconButton } from "./header"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

const KEY = keyRow("review-filter").chord

export function RailFilter({
  field,
  filter,
  onFilter,
  hides,
  onHide,
  onEnter,
  onDown,
  onLeave,
  touch = false,
}: {
  field: React.RefObject<HTMLInputElement | null>
  filter: string
  onFilter: (filter: string) => void
  /** The viewed files are hidden. */
  hides: boolean
  onHide: (hides: boolean) => void
  /** Enter: goes to the first file that shows. */
  onEnter: () => void
  /** The down arrow: goes to the tree. */
  onDown: () => void
  /** Escape: the field is empty, and the focus goes to the diffs. */
  onLeave: () => void
  /** 44px inside the border, for a thumb, with no key. */
  touch?: boolean
}) {
  const onKeyDown = (event: React.KeyboardEvent) => {
    // The keys of an input method belong to the word that it makes.
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") onEnter()
    else if (event.key === "ArrowDown") onDown()
    else if (event.key === "Escape") onLeave()
    else return
    // Escape stops here: the next one closes the review.
    event.preventDefault()
  }
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1",
        !touch && "px-2 pt-2.5 pb-1.5",
      )}
    >
      <InputGroup
        size={touch ? "default" : "sm"}
        className={cn("min-w-0 flex-1", touch && "h-11.5")}
      >
        <InputGroupAddon>
          <SearchIcon aria-hidden className="size-3.5" />
        </InputGroupAddon>
        <InputGroupInput
          ref={field}
          aria-label="Filter the files"
          aria-keyshortcuts={keyAria(KEY)}
          placeholder="Filter files"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          className={cn(touch && "h-full")}
          value={filter}
          onChange={(event) => onFilter(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <InputGroupAddon align="inline-end">
          {filter === "" ? (
            !touch && <Kbd size="sm">{keyLabel(KEY)}</Kbd>
          ) : (
            <InputGroupButton
              size="icon-xs"
              aria-label="Clear the filter"
              title="Clear the filter"
              className={cn(touch && "-mr-2 size-11")}
              onClick={() => {
                onFilter("")
                field.current?.focus()
              }}
            >
              <XIcon />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
      <IconButton
        label={hides ? "Show the viewed files" : "Hide the viewed files"}
        aria-pressed={hides}
        onClick={() => onHide(!hides)}
        data-slot="review-hide-viewed"
        className={cn(touch && "size-11")}
      >
        <EyeOffIcon className={cn(touch ? "size-5" : "size-3.5", ICON)} />
      </IconButton>
    </div>
  )
}
