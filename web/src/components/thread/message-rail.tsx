// The rail at the left of a thread: one dash for each message of the owner,
// as in T3 Code. A dash is bright while its turn shows. A hover shows the
// message and the answer, and a click goes there. In a chat with no room at
// its side the rail shows only while the pointer or the focus is on it, so
// it covers no text. A phone has no rail.
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react"
import * as React from "react"

import { useConversationScroller } from "@/components/ai/conversation"
import { Button } from "@/components/ui/button"
import {
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@/components/ui/message-scroller"
import { Skeleton } from "@/components/ui/skeleton"
import { useScrollMotion } from "@/hooks/use-media-query"
import {
  dashOf,
  placeAt,
  railCard,
  railMessages,
  railSize,
  shownPlaces,
  type ItemOf,
  type RailMessage,
} from "@/lib/message-rail"
import { cn } from "@/lib/utils"

import type { EarlierTurns, ThreadTurn } from "@jrnxf/tiller/chat/client"

/** The left of the rail, and the least gutter that holds it. */
const RAIL_LEFT = 32
const WIDE_GUTTER = 46
/** The rail in a narrow chat, clear of the edge of the sidebar. */
const NARROW_LEFT = 5

/** The height of the view, and its free space at the left of the messages. */
function useRoom(
  viewport: React.RefObject<HTMLElement | null>,
  content: React.RefObject<HTMLElement | null>,
) {
  const [room, setRoom] = React.useState({ height: 0, gutter: 0 })
  React.useLayoutEffect(() => {
    const view = viewport.current
    const column = content.current
    if (view === null || column === null) return
    const measure = () => {
      const pad = Number.parseFloat(getComputedStyle(column).paddingLeft) || 0
      const next = {
        height: view.clientHeight,
        gutter: Math.floor(
          column.getBoundingClientRect().left -
            view.getBoundingClientRect().left +
            pad,
        ),
      }
      setRoom((now) =>
        now.height === next.height && now.gutter === next.gutter ? now : next,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    return () => observer.disconnect()
  }, [viewport, content])
  return room
}

/** The frames with no move that end a smooth jump. */
const STILL_FRAMES = 6

/**
 * Whether a smooth jump of the rail runs. No page of earlier turns may land
 * then: the browser scrolls to a fixed offset, and a page above moves the
 * message away from it. The view then loads page after page. Not each
 * browser has `scrollend`, so a view that is still ends the jump.
 */
export function useSmoothJump(viewport: React.RefObject<HTMLElement | null>) {
  const [jumping, setJumping] = React.useState(false)
  React.useEffect(() => {
    const view = viewport.current
    if (!jumping || view === null) return
    let last = view.scrollTop
    let still = 0
    let frame = requestAnimationFrame(function check() {
      still = view.scrollTop === last ? still + 1 : 0
      last = view.scrollTop
      if (still >= STILL_FRAMES) setJumping(false)
      else frame = requestAnimationFrame(check)
    })
    return () => cancelAnimationFrame(frame)
  }, [jumping, viewport])
  return [jumping, setJumping] as const
}

export function MessageRail({
  turns,
  itemOf,
  earlier,
  paused,
  viewport,
  content,
  onJump,
}: {
  turns: readonly ThreadTurn[]
  itemOf: ItemOf
  /** The turns before the tail, which have a dash and load on demand. */
  earlier: EarlierTurns | null
  /** The view opens at a kept message, or a smooth jump runs: no page loads. */
  paused: boolean
  viewport: React.RefObject<HTMLDivElement | null>
  content: React.RefObject<HTMLDivElement | null>
  /** Runs before a jump: the place is the owner's from then on. */
  onJump: (smooth: boolean) => void
}) {
  const messages = React.useMemo(
    () => railMessages(turns, itemOf),
    [turns, itemOf],
  )
  const count = messages.length + (earlier?.count ?? 0)
  const { visibleMessageIds } = useMessageScrollerVisibility()
  const scrollable = useMessageScrollerScrollable()
  const { scrollToMessage, scrollToStart, scrollToEnd } =
    useConversationScroller()
  const motion = useScrollMotion()
  const { height: viewHeight, gutter } = useRoom(viewport, content)
  // Both count from the end, so a page that lands above changes neither.
  const [active, setActive] = React.useState<number | null>(null)
  const [wanted, setWanted] = React.useState<number | null>(null)

  const messageAt = (back: number): RailMessage | undefined =>
    messages[messages.length - 1 - back]
  /** Starts a jump. While a page loads, the jump is instant. */
  const start = (atOnce = false) => {
    const behavior =
      atOnce || earlier?.loading === true ? ("auto" as const) : motion
    onJump(behavior === "smooth")
    return behavior
  }
  const jump = (back: number, atOnce = false) => {
    const message = messageAt(back)
    if (message === undefined) {
      // Its turn has not loaded: the jump comes after its page.
      setWanted(back)
      return
    }
    setWanted(null)
    scrollToMessage(message.id, { align: "start", behavior: start(atOnce) })
  }

  // The pages up to the message that the owner points at, or clicked.
  const far = Math.max(active ?? -1, wanted ?? -1)
  const missing = far >= messages.length
  const canLoad =
    earlier !== null && !earlier.loading && !earlier.failed && !paused
  const load = earlier?.load
  React.useEffect(() => {
    if (missing && canLoad) load?.()
  }, [missing, canLoad, load])

  const landed = React.useEffectEvent((back: number) => {
    // The count of the earlier turns also holds turns with no message, so
    // the oldest message can be nearer than its dash was.
    jump(Math.min(back, messages.length - 1), true)
  })
  const ready =
    wanted !== null && (wanted < messages.length || earlier === null)
  const failed = earlier?.failed === true
  if (failed && wanted !== null) setWanted(null)
  React.useEffect(() => {
    if (!ready || wanted === null) return
    // The scroller puts the old place back after a page lands, in a task
    // after this effect: jump after it.
    const frame = requestAnimationFrame(() => landed(wanted))
    return () => cancelAnimationFrame(frame)
  }, [ready, wanted])

  if (count < 2 || viewHeight === 0) return null

  const wide = gutter >= WIDE_GUTTER
  const { height, dashes } = railSize(count, viewHeight)
  const first = count - messages.length
  const shown = new Set(
    [...shownPlaces(turns, itemOf, visibleMessageIds)].map((place) =>
      dashOf(first + place, count, dashes),
    ),
  )
  const activePlace = active === null ? null : Math.max(0, count - 1 - active)
  const activeDash =
    activePlace === null ? null : dashOf(activePlace, count, dashes)
  const activeMessage = active === null ? undefined : messageAt(active)
  const card = activeMessage === undefined ? null : railCard(activeMessage)

  /** The newest message that shows, as the first pick of the keyboard. */
  const here = () => {
    const place = Math.max(...shownPlaces(turns, itemOf, visibleMessageIds), 0)
    return messages.length - 1 - place
  }
  /** The message under the pointer, from the end. */
  const under = (event: React.MouseEvent) => {
    const box = event.currentTarget.getBoundingClientRect()
    return count - 1 - placeAt((event.clientY - box.top) / box.height, count)
  }
  /** Goes to the message before or after the top of the view. */
  const step = (direction: "previous" | "next") => {
    const view = viewport.current
    const column = content.current
    if (view === null || column === null) return
    // A jump puts a message under the padding of the column.
    const pad = Number.parseFloat(getComputedStyle(column).paddingTop) || 0
    const line = view.getBoundingClientRect().top + pad
    const tops = messages.map(({ id }) => {
      const item = view.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
      return item === null ? Number.NaN : item.getBoundingClientRect().top
    })
    const place =
      direction === "previous"
        ? tops.findLastIndex((top) => top < line - 2)
        : tops.findIndex((top) => top > line + 2)
    if (place !== -1) {
      jump(messages.length - 1 - place)
      return
    }
    if (direction === "previous" && earlier !== null) {
      jump(messages.length)
      return
    }
    if (direction === "previous") scrollToStart({ behavior: start() })
    else scrollToEnd({ behavior: start() })
  }

  return (
    <div
      data-slot="message-rail"
      className={cn(
        "absolute top-1/2 left-(--rail-left) z-10 h-(--rail-height) w-(--rail-strip) -translate-y-1/2 transition-opacity duration-150 select-none peer-data-covered:invisible max-md:hidden pointer-coarse:hidden",
        !wide && "opacity-0 focus-within:opacity-100 hover:opacity-100",
      )}
      style={
        {
          "--rail-left": `${wide ? RAIL_LEFT : NARROW_LEFT}px`,
          "--rail-height": `${height}px`,
          "--rail-strip": `${wide ? Math.min(40, gutter - RAIL_LEFT) : 8}px`,
        } as React.CSSProperties
      }
    >
      {Array.from({ length: dashes }, (_, dash) => {
        const away = activeDash === null ? 3 : Math.abs(dash - activeDash)
        return (
          <span
            key={dash}
            aria-hidden
            // Only the transform and the opacity move: the marks change on
            // each scroll.
            className={cn(
              "pointer-events-none absolute top-(--dash-top) left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-transform duration-150 after:absolute after:inset-0 after:rounded-full after:bg-foreground/60 after:opacity-0 after:transition-opacity after:duration-150 motion-reduce:transition-none",
              away === 0 ? "bg-muted-foreground/65" : "bg-muted-foreground/30",
              away === 1
                ? "scale-x-[0.667]"
                : away === 2
                  ? "scale-x-[0.417]"
                  : away > 2 && "scale-x-[0.333]",
              shown.has(dash) && "after:opacity-100",
            )}
            style={
              {
                "--dash-top": `${(dash / (dashes - 1)) * 100}%`,
              } as React.CSSProperties
            }
          />
        )
      })}
      <button
        type="button"
        data-slot="message-rail-jump"
        aria-label={
          card === null ? "Go to a message" : `Go to the message: ${card.ask}`
        }
        className="absolute inset-0 cursor-pointer rounded-sm outline-none before:absolute before:inset-x-0 before:-inset-y-1 focus-visible:ring-3 focus-visible:ring-ring/50"
        // A press takes no focus, so the card goes when the pointer leaves.
        onMouseDown={(event) => event.preventDefault()}
        onMouseMove={(event) => {
          // A selection of text that passes over the rail opens no card.
          if (event.buttons !== 0) return
          setActive(under(event))
        }}
        onMouseLeave={() => setActive(null)}
        onFocus={() => setActive((now) => now ?? here())}
        onBlur={() => setActive(null)}
        onClick={(event) => {
          // A click of a key has no place and takes the active message. A
          // click of the pointer can come before the render of its move.
          const back = event.detail === 0 ? (active ?? here()) : under(event)
          setActive(back)
          jump(back)
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && active !== null) {
            event.preventDefault()
            event.stopPropagation()
            setActive(null)
            return
          }
          const now = active ?? here()
          const next =
            event.key === "ArrowUp"
              ? now + 1
              : event.key === "ArrowDown"
                ? now - 1
                : event.key === "Home"
                  ? count - 1
                  : event.key === "End"
                    ? 0
                    : null
          if (next === null) return
          event.preventDefault()
          setActive(Math.min(count - 1, Math.max(0, next)))
        }}
      />
      {wide &&
        (["previous", "next"] as const).map((direction) => (
          <div
            key={direction}
            className={cn(
              "absolute -left-2 opacity-0 transition-opacity duration-150 focus-within:opacity-100 hover:opacity-100 has-disabled:opacity-0",
              direction === "previous"
                ? "bottom-[calc(100%+--spacing(1.5))]"
                : "top-[calc(100%+--spacing(1.5))]",
            )}
          >
            <Button
              variant="ghost"
              size="icon-xs"
              data-slot={`message-rail-${direction}`}
              aria-label={
                direction === "previous" ? "Previous message" : "Next message"
              }
              title={
                direction === "previous" ? "Previous message" : "Next message"
              }
              // At the end the next message can still go to the top, so only
              // the start stops a step.
              disabled={
                direction === "previous" &&
                !scrollable.start &&
                earlier === null
              }
              onClick={() => step(direction)}
            >
              {direction === "previous" ? (
                <ChevronUpIcon />
              ) : (
                <ChevronDownIcon />
              )}
            </Button>
          </div>
        ))}
      {activePlace !== null && (
        <div
          data-slot="message-rail-card"
          className="pointer-events-none absolute top-(--card-top) left-8 w-80 -translate-y-1/2 rounded-(--r-xl) border bg-popover px-3 py-2.5 text-ui text-popover-foreground shadow-float"
          style={
            {
              "--card-top": `${(activePlace / (count - 1)) * 100}%`,
            } as React.CSSProperties
          }
        >
          {card !== null ? (
            <>
              <p className="truncate font-medium">{card.ask}</p>
              {card.reply !== "" && (
                <p className="mt-0.5 line-clamp-3 text-muted-foreground">
                  {card.reply}
                </p>
              )}
            </>
          ) : failed ? (
            <p className="text-muted-foreground">
              The earlier turns did not load.
            </p>
          ) : (
            <div aria-busy className="flex flex-col gap-2 py-0.5">
              <Skeleton className="h-3.5 w-3/5" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
