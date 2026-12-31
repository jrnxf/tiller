// The popover of a note (notes spec 5.6 and 5.7): the first line of the
// copy, and a field for the comment. Enter adds the note to the tray.
// Cmd+Enter (Ctrl+Enter off a Mac) adds it and sends the message with all
// its notes. Shift+Enter writes a new line. Escape or Cancel closes it with
// no note.
// The same popover edits the comment of a note from its chip.
import { Popover } from "@base-ui/react/popover"
import { NOTE_LIMITS } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { NOTE_UI } from "./text-anchor"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Textarea } from "@/components/ui/textarea"

type Anchor = NonNullable<Popover.Positioner.Props["anchor"]>

const isMac =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad/i.test(navigator.platform)

export type NotePopoverProps = {
  /** What the popover points at: the end of a selection, or a chip. */
  anchor: Anchor
  /** A line above the copy, as "Lines 2-3" and the path of a diff note. */
  header?: React.ReactNode
  /** The copy of the target. The popover shows its first line. */
  copy: string
  /** "add" for a new note, "edit" for the comment of a note in the tray. */
  mode: "add" | "edit"
  /** The comment so far. */
  text?: string
  /** Hears the words at each change. */
  onText?: (text: string) => void
  /** Why the note cannot be added now. It stands in the place of the copy. */
  blocked?: string | null
  /**
   * What the owner must know of the target now. It takes the place of the
   * copy, so the field does not move under the words. With this prop, also a
   * blank copy has its row.
   */
  over?: string | null
  /**
   * The selection that the field opens with. Null for a field that comes by
   * itself: it takes no focus. With no prop, the words go on at their end.
   */
  caret?: () => readonly [number, number] | null
  /**
   * "fixed" for an anchor that can go far out of the view: an absolute
   * popover there makes the document as tall, and the window scrolls to it.
   */
  positionMethod?: Popover.Positioner.Props["positionMethod"]
  /** The box that the popover stays in. With none, it is the window. */
  within?: Element | null
  /** The comment, for a part that gives it the focus later. */
  fieldRef?: React.RefObject<HTMLTextAreaElement | null>
  /** The ref of the popover, for a part that counts it as its own. */
  boxRef?: (box: HTMLElement) => () => void
  /** False when another part takes the focus as the popover closes. */
  returnsFocus?: boolean
  /** Adds or saves the note. With `send`, the message goes too. */
  onSubmit: (text: string, send: boolean) => void
  /** A press outside on such a part keeps the popover. */
  keepsFor?: (target: Node) => boolean
  /** Closes the popover with no change. */
  onClose: () => void
  /**
   * Escape while the focus is outside, and a comment has new words: they are
   * not lost. With no handler the popover closes.
   */
  onAway?: () => void
  /** Where the popover opens from the anchor. */
  side?: Popover.Positioner.Props["side"]
}

export function NotePopover({
  anchor,
  header,
  copy,
  mode,
  text: given = "",
  onText,
  blocked = null,
  over,
  caret,
  positionMethod,
  within,
  fieldRef,
  boxRef,
  returnsFocus = true,
  onSubmit,
  keepsFor,
  onClose,
  onAway,
  side = "bottom",
}: NotePopoverProps) {
  const [initial] = React.useState(given)
  const [text, setText] = React.useState(initial)
  const ownField = React.useRef<HTMLTextAreaElement>(null)
  const field = fieldRef ?? ownField
  const popup = React.useRef<HTMLDivElement>(null)
  const setPopup = React.useCallback(
    (box: HTMLDivElement) => {
      popup.current = box
      const release = boxRef?.(box)
      return () => {
        popup.current = null
        release?.()
      }
    },
    [boxRef],
  )
  const line = copy.trim().split("\n", 1)[0] ?? ""
  const hasOver = over !== undefined && over !== null
  const keepsRow = over !== undefined && blocked === null
  const action = mode === "add" ? "Add note" : "Save"
  return (
    <Popover.Root
      open
      modal={false}
      onOpenChange={(open, details) => {
        if (open) return
        // A press or a focus outside keeps a new comment that has words, and
        // saves the change of an old one. Escape in the field drops both.
        const away =
          details.reason === "outside-press" || details.reason === "focus-out"
        const outside =
          details.reason === "escape-key" &&
          popup.current?.contains(document.activeElement) !== true
        if (mode === "edit" && (away || outside) && text !== initial) {
          onSubmit(text, false)
          return
        }
        if (away && mode === "add" && text.trim() !== "") return
        if (outside && text.trim() !== "" && onAway !== undefined) {
          onAway()
          return
        }
        const { target } = details.event
        if (away && target instanceof Node && keepsFor?.(target)) return
        onClose()
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side={side}
          align="start"
          sideOffset={6}
          positionMethod={positionMethod}
          collisionBoundary={within ?? undefined}
          collisionPadding={8}
          // The popover stays in view when its line scrolls away.
          sticky
          className="isolate z-50"
        >
          <Popover.Popup
            ref={setPopup}
            {...{ [NOTE_UI]: "" }}
            data-slot="note-popover"
            initialFocus={() => {
              const at =
                caret === undefined
                  ? ([text.length, text.length] as const)
                  : caret()
              if (at !== null) {
                field.current?.setSelectionRange(at[0], at[1])
                // The focus of Base UI scrolls each box around the field.
                field.current?.focus({ preventScroll: true })
              }
              return false
            }}
            finalFocus={returnsFocus ? undefined : false}
            aria-label={mode === "add" ? "Add a note" : "Edit the note"}
            className="flex w-88 max-w-[calc(100vw-16px)] origin-(--transform-origin) flex-col gap-2 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-150 ease-out-strong data-open:animate-in data-open:fade-in-0 data-open:zoom-in-97 motion-reduce:data-open:zoom-in-100"
          >
            {header}
            {blocked !== null && (
              <p role="status" className="text-xs text-attn">
                {blocked}
              </p>
            )}
            {hasOver && (
              <p role="status" data-slot="note-over" className="text-xs">
                {over}
              </p>
            )}
            {!hasOver && (line !== "" || keepsRow) && (
              <p
                data-slot="note-popover-copy"
                className="min-h-lh truncate border-l-2 border-note-line pl-2 text-xs text-muted-foreground"
              >
                {line}
              </p>
            )}
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                // The popup is portaled, but in the React tree it can sit
                // inside the composer form (a chip of the tray): a submit
                // that bubbles there sends the message.
                event.stopPropagation()
                if (blocked === null) onSubmit(text, false)
              }}
            >
              <Textarea
                ref={field}
                value={text}
                onChange={(event) => {
                  setText(event.target.value)
                  onText?.(event.target.value)
                }}
                maxLength={NOTE_LIMITS.comment}
                rows={2}
                placeholder="Add a comment"
                aria-label="Comment"
                className="max-h-40 min-h-14 resize-none"
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey) return
                  if (event.nativeEvent.isComposing) return
                  event.preventDefault()
                  if (blocked !== null) return
                  onSubmit(text, event.metaKey || event.ctrlKey)
                }}
              />
              <div className="flex items-center justify-end gap-2">
                <span className="mr-auto hidden items-center gap-1 text-xs whitespace-nowrap text-muted-foreground pointer-fine:flex">
                  <Kbd>{isMac ? "⌘" : "Ctrl"}</Kbd>
                  <Kbd>Enter</Kbd>
                  adds and sends
                </span>
                {/* A phone has no Escape, and a press outside keeps a
                    comment with words: Cancel is the way out there. */}
                <Popover.Close
                  render={<Button type="button" variant="ghost" size="sm" />}
                >
                  Cancel
                </Popover.Close>
                <Button type="submit" size="sm" disabled={blocked !== null}>
                  {action}
                </Button>
              </div>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
