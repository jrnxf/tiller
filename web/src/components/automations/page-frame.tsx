// The head of the Automations page, and its skeleton. They load with the
// shell, so the page has its shape before its own chunk comes.
import { zoneWords } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import {
  FIELD_BOX,
  GRID,
  LABEL,
  LIST,
  PAGE_COLUMN,
  PAGE_SCROLL,
  ROW,
  TILE,
} from "./page-layout"
import { ownZone } from "@/api/receipt-view"
import { PageHeader } from "@/components/page"
import { PhoneHeader } from "@/components/thread/thread-phone"
import { Skeleton } from "@/components/ui/skeleton"
import { useIsPhone } from "@/hooks/use-media-query"
import { useMinute } from "@/hooks/use-minute"
import { inPhoneApp } from "@/lib/shell"
import { cn } from "@/lib/utils"

/** "Fri, Dec 25, 10:18 AM, New York time": the clock that the times follow. */
function clockWords(now: number): string {
  const time = new Date(now).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
  return `${time}, ${zoneWords(ownZone())}`
}

export function AutomationsFrame({
  line,
  busy = false,
  children,
}: {
  /** The line of the phone header: "5 of 20 active". */
  line?: React.ReactNode
  busy?: boolean
  children: React.ReactNode
}) {
  const now = useMinute()
  const isPhone = useIsPhone()
  return (
    <div
      data-screen="automations"
      aria-busy={busy || undefined}
      className="flex h-full min-h-0 flex-col"
    >
      {isPhone ? (
        // The list says the count of the line too.
        !inPhoneApp && <PhoneHeader title="Automations" line={line} />
      ) : (
        <PageHeader title="Automations" sub={clockWords(now)} />
      )}
      {children}
    </div>
  )
}

const TILE_NAMES = ["w-48", "w-28", "w-44", "w-36"]
const ROW_NAMES = ["w-44", "w-36", "w-52", "w-32"]

/** A bar in the middle of a line of text, so the line keeps its height. */
function Line({ className, bar }: { className: string; bar: string }) {
  return (
    <span className={cn("flex items-center", className)}>
      {/* oxlint-disable-next-line shadcn/require-static-classes -- the caller gives a static width */}
      <Skeleton render={<span />} className={cn("h-3 max-w-full", bar)} />
    </span>
  )
}

/** The body of the page while it loads, in the shape of the page. */
export function AutomationsBodySkeleton() {
  return (
    <div className={cn(PAGE_SCROLL, "overflow-hidden")} aria-hidden>
      <div className={PAGE_COLUMN}>
        <div className="flex flex-col gap-2">
          <Line className="h-5" bar="w-60" />
          <div className={cn(FIELD_BOX, "items-center justify-between")}>
            <Skeleton className="h-3.5 w-60" />
            {/* oxlint-disable-next-line shadcn/no-restyle -- the round send button */}
            <Skeleton className="size-7 rounded-full" />
          </div>
          <Line className="h-4.5 @max-xl/automations:h-9" bar="w-4/5" />
        </div>
        <div className="mt-7">
          <div className={LABEL}>
            <Skeleton className="h-3 w-16" />
          </div>
          <div className={GRID}>
            {TILE_NAMES.map((bar) => (
              <div key={bar} className={TILE}>
                <Skeleton className="size-7 shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 @xl/automations:gap-0">
                  <Line className="h-5" bar={bar} />
                  <Line className="h-4.5" bar="w-32" />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-7">
          <div className={LABEL}>
            <Skeleton className="h-3 w-40" />
          </div>
          <div className={LIST}>
            {ROW_NAMES.map((bar) => (
              <div key={bar} className={ROW}>
                <Skeleton className="size-7" />
                <div className="flex min-w-0 flex-col">
                  <Line className="h-5.5 @xl/automations:h-5" bar={bar} />
                  <Line className="h-4.5" bar="w-48" />
                </div>
                <Skeleton className="h-3 w-10" />
                <span className="@max-xl/automations:hidden" />
                <span />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** The whole page while its route loads. */
export function AutomationsSkeleton() {
  return (
    <AutomationsFrame busy line={<Line className="h-4" bar="w-20" />}>
      <AutomationsBodySkeleton />
    </AutomationsFrame>
  )
}
