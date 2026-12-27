// The frames of the receipt that the card, its editor and its skeleton
// share (automations spec 5.15).
import { type LucideIcon } from "lucide-react"
import * as React from "react"

import { RepoMark } from "@/components/repo-mark"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** A button of the card: 44px where a thumb presses it, and wide enough. */
export function ReceiptButton(props: React.ComponentProps<typeof Button>) {
  return (
    <Button
      size="sm"
      // oxlint-disable-next-line shadcn/no-restyle, shadcn/no-arbitrary-values -- the width of the card, not of the window, gives the button its size for a thumb
      className="@max-md/receipt:h-11 @max-md/receipt:min-w-16 @max-md/receipt:rounded-lg @max-md/receipt:px-3.5 @max-md/receipt:text-[15px] pointer-coarse:h-11"
      {...props}
    />
  )
}

/** The band under the facts. A phone gives its whole width to the buttons. */
export const FOOT =
  "flex items-center gap-1.5 border-t bg-subtle py-2 pr-2.5 pl-3.5 @max-md/receipt:flex-wrap @max-md/receipt:justify-end @max-md/receipt:gap-2 @max-md/receipt:p-2"

/** The list of the facts, over the band. */
export const FACTS =
  "grid grid-cols-[minmax(3.5rem,max-content)_1fr] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-ui leading-5"

export const NOTE = "mr-auto min-w-0 text-xs text-pretty text-muted-foreground"

export function Acts({
  busy = false,
  className,
  children,
}: {
  /** An act runs. The buttons fade only when it takes long. */
  busy?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end gap-1.5 transition-opacity duration-150 @max-md/receipt:gap-2",
        busy && "opacity-60 delay-300",
        className,
      )}
    >
      {children}
    </div>
  )
}

/** The card of an automation. While `loading`, each text is a bar. */
export function ReceiptFrame({
  loading,
  children,
}: {
  loading: boolean
  children: React.ReactNode
}) {
  return (
    <article
      aria-busy={loading}
      className="group/receipt flex flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      {children}
    </article>
  )
}

/**
 * A text of the card. While the live state loads it is a bar of the size of
 * its words, so the card has its shape and nothing moves when they show.
 */
export function Text({ children }: { children: React.ReactNode }) {
  return (
    <span className="group-aria-busy/receipt:animate-pulse group-aria-busy/receipt:rounded-sm group-aria-busy/receipt:bg-muted group-aria-busy/receipt:box-decoration-clone group-aria-busy/receipt:text-transparent motion-reduce:animate-none">
      {children}
    </span>
  )
}

export function ReceiptHead({
  icon: Icon,
  name,
  repository,
  label,
  kind = "run",
  state,
  attention = false,
  muted = false,
  changed = false,
  action,
}: {
  icon: LucideIcon
  name: string
  /** `owner/name`, for the image of the mark. */
  repository?: string
  /** The name of the place, or null for no repository. */
  label: string | null
  kind?: string
  state: React.ReactNode
  attention?: boolean
  muted?: boolean
  changed?: boolean
  /** A button at the end of the head. */
  action?: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-2.5 px-3.5 pt-3 pb-2.5">
      <span
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-sm bg-muted text-muted-foreground",
          attention && "bg-attn-soft text-attn",
          "group-aria-busy/receipt:animate-pulse group-aria-busy/receipt:text-transparent motion-reduce:animate-none",
        )}
      >
        <Icon aria-hidden className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <span
          className={cn(
            "max-w-full truncate text-sm leading-5 font-medium @max-md/receipt:wrap-break-word @max-md/receipt:whitespace-normal",
            muted && "text-muted-foreground",
          )}
        >
          <Text>{name}</Text>
        </span>
        <span
          className={cn(
            "flex max-w-full items-center gap-1 text-xs text-muted-foreground",
          )}
        >
          <span className="shrink-0">
            <Text>{kind === "reminder" ? "Reminder" : "Automation"}</Text>
          </span>
          {label !== null && (
            <span className="contents @max-md/receipt:hidden">
              <span aria-hidden className="group-aria-busy/receipt:invisible">
                ·
              </span>
              <span className="flex shrink-0 group-aria-busy/receipt:invisible">
                <RepoMark
                  label={label}
                  repository={repository}
                  className="size-3.5"
                />
              </span>
              <span className="truncate">
                <Text>{label}</Text>
              </span>
            </span>
          )}
          {/* A phone shows the state here, so the name gets the width. */}
          <span className="hidden gap-1 @max-md/receipt:flex">
            <span aria-hidden className="group-aria-busy/receipt:invisible">
              ·
            </span>
            <span className={cn(attention && "font-semibold text-attn")}>
              <Text>{state}</Text>
            </span>
          </span>
        </span>
      </div>
      {changed && (
        <Badge variant="outline" size="sm">
          <Text>Changed</Text>
        </Badge>
      )}
      <span
        className={cn(
          "shrink-0 text-xs font-medium text-muted-foreground @max-md/receipt:hidden",
          attention && "font-semibold text-attn",
        )}
      >
        <Text>{state}</Text>
      </span>
      {action}
    </div>
  )
}

/** One fact of the card: its label and its value. */
export function ReceiptRow({
  label,
  part,
  className,
  children,
}: {
  label: string
  part?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <>
      <dt className="text-muted-foreground">
        <Text>{label}</Text>
      </dt>
      <dd
        data-part={part}
        className={cn("min-w-0 text-pretty wrap-break-word", className)}
      >
        {children}
      </dd>
    </>
  )
}

/** The smaller card of a reminder. */
export function ReminderFrame({
  loading,
  children,
}: {
  loading: boolean
  children: React.ReactNode
}) {
  return (
    <article
      aria-busy={loading}
      className="group/receipt grid grid-cols-[minmax(0,1fr)_auto] gap-1 rounded-md border bg-card py-2.5 pr-2.5 pl-3"
    >
      {children}
    </article>
  )
}

export function ReminderHead({
  icon: Icon,
  name,
  muted,
  children,
}: {
  icon: LucideIcon
  name: string
  muted: boolean
  /** The badges. */
  children: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-ui leading-5 font-semibold @max-md/receipt:col-span-2">
      <Icon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground group-aria-busy/receipt:text-transparent"
      />
      <span
        className={cn("min-w-0 truncate", muted && "text-muted-foreground")}
      >
        <Text>{name}</Text>
      </span>
      {children}
    </div>
  )
}
