import { Marker, MarkerContent } from "@/components/ui/marker"

import type * as React from "react"

/**
 * AI Elements: Marker. A line that says where a part of the chat started or
 * ended. The host can put a link in it. `truncate`: the content gets no wider
 * than the line, for a name inside it that truncates.
 */
export function MarkerRow({
  children,
  truncate = false,
}: {
  children: React.ReactNode
  truncate?: boolean
}) {
  return (
    <Marker variant="separator" className="text-xs">
      <MarkerContent
        className={
          truncate
            ? "group-data-[variant=separator]/marker:flex-initial"
            : undefined
        }
      >
        {children}
      </MarkerContent>
    </Marker>
  )
}
