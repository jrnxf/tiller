import { useCanGoBack, useRouter } from "@tanstack/react-router"
import { ChevronLeftIcon, MenuIcon } from "lucide-react"
// The pieces that every screen shares: the header, the label of a section,
// the look of a row, and the message of a failed load.
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { HiddenSidebarBar } from "@/components/window-bar"
import { useIsPhone } from "@/hooks/use-media-query"
import { inPhoneApp } from "@/lib/shell"
import { cn } from "@/lib/utils"

/**
 * Below 768 px the sidebar is a sheet. The shell gives this the function
 * that opens it, and each screen header shows the button for it.
 */
export const SidebarSheetContext = React.createContext<(() => void) | null>(
  null,
)

/**
 * The sidebar that the owner hid on a wide window (⌘B, desktop shell spec
 * 5.16), and the function that shows it again. Null in a shell with no
 * sidebar.
 */
export const SidebarHiddenContext = React.createContext<{
  hidden: boolean
  show: () => void
} | null>(null)

/** What a screen header holds, as PageHeader takes it. */
export type PaneHeaderProps = {
  /** Null: the native bar of the phone app has the title. */
  title: React.ReactNode
  sub?: React.ReactNode
  /** Controls right after the title, as wide as the rest of the header. */
  toolbar?: React.ReactNode
  children?: React.ReactNode
}

/**
 * A frame that draws the header and the column of a screen in its place:
 * the settings dialog shows a screen in its pane (settings dialog spec 5.3),
 * so the screen keeps one body for the page and the pane. Null on a page.
 */
export type PaneFrame = {
  Header: (props: PaneHeaderProps) => React.ReactNode
  Column: (props: {
    className?: string
    children: React.ReactNode
  }) => React.ReactNode
}

export const PaneFrameContext = React.createContext<PaneFrame | null>(null)

/**
 * Back on the phone: the screen before, as a push stack does (thread
 * screens issue 09). A screen that the owner opened first (a link, a
 * reload) has none, so back opens the home list.
 */
export function useBack(): () => void {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  return () => {
    if (canGoBack) router.history.back()
    // In place of the screen, so the back of the browser does not return to it.
    else void router.navigate({ to: "/", replace: true })
  }
}

/**
 * The button that opens the sidebar sheet. It shows only below 768 px. On a
 * wide window with the sidebar hidden, the window bar takes its place: the
 * lockup, Show the sidebar, back, forward and New thread, after the traffic
 * lights in the desktop shell. On the phone, each
 * screen is above the home list, so back takes its place: the home list
 * opens the sheet from its more button.
 */
export function SidebarButton({ className }: { className?: string }) {
  const open = React.useContext(SidebarSheetContext)
  const sidebar = React.useContext(SidebarHiddenContext)
  const phone = useIsPhone()
  const back = useBack()
  return (
    <>
      {open !== null && phone && !inPhoneApp && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          data-slot="phone-back"
          onClick={back}
          className={cn(
            // 28px, with taps in 44px.
            "relative -ml-1.5 shrink-0 md:hidden pointer-coarse:after:absolute pointer-coarse:after:-inset-2.25",
            className,
          )}
        >
          <ChevronLeftIcon />
        </Button>
      )}
      {open !== null && !phone && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Open the menu"
                data-slot="sidebar-button"
                onClick={open}
                className={cn("-ml-1.5 shrink-0 md:hidden", className)}
              />
            }
          >
            <MenuIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start">
            Open the menu
          </TooltipContent>
        </Tooltip>
      )}
      {sidebar?.hidden === true && <HiddenSidebarBar />}
    </>
  )
}

export function SectionLabel({
  children,
  count,
  className,
}: {
  children: React.ReactNode
  count?: number
  className?: string
}) {
  return (
    <h4
      className={cn(
        "flex items-center gap-2 text-xs leading-5 font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
      {count !== undefined && (
        <span className="text-muted-foreground num">{count}</span>
      )}
    </h4>
  )
}

export function Mono({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        "font-mono text-[0.8125rem] font-medium text-foreground",
        className,
      )}
    >
      {children}
    </span>
  )
}

export const rowFocus =
  "outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"

export function PageHeader({ title, sub, toolbar, children }: PaneHeaderProps) {
  const frame = React.useContext(PaneFrameContext)
  if (frame !== null) {
    return (
      <frame.Header title={title} sub={sub} toolbar={toolbar}>
        {children}
      </frame.Header>
    )
  }
  return (
    // 52px, as the top row of the sidebar, so the rules line up and the
    // traffic lights sit on the center line with the sidebar hidden.
    <header className="flex min-h-13 shrink-0 items-center gap-3 border-b px-6">
      <SidebarButton />
      <div className="flex min-w-0 items-baseline gap-3">
        {/* The title cuts with an ellipsis when the header is too narrow,
            so a control of the header never covers it. The sub line has a
            far larger shrink factor, so it gives up its room first. */}
        {title !== null && (
          <h3 className="min-w-0 truncate text-[0.9375rem] font-medium tracking-[-0.005em]">
            {title}
          </h3>
        )}
        {sub && (
          <span className="shrink-[1000] truncate text-[0.8125rem] text-muted-foreground num">
            {sub}
          </span>
        )}
      </div>
      {toolbar}
      {children && (
        <div className="ml-auto flex items-center gap-2">{children}</div>
      )}
    </header>
  )
}

/** The message of a screen whose data did not load. */
export function ScreenError({
  error,
  what,
  missing,
}: {
  error: unknown
  what: string
  /** The message for a 404. */
  missing: string
}) {
  const notFound =
    error instanceof ApiRequestError && error.code === "not_found"
  const message = error instanceof Error ? error.message : ""
  return (
    <p role="alert" className="px-6 py-5 text-[0.8125rem] text-destructive">
      {notFound ? missing : `The machine did not give ${what}. ${message}`}
    </p>
  )
}
