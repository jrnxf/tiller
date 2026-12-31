// The page frame of an agent page (notes spec, section 5.5, and issues 06
// and 07). The frame gets `allow-scripts` and never `allow-same-origin`, so
// it keeps an opaque origin: no script in it has the storage, the cookies
// or the window of the app. The page layer and the app talk only by
// `postMessage` (page-messages.ts). The document of the frame
// (page-document.ts) lets only the page layer run.
//
// In a thread, a frame that knows its page takes notes (spec 5.6): a text
// selection in the page, or an element with the Pick switch of the header
// on, shows an "Add note" button. The button opens the note popover, and
// the note goes to the tray. Only the owner sends: a press of Cmd+Enter in
// the popover of the app. No message of the frame sends one.

import { Popover } from "@base-ui/react/popover"
import { addDraftNote } from "@jrnxf/tiller/chat/client"
import { MessageSquarePlusIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { AGENT_FRAME_SANDBOX } from "../../../../desktop/contract"
import { NotePopover } from "./note-popover"
import { pageAnchorOf, pickCopy, type PageRef } from "./page-anchor"
import {
  PAGE_LAYER_PATH,
  pageDocument,
  type PageDocument,
} from "./page-document"
import {
  openPageChannel,
  type PageChannel,
  type PagePick,
} from "./page-messages"
import { NOTE_UI } from "./text-anchor"
import { appDrafts } from "@/api/thread-drafts"
import { useThreadActions } from "@/components/thread/thread-actions"
import { Switch } from "@/components/ui/switch"
import { KEYLESS } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

export type PageFrameProps = {
  /** The HTML of the agent page, as the runner serves it. */
  html: string
  /** The name of the frame, for a screen reader. */
  title: string
  /** The page, for the anchor of a note. With none, the frame takes none. */
  page?: PageRef
  /** Sizes the frame. */
  className?: string
}

/** One agent page in its frame. */
export function PageFrame(props: PageFrameProps): React.ReactElement {
  const threadId = useThreadActions()?.threadId
  // A new nonce for each new page.
  const frameDocument = React.useMemo(
    () =>
      pageDocument(props.html, new URL(PAGE_LAYER_PATH, location.origin).href),
    [props.html],
  )
  if (props.page === undefined || threadId === undefined) {
    return (
      <iframe
        key={frameDocument.srcdoc}
        className={cn("rounded-md border bg-background", props.className)}
        sandbox={AGENT_FRAME_SANDBOX}
        srcDoc={frameDocument.srcdoc}
        title={props.title}
      />
    )
  }
  // A new page gets a new frame, and with it a new channel: a frame that
  // loads a second time loses its channel.
  return (
    <NotedPageFrame
      key={frameDocument.srcdoc}
      frameDocument={frameDocument}
      title={props.title}
      page={props.page}
      className={props.className}
      threadId={threadId}
    />
  )
}

function NotedPageFrame({
  frameDocument,
  title,
  page,
  className,
  threadId,
}: {
  frameDocument: PageDocument
  title: string
  page: PageRef
  className?: string
  threadId: string
}) {
  const actions = useThreadActions()
  const frame = React.useRef<HTMLIFrameElement>(null)
  const channel = React.useRef<PageChannel | null>(null)
  const [picking, setPicking] = React.useState(false)
  // The mode that the layer gets when it is ready.
  const pickingRef = React.useRef(false)
  const [pick, setPick] = React.useState<PagePick | null>(null)
  const [open, setOpen] = React.useState<PagePick | null>(null)
  const pickLabel = React.useId()

  // Open the channel before the frame loads its document: a layout effect
  // runs before the browser loads the srcdoc of a new frame.
  React.useLayoutEffect(() => {
    const element = frame.current
    if (element === null) return
    const opened = openPageChannel({
      frame: element,
      // The key of this component is the document, so the nonce is fixed.
      nonce: frameDocument.nonce,
      window,
      onReady: () => opened.send({ type: "pick-mode", on: pickingRef.current }),
      onPick: setPick,
    })
    channel.current = opened
    return () => {
      opened.close()
      channel.current = null
    }
  }, [frameDocument.nonce])

  function changePicking(on: boolean) {
    pickingRef.current = on
    setPicking(on)
    setPick(null)
    setOpen(null)
    channel.current?.send({ type: "pick-mode", on })
  }

  function add(chosen: PagePick, text: string, send: boolean) {
    // The tray and the composer read the store: flushSync renders them with
    // the note before the form sends, so the note goes with the message.
    flushSync(() =>
      addDraftNote(appDrafts, threadId, {
        text,
        on: pageAnchorOf(page, chosen),
      }),
    )
    setOpen(null)
    setPick(null)
    channel.current?.send({ type: "reset" })
    const field = actions?.field.current
    if (send) field?.closest("form")?.requestSubmit()
    field?.focus()
  }

  const pickPoint = React.useMemo(
    () => (pick === null ? null : pickAnchor(frame, pick)),
    [pick],
  )
  const openPoint = React.useMemo(
    () => (open === null ? null : pickAnchor(frame, open)),
    [open],
  )

  return (
    <div
      data-slot="page-frame"
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-md border bg-background",
        className,
      )}
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b px-3">
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {title}
        </span>
        <div className="flex shrink-0 items-center gap-2 text-xs font-medium">
          <span id={pickLabel}>Pick</span>
          <Switch
            aria-labelledby={pickLabel}
            data-slot="page-pick"
            size="sm"
            checked={picking}
            onCheckedChange={changePicking}
          />
        </div>
      </div>
      <iframe
        ref={frame}
        className="min-h-0 w-full flex-1 bg-background"
        sandbox={AGENT_FRAME_SANDBOX}
        srcDoc={frameDocument.srcdoc}
        title={title}
      />
      {pick !== null && pickPoint !== null && open === null && (
        <AddNoteButton anchor={pickPoint} onOpen={() => setOpen(pick)} />
      )}
      {open !== null && openPoint !== null && (
        <NotePopover
          anchor={openPoint}
          copy={pickCopy(open)}
          mode="add"
          onSubmit={(text, send) => add(open, text, send)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}

/**
 * A point by the end of a pick, for the button and the popover. The rect of
 * the pick is in the viewport of the frame, so it moves by the frame.
 */
function pickAnchor(
  frame: React.RefObject<HTMLIFrameElement | null>,
  pick: PagePick,
) {
  return {
    getBoundingClientRect() {
      const element = frame.current
      if (element === null) return new DOMRect()
      const box = element.getBoundingClientRect()
      const left = box.left + element.clientLeft
      const top = box.top + element.clientTop
      // Keep the point in the frame when the pick runs out of its view.
      const x = clamp(left + pick.rect.x + pick.rect.width, box.left, box.right)
      const y = clamp(top + pick.rect.y, box.top, box.bottom)
      const bottom = clamp(y + pick.rect.height, box.top, box.bottom)
      return new DOMRect(x, y, 0, bottom - y)
    },
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

/** The "Add note" button by the end of a pick. */
function AddNoteButton({
  anchor,
  onOpen,
}: {
  anchor: ReturnType<typeof pickAnchor>
  onOpen: () => void
}) {
  return (
    // The popup takes no focus, so the selection in the frame stays.
    <Popover.Root open modal={false}>
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="isolate z-50"
        >
          <Popover.Popup
            {...{ [NOTE_UI]: "", [KEYLESS]: "" }}
            initialFocus={false}
            finalFocus={false}
            className="rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
          >
            <button
              type="button"
              data-slot="add-note"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onOpen}
              className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <MessageSquarePlusIcon aria-hidden className="size-3.5" />
              Add note
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
