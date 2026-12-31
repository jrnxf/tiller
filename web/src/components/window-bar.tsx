// The top row of the window: the sidebar button, the small lockup, and back
// and forward. The sidebar button and the lockup sit in one fixed corner of the window, over the sidebar or
// over the screen header, so the button never moves on ⌘B. The sidebar and
// the header keep an empty space of the same size under the corner.
import { Link, useRouter } from "@tanstack/react-router"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SearchIcon,
  SquarePenIcon,
} from "lucide-react"
import * as React from "react"

import { Lockup } from "@/components/brand"
import { newThreadPage, newThreadTo } from "@/components/nav"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useIsPhone } from "@/hooks/use-media-query"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import { useNewThreadKey } from "@/lib/new-thread-key"
import { cn } from "@/lib/utils"

// A press shrinks a button for 120ms, so each click gets an answer at once.
// The motion is on transform only. With reduced motion, only the color fades.
const press =
  "transition duration-120 ease-out-strong active:scale-94 motion-reduce:transition-colors motion-reduce:active:scale-100"

/** An icon button of the window bar: 24px, with a 16px icon, as each icon of
 * the sidebar rows. */
export const barButton = cn(
  "inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-fg7 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4",
  press,
)

/** The lockup of the window bar: 14px tall, after the sidebar button. */
export function BarLockup({ className }: { className?: string }) {
  return <Lockup className={cn("ml-1.5 h-3.5", className)} />
}

// The key under which the router keeps the index of an entry in its state.
const INDEX_KEY = "__TSR_index"

/** The index of the open entry in the history of the router. */
function entryIndex(state: unknown): number {
  const index = (state as Record<string, unknown> | null)?.[INDEX_KEY]
  return typeof index === "number" ? index : 0
}

// The furthest entry of this page load. A push drops the entries after the
// open one, as the history of the browser does, so forward has none then.
let furthest = 0

/**
 * Back and forward through the screens of this window. The router has no
 * forward check, so this keeps the furthest entry that a push reached.
 */
export function useHistoryNav() {
  const router = useRouter()
  const read = React.useCallback(() => {
    const at = entryIndex(router.history.location.state)
    furthest = Math.max(furthest, at)
    return { back: at > 0, forward: at < furthest }
  }, [router])
  const [can, setCan] = React.useState(read)
  React.useEffect(
    () =>
      router.history.subscribe(({ action }) => {
        if (action.type === "PUSH") {
          furthest = entryIndex(router.history.location.state)
        }
        setCan(read())
      }),
    [router, read],
  )
  return {
    canBack: can.back,
    canForward: can.forward,
    back: () => router.history.back(),
    forward: () => router.history.forward(),
  }
}

/** Back and forward. A wide window only: the phone has its own back. */
export function HistoryButtons({ className }: { className?: string }) {
  const nav = useHistoryNav()
  const back = keyRow("back").chord
  const forward = keyRow("forward").chord
  return (
    <span className={cn("hidden items-center md:flex", className)}>
      <button
        type="button"
        data-slot="history-back"
        onClick={nav.back}
        disabled={!nav.canBack}
        aria-label="Back"
        aria-keyshortcuts={keyAria(back)}
        title={`Back (${keyLabel(back)})`}
        className={barButton}
      >
        <ArrowLeftIcon aria-hidden />
      </button>
      <button
        type="button"
        data-slot="history-forward"
        onClick={nav.forward}
        disabled={!nav.canForward}
        aria-label="Forward"
        aria-keyshortcuts={keyAria(forward)}
        title={`Forward (${keyLabel(forward)})`}
        className={barButton}
      >
        <ArrowRightIcon aria-hidden />
      </button>
    </span>
  )
}

/**
 * The fixed corner of a wide window: Hide or Show the sidebar, then the
 * lockup. It stays in one place whether the sidebar shows or not. In the
 * desktop shell it starts after the traffic lights (index.css).
 */
export function WindowCorner({
  hidden,
  onToggle,
}: {
  hidden: boolean
  onToggle: () => void
}) {
  const chord = keyRow("sidebar").chord
  const label = hidden ? "Show the sidebar" : "Hide the sidebar"
  return (
    <div
      data-slot="window-corner"
      className="pointer-events-none fixed top-0 left-0 z-30 hidden h-13 items-center pl-4 md:flex"
    >
      <button
        type="button"
        data-slot={hidden ? "sidebar-show" : "sidebar-hide"}
        onClick={onToggle}
        aria-label={label}
        aria-keyshortcuts={keyAria(chord)}
        title={`${label} (${keyLabel(chord)})`}
        className={cn(
          barButton,
          // Its icon is in line with the marks of the rows.
          "pointer-events-auto -ml-0.5",
          !hidden && "text-sidebar-icon",
        )}
      >
        {hidden ? (
          <PanelLeftOpenIcon aria-hidden />
        ) : (
          <PanelLeftCloseIcon aria-hidden />
        )}
      </button>
      <BarLockup className={hidden ? undefined : "text-sidebar-title-open"} />
    </div>
  )
}

/** The empty space under the window corner, of the same size. */
export function CornerSpace() {
  return (
    <span
      aria-hidden
      data-slot="corner-space"
      className="invisible flex shrink-0 items-center"
    >
      <span className="-ml-0.5 size-6" />
      <BarLockup />
    </span>
  )
}

/**
 * The top row of a sidebar: the space under the window corner, then
 * `children` (the count line of the full list), with back and forward at the
 * right. In the desktop shell the row starts after the traffic lights.
 */
export function SidebarTop({ children }: { children?: React.ReactNode }) {
  return (
    <div
      data-slot="sidebar-top"
      className="flex h-13 shrink-0 items-center pr-3 pl-4"
    >
      <CornerSpace />
      {children}
      <HistoryButtons className="ml-auto pl-2 *:text-sidebar-icon *:hover:text-foreground" />
    </div>
  )
}

/** The icon link to the new thread page, with the key that works here in the tooltip. */
function NewThreadLink({
  to,
  slot,
  onClick,
  className,
}: {
  to: ReturnType<typeof newThreadTo>
  slot: string
  onClick?: () => void
  className: string
}) {
  const key = useNewThreadKey()
  const chord = key === null ? null : keyRow(key).chord
  return (
    <Tooltip>
      <TooltipTrigger
        data-slot={slot}
        render={
          <Link
            to={to}
            state={{ startFocus: true }}
            onClick={onClick}
            aria-label={newThreadPage.label}
            aria-keyshortcuts={chord === null ? undefined : keyAria(chord)}
            className={className}
          />
        }
      >
        <SquarePenIcon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {newThreadPage.label}
        {chord !== null && <Kbd>{keyLabel(chord)}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The window bar in a screen header while the sidebar is hidden: the space
 * under the window corner, then back, forward and New thread.
 */
export function HiddenSidebarBar() {
  return (
    <span
      data-slot="hidden-sidebar-bar"
      className="hidden shrink-0 items-center md:flex"
    >
      <CornerSpace />
      <HistoryButtons className="ml-2.5" />
      <NewThreadLink
        to={newThreadTo(false)}
        slot="new-thread-bar"
        className={barButton}
      />
      <span aria-hidden className="ml-3 h-4 w-px bg-border" />
    </span>
  )
}

/** An icon button of the search row: 28px, with a 16px icon. */
const searchRowButton = cn(
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-sidebar-icon outline-none hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:bg-sidebar-accent data-popup-open:text-foreground [&_svg]:size-4",
  press,
)

/** An icon button of the search row that is no link, as the trigger of a menu. */
export function SearchRowButton(props: React.ComponentProps<"button">) {
  return <button type="button" {...props} className={searchRowButton} />
}

/**
 * The row under the top row of a sidebar: Search, which opens the palette, the
 * options of the list, and New thread. `children` follow them (the key hint of
 * the full list).
 */
export function SearchRow({
  onSearch,
  onNavigate,
  filter,
  children,
}: {
  onSearch: () => void
  /** The button of the options of the list. */
  filter?: React.ReactNode
  onNavigate?: () => void
  children?: React.ReactNode
}) {
  const phone = useIsPhone()
  const palette = keyRow("palette").chord
  return (
    <div className="mt-1.5 flex h-8 shrink-0 items-center px-2">
      <button
        type="button"
        data-slot="search-row"
        aria-keyshortcuts={keyAria(palette)}
        title={`Search (${keyLabel(palette)})`}
        onClick={onSearch}
        className={cn(
          "mr-1 flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-left text-sm font-medium text-muted-foreground outline-none hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          "transition duration-120 ease-out-strong active:scale-99 motion-reduce:transition-colors motion-reduce:active:scale-100",
        )}
      >
        <SearchIcon aria-hidden className="size-4 shrink-0 text-sidebar-icon" />
        <span className="truncate">Search</span>
      </button>
      {filter}
      <NewThreadLink
        to={newThreadTo(phone)}
        slot="new-thread-row"
        onClick={onNavigate}
        className={searchRowButton}
      />
      {children}
    </div>
  )
}
