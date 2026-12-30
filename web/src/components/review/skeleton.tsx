import { HEAD } from "./parts"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

// The shape of the review before its data (review screen spec 3.4): the rail
// rows, a file header and bars for the lines. The bars of a waiting file
// have the height of its rows, so little moves when the diff comes.
import type * as React from "react"

/** Widths of code lines, in percent. They repeat down the bars. */
const WIDTHS = [46, 62, 38, 71, 54, 29, 66, 43, 58, 34]

export function LineBars({
  count,
  rows = count,
}: {
  count: number
  /** The lines that the box holds room for. None: room for a sentence. */
  rows?: number
}) {
  return (
    <div
      aria-hidden
      data-slot="review-bars"
      className={cn(
        "px-4 text-xs leading-relaxed",
        rows === 0 ? "py-3.5" : "py-2",
      )}
    >
      {/* The browser skips the bars out of view. Their pulse ran on the main
          thread, so 200 waiting files made each scroll frame slow. */}
      <div
        className="h-(--rows) overflow-hidden [content-visibility:auto]"
        style={{ "--rows": `${Math.max(1, rows)}lh` } as React.CSSProperties}
      >
        {Array.from({ length: count }, (_, at) => (
          <div key={at} className="flex h-lh items-center">
            <Skeleton
              className="h-2.5 w-(--bar) max-w-140"
              style={
                {
                  "--bar": `${WIDTHS[at % WIDTHS.length]}%`,
                } as React.CSSProperties
              }
            />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Name widths and depths of the rail rows. */
const ROWS = [
  [0, 48],
  [1, 62],
  [1, 44],
  [1, 70],
  [0, 40],
  [1, 56],
  [1, 66],
  [1, 38],
] as const

export function RailSkeleton() {
  return (
    <div aria-hidden className="px-2 pt-2.5">
      {ROWS.map(([depth, width], at) => (
        <div
          key={at}
          className="flex h-7 items-center pl-(--indent)"
          style={{ "--indent": `${8 + depth * 12}px` } as React.CSSProperties}
        >
          <Skeleton
            tone="row"
            className="h-3 w-(--bar)"
            style={{ "--bar": `${width}%` } as React.CSSProperties}
          />
        </div>
      ))}
    </div>
  )
}

export function FilesSkeleton() {
  return (
    <div aria-hidden>
      <div className={cn(HEAD)}>
        <Skeleton className="h-3 w-64 max-w-3/5" />
        <Skeleton className="h-3 w-12" />
      </div>
      <LineBars count={24} />
    </div>
  )
}
