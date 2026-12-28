// The parts that a list of paired devices shares: the icon of a client, the
// words of the last use, and the skeleton of the rows.
import { shortAge } from "@jrnxf/tiller/chat/client"
import {
  type DeviceClient,
  type DeviceRow,
} from "@jrnxf/tiller/chat/protocol"
import {
  GlobeIcon,
  LaptopIcon,
  MonitorSmartphoneIcon,
  SmartphoneIcon,
} from "lucide-react"
import * as React from "react"

import { Skeleton } from "@/components/ui/skeleton"
import { recall } from "@/lib/remember"

export const CLIENT_ICON: Record<
  DeviceClient | "unknown",
  React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  browser: GlobeIcon,
  "mac-app": LaptopIcon,
  "phone-app": SmartphoneIcon,
  unknown: MonitorSmartphoneIcon,
}

/** A use in the last minute reads "Now". */
const NOW_MS = 60_000

/** "Now", "Last used 2d ago", or "Paired 3h ago" for a device with no use. */
export function lastUsedWords(
  row: Pick<DeviceRow, "current" | "lastUsedAt" | "createdAt">,
  now: number,
): string {
  if (row.current) return "Now"
  if (row.lastUsedAt === null) {
    return `Paired ${shortAge(now - row.createdAt)} ago`
  }
  const age = now - row.lastUsedAt
  return age < NOW_MS ? "Now" : `Last used ${shortAge(age)} ago`
}

/**
 * One skeleton row for each device of the last visit, or one row on a first
 * visit. So the list takes no new space when it loads. `name`: where the
 * page keeps the number of the last visit.
 */
export function DeviceRowsSkeleton({ name }: { name: string }) {
  const saved = recall<number>(name) ?? 1
  const count = Number.isInteger(saved) ? Math.min(Math.max(1, saved), 100) : 1
  return Array.from({ length: count }, (_, index) => (
    <DeviceRowSkeleton key={index} />
  ))
}

/** One row in the shape of a device row. */
function DeviceRowSkeleton() {
  return (
    <div
      aria-hidden
      className="flex min-h-13 items-center gap-3 py-2 not-first:border-t"
    >
      <Skeleton className="size-4 shrink-0" />
      <div className="flex min-w-0 grow flex-col gap-0.5">
        <span className="flex h-5 items-center">
          <Skeleton className="h-3 w-36" />
        </span>
        <span className="flex h-4.5 items-center">
          <Skeleton className="h-2.5 w-56" />
        </span>
      </div>
      <Skeleton className="size-7 shrink-0" />
    </div>
  )
}
