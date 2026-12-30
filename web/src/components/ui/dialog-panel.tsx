// A large dialog with a list of sections and one pane (settings dialog
// spec, section 5.3). On a wide window it is the window less 24px a side,
// 40px from 1024px, at most 1280 by 960. On a phone it is the whole screen,
// and the caller shows the list or the pane, each under a bar.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { ChevronLeftIcon, XIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

function DialogPanelContent({
  className,
  children,
  ...props
}: DialogPrimitive.Popup.Props) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/25 duration-200 supports-backdrop-filter:backdrop-blur-[3px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
      <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-center justify-center md:p-6 lg:p-10">
        <DialogPrimitive.Popup
          data-slot="dialog-panel"
          className={cn(
            "flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-sm text-foreground shadow-2xl duration-200 ease-out outline-none md:max-h-240 md:max-w-320 md:flex-row md:rounded-2xl md:ring-1 md:ring-foreground/15 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.98] data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-[0.98]",
            className,
          )}
          {...props}
        >
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </DialogPrimitive.Portal>
  )
}

/** The section list of a wide window, with the title of the dialog on top. */
function DialogPanelNav({
  title,
  className,
  children,
  ...props
}: React.ComponentProps<"nav"> & { title: React.ReactNode }) {
  return (
    <nav
      data-slot="dialog-panel-nav"
      className={cn(
        "flex w-50 shrink-0 flex-col gap-px overflow-y-auto border-r bg-sidebar px-2 pb-3",
        className,
      )}
      {...props}
    >
      <DialogPrimitive.Title className="flex h-13 shrink-0 items-center px-2 text-[0.9375rem] font-medium">
        {title}
      </DialogPrimitive.Title>
      {children}
    </nav>
  )
}

/** A small heading of a group of the section list. */
function DialogPanelNavLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3
      data-slot="dialog-panel-nav-label"
      className="mt-2.5 mb-0.5 flex h-5.5 shrink-0 items-center px-2 text-[0.6875rem] font-medium text-muted-foreground first-of-type:mt-0"
    >
      {children}
    </h3>
  )
}

/**
 * The header of the pane: the title, or the crumb of a detail (the parent
 * as a back button, a slash, a lead and the name), the actions, and Close.
 */
function DialogPanelHeader({
  title,
  sub,
  back,
  lead,
  closeLabel,
  onClose,
  children,
}: {
  title: React.ReactNode
  /** A short line after the title, in the muted color. */
  sub?: React.ReactNode
  back?: { label: string; onBack: () => void }
  lead?: React.ReactNode
  closeLabel: string
  onClose: () => void
  children?: React.ReactNode
}) {
  return (
    <header
      data-slot="dialog-panel-header"
      className="flex h-13 shrink-0 items-center gap-2 border-b pr-3 pl-6"
    >
      {back !== undefined && (
        <>
          <button
            type="button"
            data-slot="dialog-panel-back"
            onClick={back.onBack}
            className="-ml-2 inline-flex h-7 items-center gap-0.5 rounded-md pr-2 pl-1 text-[0.9375rem] font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronLeftIcon aria-hidden className="size-4" />
            {back.label}
          </button>
          <span aria-hidden className="-ml-1 text-muted-foreground">
            /
          </span>
          {lead}
        </>
      )}
      <h2 className="min-w-0 truncate text-[0.9375rem] font-medium tracking-[-0.005em]">
        {title}
      </h2>
      {sub !== undefined && sub !== null && (
        <span className="shrink-[1000] truncate text-[0.8125rem] text-muted-foreground num">
          {sub}
        </span>
      )}
      {children !== undefined && (
        <div className="ml-auto flex items-center gap-2">{children}</div>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={closeLabel}
        data-slot="dialog-panel-close"
        onClick={onClose}
        className={cn(
          "text-muted-foreground",
          children === undefined ? "ml-auto" : "ml-1",
        )}
      >
        <XIcon />
      </Button>
    </header>
  )
}

/**
 * The body of the pane: a column at most 760px wide, that scrolls. On a
 * phone it spans the screen, with 16px a side.
 */
function DialogPanelBody({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" {...props}>
      <div
        className={cn(
          "mx-auto w-full max-w-190 px-4 pt-3 pb-10 md:px-6 md:pt-5",
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * The bar of the phone: Back that names the screen under it (or nothing on
 * the first screen), the title, and Close. Each target is 44px.
 */
function DialogPanelPhoneBar({
  title,
  back,
  closeLabel,
  onClose,
}: {
  title: React.ReactNode
  back?: { label: string; onBack: () => void }
  closeLabel: string
  onClose: () => void
}) {
  return (
    <div
      data-slot="dialog-panel-bar"
      className="grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center border-b px-2"
    >
      {back === undefined ? (
        <span />
      ) : (
        <button
          type="button"
          data-slot="dialog-panel-back"
          onClick={back.onBack}
          className="inline-flex h-11 min-w-0 items-center gap-0.5 justify-self-start rounded-lg pr-2 text-base text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ChevronLeftIcon aria-hidden className="size-5 shrink-0" />
          <span className="truncate">{back.label}</span>
        </button>
      )}
      <DialogPrimitive.Title className="truncate text-[1.0625rem] font-semibold">
        {title}
      </DialogPrimitive.Title>
      <button
        type="button"
        aria-label={closeLabel}
        data-slot="dialog-panel-close"
        onClick={onClose}
        className="inline-flex size-11 items-center justify-center justify-self-end rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <XIcon aria-hidden className="size-5" />
      </button>
    </div>
  )
}

/** A group of rows of the phone list, under its label. */
function DialogPanelPhoneGroup({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="px-1 text-[0.8125rem] font-medium text-muted-foreground">
        {label}
      </h3>
      <div className="overflow-hidden rounded-xl border bg-card">
        {children}
      </div>
    </section>
  )
}

export {
  DialogPanelBody,
  DialogPanelContent,
  DialogPanelHeader,
  DialogPanelNav,
  DialogPanelNavLabel,
  DialogPanelPhoneBar,
  DialogPanelPhoneGroup,
}
