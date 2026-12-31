// A quiet row of a thread: one line that says what happened and names its
// subject, as "Finished: run the full import". A row with more to show has
// a small chevron and opens it in place. The time shows on hover and on
// keyboard focus only, as in T3 Code. No background shows on hover: only
// the text changes its color.
import { ChevronRightIcon, type LucideIcon } from "lucide-react"
import * as React from "react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { useClockValue } from "@/lib/clock"
import { messageTime } from "@/lib/message-time"
import { cn } from "@/lib/utils"

const base =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the approved mock sets this size, between two steps of the scale
  "group/quiet relative flex w-full min-w-0 gap-2 py-1 text-left text-[12.5px]/[18px] text-muted-foreground"

/** The classes of a row that opens: its text gets the full color. */
export const quietButton = cn(
  base,
  "cursor-pointer items-center rounded-sm transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:text-foreground motion-reduce:transition-none",
)

/** The small chevron of a row that opens. It always shows. */
export function QuietChevron({ className }: { className?: string }) {
  return (
    <ChevronRightIcon
      aria-hidden
      className={cn(
        "size-3 shrink-0 opacity-70 transition-transform group-aria-expanded/quiet:rotate-90 motion-reduce:transition-none",
        className,
      )}
    />
  )
}

/** The words of a time: "10:36 PM", "yesterday at 10:36 PM". */
export function TimeText({ at, className }: { at: number; className: string }) {
  const text = useClockValue((now) => messageTime(at, now))
  return (
    <time
      dateTime={new Date(at).toISOString()}
      className={cn(
        "shrink-0 meta-size whitespace-nowrap text-muted-foreground num",
        className,
      )}
    >
      {text}
    </time>
  )
}

/**
 * The time of a row that opens. At rest it takes no space, so the text uses
 * the whole line. A touch screen has no hover, so it shows no time there.
 */
export function QuietTime({
  at,
  className,
}: {
  at: number | null
  className?: string
}) {
  if (at === null) return null
  return (
    <TimeText
      at={at}
      className={cn(
        "pointer-events-none absolute opacity-0 group-hover/quiet:static group-hover/quiet:opacity-100 group-focus-visible/quiet:static group-focus-visible/quiet:opacity-100 pointer-coarse:hidden",
        className,
      )}
    />
  )
}

type QuietLabel = {
  icon: LucideIcon
  /** The color of the icon. Unset for the color of the text. */
  iconClass?: string
  /** What shows before the time, as the counts of a diff. */
  end?: React.ReactNode
  /** When it happened, or null when the log has no time. */
  at: number | null
  children: React.ReactNode
}

/** What a row that opens holds: its icon, one line of text, time and chevron. */
export function QuietLabelRow({
  icon: Icon,
  iconClass,
  end,
  at,
  children,
}: QuietLabel) {
  return (
    <>
      <Icon aria-hidden className={cn("size-3.5 shrink-0", iconClass)} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {end}
      <QuietTime at={at} />
      <QuietChevron />
    </>
  )
}

/**
 * A quiet row. With `detail` it is a button that opens the detail. With
 * none it says all there is, so it wraps and has no chevron.
 */
export function QuietRow({
  detail,
  className,
  oneLine = false,
  slot,
  kind,
  ...label
}: QuietLabel & {
  slot?: string
  kind?: string
  detail?: React.ReactNode
  className?: string
  /** A row with no detail stays on one line. */
  oneLine?: boolean
}) {
  if (detail === undefined) {
    const { icon: Icon, iconClass, end, at, children } = label
    return (
      <div
        data-slot={slot}
        data-kind={kind}
        className={cn(base, "items-start", className)}
      >
        {/* At the top, so a line that wraps keeps its icon on the first line. */}
        <Icon
          aria-hidden
          className={cn("mt-0.5 size-3.5 shrink-0", iconClass)}
        />
        <span
          className={cn(
            "min-w-0 flex-1",
            oneLine ? "truncate" : "wrap-break-word",
          )}
        >
          {children}
        </span>
        {end}
        {/* It holds its space, so the text does not wrap again on hover. */}
        {at !== null && (
          <TimeText
            at={at}
            className="opacity-0 group-hover/quiet:opacity-100 pointer-coarse:hidden"
          />
        )}
      </div>
    )
  }
  return (
    <Collapsible data-slot={slot} data-kind={kind} className={className}>
      <CollapsibleTrigger
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button type="button" className={quietButton} />
        }
      >
        <QuietLabelRow {...label} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pt-1 pb-1.5">{detail}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}
