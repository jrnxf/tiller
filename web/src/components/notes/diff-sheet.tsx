// The short sheet of a diff pick on a phone (notes issue 09). A tap on a
// row picks it, and this sheet opens at the bottom with 48px buttons: move
// the pick a line up or down, add the next line to it, or add a note. The
// keyboard opens only after "Add a note". The sheet has no backdrop, so the
// rows above it stay in view and take a tap.
import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer"
import { NOTE_LIMITS } from "@jrnxf/tiller/chat/protocol"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ListPlusIcon,
  MessageSquarePlusIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { NOTE_UI } from "./text-anchor"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Textarea } from "@/components/ui/textarea"

/** What the sheet shows of a pick. */
export type SheetPick = {
  /** The file and the rows of the pick. */
  id: string
  /** "Line 2" or "Lines 2-3". */
  name: string
  /** The path of the file. */
  file: string
  /** The first picked line. */
  quote: string
  /** The pick can move one line up, one line down, or take the next line. */
  can: { up: boolean; down: boolean; next: boolean }
}

export type DiffSheetProps = {
  /** False with no pick and during a drag: the sheet slides out. */
  open: boolean
  /** The pick, or null after a drop. */
  pick: SheetPick | null
  /** True after "Add a note": the sheet shows the field. */
  composing: boolean
  onUp: () => void
  onDown: () => void
  onNext: () => void
  /** With the words that the field has. */
  onCompose: (composing: boolean, text: string) => void
  /** The words that wait for this pick, and each change of them. */
  words: () => string
  onWords: (text: string) => void
  /** Where the field takes the focus as it opens. Null for no focus. */
  caret: () => readonly [number, number] | null
  /** The note came here by itself, so the sheet stands and does not slide. */
  came: () => boolean
  fieldRef: React.RefObject<HTMLTextAreaElement | null>
  /** Why the note cannot be added now. */
  blocked: string | null
  /** What the owner must know of the file now, in the place of the quote. */
  over: string | null
  /** Drops the pick: the ✕, or a swipe down or Escape at the buttons. */
  onClear: () => void
  onAdd: (text: string) => void
  /** The popup, so a press in it does not count as a press outside. */
  sheetRef: React.Ref<HTMLDivElement>
}

export function DiffSheet(props: DiffSheetProps) {
  // While the sheet slides out, it shows the last pick and the last step.
  const [shown, setShown] = React.useState(props.pick)
  const [composing, setComposing] = React.useState(props.composing)
  const [text, setText] = React.useState(props.words)
  // A step of the pick from the sheet keeps the draft. A new pick, by a tap
  // on another row or after a drop, starts with the words that wait: none.
  const [stepped, setStepped] = React.useState(false)
  const [dropped, setDropped] = React.useState(props.pick === null)
  if (props.pick !== null && props.pick !== shown) {
    if (dropped || (!stepped && props.pick.id !== shown?.id)) {
      setText(props.words())
    }
    setShown(props.pick)
    if (stepped) setStepped(false)
    if (dropped) setDropped(false)
  }
  if (props.pick === null && !dropped) setDropped(true)
  if (props.open && props.composing !== composing) {
    setComposing(props.composing)
  }
  function step(move: () => void) {
    return () => {
      setStepped(true)
      move()
    }
  }
  return (
    <Drawer
      open={props.open}
      modal={false}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (open) return
        // In the field, Escape or a swipe steps back to the buttons and
        // keeps the text, as the Escape of the gutter does.
        if (props.composing) props.onCompose(false, text)
        else props.onClear()
      }}
    >
      {/* It keeps the field above a software keyboard. */}
      <DrawerPrimitive.VirtualKeyboardProvider>
        {shown !== null && (
          <DiffSheetContent
            {...props}
            composing={props.open ? props.composing : composing}
            onUp={step(props.onUp)}
            onDown={step(props.onDown)}
            onNext={step(props.onNext)}
            pick={shown}
            text={text}
            setText={(next) => {
              setText(next)
              props.onWords(next)
            }}
          />
        )}
      </DrawerPrimitive.VirtualKeyboardProvider>
    </Drawer>
  )
}

function DiffSheetContent({
  pick,
  text,
  setText,
  ...props
}: Omit<DiffSheetProps, "pick"> & {
  pick: SheetPick
  text: string
  setText: (text: string) => void
}) {
  // "Cancel" goes with its press, so the button that opened the field gets
  // the focus back.
  const opener = React.useRef<HTMLButtonElement>(null)
  const { open, composing } = props
  const [stands, setStands] = React.useState(props.came)
  // The next pick slides in.
  if (!open && stands) setStands(false)
  const composed = React.useRef(composing)
  React.useEffect(() => {
    if (composed.current && !composing && open)
      opener.current?.focus({ preventScroll: true })
    composed.current = composing
  }, [composing, open])
  const { caret, fieldRef } = props
  const onField = React.useCallback(
    (field: HTMLTextAreaElement) => {
      fieldRef.current = field
      const at = caret()
      if (at !== null) {
        field.focus({ preventScroll: true })
        field.setSelectionRange(at[0], at[1])
      }
      return () => {
        fieldRef.current = null
      }
    },
    [caret, fieldRef],
  )
  return (
    <DrawerContent
      ref={props.sheetRef}
      backdrop={false}
      {...{ [NOTE_UI]: "" }}
      data-slot="diff-sheet"
      // The sheet is a part of the page, not a dialog that takes it over.
      initialFocus={false}
      stands={stands}
    >
      {/* While the sheet slides out, its buttons take no tap. */}
      <DrawerBody inert={!props.open}>
        <div className="flex min-w-0 items-center gap-2">
          <DrawerTitle className="mt-0 whitespace-nowrap">
            {pick.name}
          </DrawerTitle>
          <DrawerDescription className="min-w-0">
            <span className="block truncate font-mono meta-size">
              {pick.file}
            </span>
          </DrawerDescription>
          {!props.composing && (
            <Button
              type="button"
              variant="ghost"
              size="touch"
              aria-label="Drop the pick"
              onClick={props.onClear}
              className="-mr-2.5 ml-auto"
            >
              <XIcon className="size-[18px]" />
            </Button>
          )}
        </div>
        {props.blocked !== null && (
          <p role="status" className="text-xs text-attn">
            {props.blocked}
          </p>
        )}
        {props.over !== null && (
          <p role="status" data-slot="note-over" className="text-xs">
            {props.over}
          </p>
        )}
        {props.over === null &&
          (pick.quote !== "" || props.blocked === null) && (
            <p className="min-h-lh truncate border-l-2 border-note-line pl-2 font-mono text-xs text-muted-foreground">
              {pick.quote}
            </p>
          )}
        {props.composing ? (
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(event) => {
              event.preventDefault()
              // The sheet is portaled, but in the React tree it sits in the
              // thread: a submit that bubbles to the composer sends it.
              event.stopPropagation()
              if (props.blocked === null) props.onAdd(text)
            }}
          >
            <Textarea
              ref={onField}
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={NOTE_LIMITS.comment}
              rows={3}
              placeholder="Add a comment"
              aria-label="Comment"
              className="max-h-40 min-h-19 resize-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                size="touch"
                onClick={() => props.onCompose(false, text)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="touch"
                disabled={props.blocked !== null}
              >
                Add note
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={!pick.can.up}
              onClick={props.onUp}
            >
              <ArrowUpIcon className="size-[18px]" />
              Line above
            </Button>
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={!pick.can.down}
              onClick={props.onDown}
            >
              <ArrowDownIcon className="size-[18px]" />
              Line below
            </Button>
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={!pick.can.next}
              onClick={props.onNext}
            >
              <ListPlusIcon className="size-[18px]" />
              Add next line
            </Button>
            <Button
              ref={opener}
              type="button"
              size="touch"
              onClick={() => props.onCompose(true, text)}
            >
              <MessageSquarePlusIcon className="size-[18px]" />
              Add a note
            </Button>
          </div>
        )}
      </DrawerBody>
    </DrawerContent>
  )
}

/**
 * Scrolls the rows so the picked rows stay above the sheet. It reads the
 * height of the sheet, not its box, as the sheet may still slide in.
 */
export function keepAboveSheet(
  top: HTMLElement,
  bottom: HTMLElement,
  sheet: HTMLElement,
  /** False: rows that are out of the view stay there. */
  brings: boolean,
) {
  const scroller = scrollParent(bottom)
  if (scroller === null) return
  const view = scroller.getBoundingClientRect()
  const isOut =
    bottom.getBoundingClientRect().bottom <= view.top ||
    top.getBoundingClientRect().top >= view.bottom
  if (isOut && !brings) return
  const edge = window.innerHeight - sheet.offsetHeight
  const low = bottom.getBoundingClientRect().bottom
  if (low > edge - 24) {
    scroller.scrollTop += low - (edge - 48)
    return
  }
  const high = top.getBoundingClientRect().top
  const start = scroller.getBoundingClientRect().top
  if (high < start + 8) scroller.scrollTop -= start + 48 - high
}

/** Stops the pending shrink of a closed sheet, for each box that scrolls rows. */
const shrinking = new WeakMap<HTMLElement, () => void>()

/**
 * Gives the last rows room to rise above the sheet: the box that scrolls the
 * rows gets a bottom padding of the height of the sheet and the gap that
 * keepAboveSheet keeps, also when the sheet grows. It returns the release:
 * as the sheet slides out, the rows stay where they are, and the room
 * shrinks only as they scroll up.
 */
export function roomForSheet(row: HTMLElement, sheet: HTMLElement) {
  const room = () => `${sheet.offsetHeight + 48}px`
  for (let at = row.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (overflowY !== "auto" && overflowY !== "scroll") continue
    // The room of the last sheet may still shrink: this sheet takes it over,
    // and the padding of the box is the one from before that room.
    shrinking.get(at)?.()
    const before = at.dataset.sheetRoom ?? at.style.paddingBottom
    at.style.paddingBottom = room()
    // A box that grows with the rows, as a box that scrolls them sideways
    // does, does not scroll them up: the box that does is further out.
    if (at.scrollHeight <= at.clientHeight) {
      at.style.paddingBottom = before
      delete at.dataset.sheetRoom
      continue
    }
    const scroller = at
    scroller.dataset.sheetRoom = before
    const observer = new ResizeObserver(() => {
      scroller.style.paddingBottom = room()
    })
    observer.observe(sheet)
    return () => {
      observer.disconnect()
      const stop = () => {
        scroller.removeEventListener("scroll", shrink)
        shrinking.delete(scroller)
      }
      const end = () => {
        stop()
        scroller.style.paddingBottom = before
        delete scroller.dataset.sheetRoom
      }
      // The room keeps only the part below the rows in view. With the rows
      // gone, as after an unmount, the room goes at once.
      function shrink() {
        if (!row.isConnected) {
          end()
          return
        }
        const top = scroller.scrollTop
        scroller.style.paddingBottom = before
        const over = top + scroller.clientHeight - scroller.scrollHeight
        if (over < 1) {
          end()
          return
        }
        const own = Number.parseFloat(getComputedStyle(scroller).paddingBottom)
        scroller.style.paddingBottom = `${(own || 0) + over}px`
        scroller.scrollTop = top
      }
      shrinking.set(scroller, stop)
      scroller.addEventListener("scroll", shrink, { passive: true })
      shrink()
    }
  }
  return () => {}
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      at.scrollHeight > at.clientHeight
    ) {
      return at
    }
  }
  return null
}
