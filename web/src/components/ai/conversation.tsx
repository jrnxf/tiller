import { ArrowDownIcon } from "lucide-react"
import * as React from "react"

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller"
import { useScrollMotion } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/**
 * Whether the view follows the end, as the scroller decides it: "end" while
 * it follows, "owner" after the owner scrolled, "jump" after a jump to a
 * message. The scroller does not export its mode, so the conversation keeps
 * this copy, from the same events.
 */
export type ConversationFollow = "end" | "owner" | "jump"

/**
 * What moves the view: a wheel up of the owner on a view that overflows, a
 * touch or a scroll key of the owner that can move the view up, or a scroll
 * up while the owner holds a press on the view, as on its scrollbar, overlay
 * or not ("owner"), a jump to a message ("jump"), a scroll to the end
 * ("end"), and a scroll down that lands at the end ("at-end").
 */
export type FollowEvent = "owner" | "jump" | "end" | "at-end"

/**
 * The next mode, as the scroller sets it (with the patch of the scroller in
 * `patches/`). An owner input that can move the view up stops the follow at
 * once, before the view moves. One that moves down, or that cannot move the
 * view, keeps it (`ownerInput`). A scroll down that lands at the end starts
 * it again, but not after a jump: the jump holds its message until the
 * owner scrolls or something scrolls to the end. Only a scroll down counts,
 * so the late scroll event of a follow scroll does not start the follow
 * again after the owner scrolled up.
 */
export function nextFollow(
  mode: ConversationFollow,
  event: FollowEvent,
): ConversationFollow {
  switch (event) {
    case "owner":
      return "owner"
    case "jump":
      return "jump"
    case "end":
      return "end"
    case "at-end":
      return mode === "owner" ? "end" : mode
  }
}

/**
 * How far from the end the view still counts as at the end, as the scroller
 * counts it (its `scrollEdgeThreshold` default).
 */
export const END_SLACK_PX = 8

// The keys that scroll the view, as the scroller counts them.
const SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
])

// The scroll keys that move the view down. Space moves it up with Shift.
const DOWN_KEYS = new Set(["ArrowDown", "End", "PageDown"])

/** Whether the view can move up: it overflows and is not at its start. */
export function canMoveUp(view: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}): boolean {
  return view.scrollTop > 0.5 && overflows(view)
}

/**
 * Whether the view overflows. A wheel up stops the follow on any view that
 * overflows, also at its start, as in the `use-stick-to-bottom` library.
 */
export function overflows(view: {
  scrollHeight: number
  clientHeight: number
}): boolean {
  return view.scrollHeight - view.clientHeight > 0.5
}

/**
 * What an input of the owner does to the follow: "owner" when it can move
 * the view up, "keep" when it cannot change the place (a wheel down, End or
 * Space at the end, or any input on a thread that does not overflow). A
 * move down while the view follows keeps the follow, as in the
 * `use-stick-to-bottom` library: there only a wheel up on a view that
 * overflows, or a scroll event that moved up, stops it. A move down after
 * a jump to a message ends the jump ("owner"), so a scroll that lands at
 * the end starts the follow again.
 */
export function ownerInput(
  mode: ConversationFollow,
  down: boolean,
  up: boolean,
): "owner" | "keep" {
  if (down) return mode === "end" ? "keep" : "owner"
  return up ? "owner" : "keep"
}

const FollowContext =
  React.createContext<React.RefObject<ConversationFollow> | null>(null)

/**
 * The scroller of a conversation, with the follow mode that
 * `useConversationFollow` reads. Use it with `useConversationScroller`, so a
 * jump to a message counts.
 */
export function ConversationProvider({
  children,
  ...props
}: React.ComponentProps<typeof MessageScrollerProvider>) {
  const follow = React.useRef<ConversationFollow>(
    props.autoScroll === true ? "end" : "owner",
  )
  return (
    <MessageScrollerProvider {...props}>
      <FollowContext value={follow}>{children}</FollowContext>
    </MessageScrollerProvider>
  )
}

/** The scroll moves of the scroller, which also set the follow mode. */
export function useConversationScroller(): ReturnType<
  typeof useMessageScroller
> {
  const scroller = useMessageScroller()
  const followRef = React.use(FollowContext)
  return React.useMemo(() => {
    const note = (event: FollowEvent) => {
      if (followRef !== null) {
        followRef.current = nextFollow(followRef.current, event)
      }
    }
    return {
      scrollToEnd: (options) => {
        note("end")
        return scroller.scrollToEnd(options)
      },
      scrollToStart: (options) => {
        note("owner")
        return scroller.scrollToStart(options)
      },
      scrollToMessage: (id, options) => {
        const moved = scroller.scrollToMessage(id, options)
        if (moved) note("jump")
        return moved
      },
      // The scroller's own mode too: it decides the follow. A scroll up
      // alone does not leave the follow while a follow scroll of the last
      // 180ms runs, so the next entry would scroll back to the end.
      stopFollow: () => {
        note("owner")
        scroller.stopFollow()
      },
    }
  }, [scroller, followRef])
}

/**
 * The follow mode of the view, or null with no `ConversationProvider`. It
 * is a ref, so a resize handler reads the mode of its own frame.
 */
export function useConversationFollow(): React.RefObject<ConversationFollow> | null {
  return React.use(FollowContext)
}

/**
 * Keeps a view that is at the end at the end in the frame that the messages
 * grow. The scroller follows a message that grows only in the frame after
 * (its resize handler waits for an animation frame), so the new text drew
 * one frame under the fold and then the view moved: on the run page, the end
 * of a run moved the view in three steps, and in the thread view, a
 * streamed reply fell up to 34px under the fold for a frame at each growth.
 * The run page and the thread view both call it. A message that comes as a
 * new child already scrolls in its frame. The scroller then finds the view
 * at the end and moves nothing. It moves the view only while the scroller
 * follows the end (`useConversationFollow`). A view that the owner scrolled
 * with a wheel, a touch or a key, that jumped to a message, or that the
 * scroller anchors to a message (its spacer has a height) stays where it is.
 */
export function useEndInFrame(
  content: React.RefObject<HTMLDivElement | null>,
  viewport: React.RefObject<HTMLDivElement | null>,
): void {
  const followRef = React.use(FollowContext)
  React.useLayoutEffect(() => {
    const node = content.current
    const view = viewport.current
    if (node === null || view === null) return
    let height = view.scrollHeight
    const atEnd = () =>
      height - view.scrollTop - view.clientHeight <= END_SLACK_PX
    let end = atEnd()
    const onScroll = () => {
      height = view.scrollHeight
      end = atEnd()
    }
    // Runs after layout and before paint.
    const observer = new ResizeObserver(() => {
      const was = end
      height = view.scrollHeight
      const spacer = node.querySelector<HTMLElement>(
        ":scope > [data-message-scroller-spacer]",
      )
      const follows = followRef === null || followRef.current === "end"
      if (was && follows && (spacer === null || spacer.hidden)) {
        view.scrollTop = height - view.clientHeight
      }
      end = atEnd()
    })
    observer.observe(node)
    view.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      observer.disconnect()
      view.removeEventListener("scroll", onScroll)
    }
  }, [content, viewport, followRef])
}

/**
 * The scroll view of a chat. It follows the newest message while the view
 * is at the end, and stops when the owner scrolls up. It needs a
 * MessageScrollerProvider above it.
 */
export function Conversation({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MessageScroller>) {
  return (
    <MessageScroller
      className={cn("relative min-h-0 flex-1", className)}
      {...props}
    >
      {children}
      <ConversationScrollButton />
    </MessageScroller>
  )
}

export function ConversationContent({
  className,
  children,
  label = "Conversation",
  ref,
  viewportRef,
  roomRef,
  before,
}: {
  className?: string
  children: React.ReactNode
  label?: string
  /**
   * What scrolls above the messages and is not one of them, such as the
   * skeleton of the earlier turns of a thread. The first message stays the
   * first child of the messages, so the scroller keeps the place when
   * messages land above it.
   */
  before?: React.ReactNode
  /** The element that holds the messages, as tall as all of them. */
  ref?: React.Ref<HTMLDivElement>
  /** The element that scrolls. */
  viewportRef?: React.Ref<HTMLDivElement>
  /**
   * An empty part at the end of the messages, which a view shows to keep the
   * messages in place while the space under the view grows (the room of a
   * card that leaves, thread screens issue 33). It is hidden until then.
   * With a room, the free space of a short thread sits above the messages,
   * as with something above them, so the room can take what the messages
   * draw next.
   */
  roomRef?: React.Ref<HTMLDivElement>
}) {
  const followRef = React.use(FollowContext)
  const note = (event: FollowEvent) => {
    if (followRef !== null) {
      followRef.current = nextFollow(followRef.current, event)
    }
  }
  // With something above the messages, the two sit together at the end of
  // the view, as the messages alone do: the free space of a short thread
  // goes above that part, not between it and the messages. An auto margin,
  // not justify-end, so the start of a tall thread stays in reach.
  const above =
    (before !== undefined && before !== null && before !== false) ||
    roomRef !== undefined
  // The scroll position of the last scroll event, or of the moment of an
  // input of the owner that does not move down, so a scroll event can tell a
  // move up or down.
  const lastTop = React.useRef(0)
  // A main-button press on the view itself, such as on its scrollbar, until
  // its release. Its signal removes the window listeners of the release.
  const held = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => held.current?.abort(), [])
  // The finger of a touch at the last touch event, for its direction.
  const touchY = React.useRef<number | null>(null)
  // A wheel can move the view before its event comes, and the scroll event
  // comes after it. So an input that moves down keeps the last position, and
  // its scroll event still reads as a move down, which can land at the end.
  // An input with no direction (a sideways wheel) moves neither way.
  const owner = (view: HTMLElement, down: boolean, up: boolean) => {
    const mode = followRef?.current ?? "end"
    if (ownerInput(mode, down, up) === "keep") return
    if (!down) lastTop.current = view.scrollTop
    note("owner")
  }
  return (
    <MessageScrollerViewport
      ref={viewportRef}
      aria-label={label}
      onWheel={(event) =>
        owner(
          event.currentTarget,
          event.deltaY > 0,
          event.deltaY < 0 && overflows(event.currentTarget),
        )
      }
      onTouchStart={(event) => {
        touchY.current = event.touches[0]?.clientY ?? null
      }}
      onTouchMove={(event) => {
        // A finger that moves down moves the view up.
        const y = event.touches[0]?.clientY ?? null
        const last = touchY.current
        touchY.current = y
        if (y === null || last === null) return
        const view = event.currentTarget
        owner(view, y < last - 0.5, y > last + 0.5 && canMoveUp(view))
      }}
      onKeyDown={(event) => {
        if (!SCROLL_KEYS.has(event.key)) return
        const down =
          DOWN_KEYS.has(event.key) || (event.key === " " && !event.shiftKey)
        owner(
          event.currentTarget,
          down,
          !down && canMoveUp(event.currentTarget),
        )
      }}
      onPointerDown={(event) => {
        // An overlay scrollbar takes no width, so a press on the view itself
        // holds, and a scroll up while it holds is the owner's.
        const view = event.currentTarget
        if (event.button !== 0 || event.target !== view) return
        held.current?.abort()
        const release = new AbortController()
        const end = () => {
          release.abort()
          if (held.current === release) held.current = null
        }
        const on = { capture: true, signal: release.signal }
        window.addEventListener("pointerup", end, on)
        window.addEventListener("pointercancel", end, on)
        // A press can lose its pointerup, out of the window or under a
        // context menu. So a move with no button held ends it. No such move
        // comes during a scrollbar drag.
        window.addEventListener(
          "pointermove",
          (move) => {
            if (move.buttons === 0) end()
          },
          on,
        )
        // A ctrl+press gives a menu of the main button at once, and its drag
        // can go on. So the press stops holding, and a scroll up counts only
        // after a move of the pointer since the last scroll event, and when
        // the view is not at its end after it. A right press or the menu key
        // during a drag gives a menu of another button.
        window.addEventListener(
          "contextmenu",
          (menu) => {
            if (menu.button !== 0 || held.current !== release) return
            held.current = null
            let top = view.scrollTop
            // A move with no button held ends the press, so a move here is
            // a drag. A scroll that the layout makes comes with no move.
            let moved = false
            window.addEventListener(
              "pointermove",
              () => {
                moved = true
              },
              on,
            )
            const scroll = () => {
              const end = view.scrollHeight - view.clientHeight - view.scrollTop
              // The view already moved up, so it counts at its start too.
              if (moved && view.scrollTop < top - 0.5 && end > 0.5) {
                lastTop.current = view.scrollTop
                note("owner")
              }
              moved = false
              top = view.scrollTop
            }
            view.addEventListener("scroll", scroll, { signal: release.signal })
          },
          on,
        )
        held.current = release
        lastTop.current = view.scrollTop
      }}
      onScroll={(event) => {
        const view = event.currentTarget
        const up = view.scrollTop < lastTop.current - 0.5
        const down = view.scrollTop > lastTop.current + 0.5
        lastTop.current = view.scrollTop
        if (held.current !== null && up) note("owner")
        const gap = view.scrollHeight - view.scrollTop - view.clientHeight
        if (gap <= END_SLACK_PX && down) note("at-end")
      }}
      className={cn(
        // `peer`: the Latest button after it hides with its parts while it is
        // covered (`coverConversation`).
        "peer px-4 [--scroll-fade-b-size:min(4rem,15%)] md:px-5 data-covered:[&>*]:invisible",
        // A card over the right side of the view sets its room.
        // oxlint-disable-next-line shadcn/no-restyle, shadcn/no-arbitrary-values -- the padding of the line above plus the room that the page measures
        "md:pr-[calc(1.25rem+var(--card-room,0px))]",
        above && "flex flex-col [&>:first-child]:mt-auto",
      )}
    >
      {before}
      <MessageScrollerContent
        ref={ref}
        className={cn(
          "mx-auto w-full max-w-3xl gap-5 pt-4 pb-8 md:pt-6",
          above && "min-h-0 shrink-0",
          className,
        )}
      >
        {children}
        {/* A panel over the end of the transcript sets its height, so the
            end stays in view: the queue of the composer sets
            --conversation-overlay, and the pinned bar of a run
            --conversation-bar. The margin takes back the gap, so the spacer
            has no size unset. */}
        <div
          aria-hidden
          className="-mt-5 h-[calc(var(--conversation-overlay,0px)+var(--conversation-bar,0px))] shrink-0"
        />
        {roomRef !== undefined && <div ref={roomRef} aria-hidden hidden />}
      </MessageScrollerContent>
    </MessageScrollerViewport>
  )
}

/** One message of the conversation, so the scroller can find it. */
export function ConversationItem({
  id,
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerItem> & { id: string }) {
  return (
    <MessageScrollerItem
      messageId={id}
      className={cn("[content-visibility:visible]", className)}
      {...props}
    />
  )
}

/**
 * The "Latest" pill. It sits in the fade at the bottom of the view while the
 * view is away from the end. It hides while the pinned bar of a run shows,
 * so one control shows above the composer at a time, at every width. It
 * also hides while it lies over the buttons of a step (usePillClear of the
 * run view). It hides with its box kept, so the run view can measure it. It
 * sits above the queue of the composer (--conversation-overlay), which lies
 * over the end of the transcript. Under reduced motion it jumps to the end
 * at once, as the scroller scrolls smooth by default.
 */
/**
 * Hides the messages of a view and its Latest button, or shows them again,
 * such as while a view opens at an older message. They keep their layout, so
 * the view still scrolls and takes the wheel, touch and keys of the owner.
 * An attribute, not a render, so a caller can show them in the same task as
 * a scroll.
 */
export function coverConversation(view: HTMLElement, covered: boolean) {
  view.toggleAttribute("data-covered", covered)
}

export function ConversationScrollButton({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerButton>) {
  const behavior = useScrollMotion()
  return (
    <MessageScrollerButton
      behavior={behavior}
      variant="outline"
      size="sm"
      className={cn(
        // A pill with a solid face and a word, as it sits over the fade.
        // oxlint-disable-next-line shadcn/no-restyle -- the stock button has no pill, and this part runs on the stock ui
        "h-8 gap-1.5 rounded-full px-3 text-xs shadow-sm data-[direction=end]:bottom-[calc(0.75rem+var(--conversation-overlay,0px))] dark:bg-background dark:hover:bg-muted",
        // In the middle of the messages, beside a card over the view.
        "ml-[calc(var(--card-room,0px)/-2)]",
        "peer-data-covered:invisible in-[[data-slot=run-view]:has([data-slot=pinned-bar])]:invisible in-[[data-slot=run-view][data-pill-over-buttons]]:invisible",
        className,
      )}
      {...props}
    >
      <ArrowDownIcon aria-hidden />
      Latest
    </MessageScrollerButton>
  )
}
