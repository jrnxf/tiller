// The row of a machine card with its live runs, load, memory and disk (desktop
// shell issue 24).
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { machineNumbersAt } from "@/api/machine-numbers"
import {
  machineNumbersView,
  type MachineNumber,
} from "@/api/machine-numbers-view"
import { Meter } from "@/components/chat/meter"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

function Cell({
  id,
  label,
  warning = null,
  value,
  bar,
}: {
  id: "runs" | MachineNumber["id"]
  label: string
  warning?: string | null
  value: React.ReactNode
  bar?: React.ReactNode
}) {
  return (
    <div data-number={id} className="flex min-w-0 flex-col">
      <dt
        className={cn(
          "truncate meta-size leading-4",
          warning === null ? "text-muted-foreground" : "font-medium text-attn",
        )}
      >
        {warning === null ? label : `${label} · ${warning}`}
      </dt>
      <dd className="flex min-w-0 flex-col">
        <span className="flex h-5 items-center text-ui leading-5 whitespace-nowrap">
          {value}
        </span>
        {bar}
      </dd>
    </div>
  )
}

/** The bones of a value, about as wide as the value that comes. */
const bones: readonly (Pick<MachineNumber, "id" | "label"> & {
  bone: React.ReactNode
})[] = [
  { id: "load", label: "Load", bone: <Skeleton className="h-3 w-23" /> },
  { id: "memory", label: "Memory", bone: <Skeleton className="h-3 w-19.5" /> },
  { id: "disk", label: "Disk", bone: <Skeleton className="h-3 w-27" /> },
]

const barBox = "mt-1 h-1"

/**
 * The numbers of a machine that answers. The card mounts it only then, so a
 * machine that is off shows no old number. An older runner gives no numbers,
 * and shows no row.
 */
export function MachineNumbersRow({
  machine,
  runs,
}: {
  /** The key of its source. */
  machine: string
  /**
   * The live runs, when the card lists them itself. So the number and the
   * list always agree. Else the number of the last read shows.
   */
  runs?: number
}) {
  const {
    data: numbers,
    dataUpdatedAt,
    errorUpdatedAt,
  } = useQuery(machineNumbersAt(machine))
  // The last read failed, also its retries. The time stays during the next
  // read, where the status of the query goes back to pending.
  if (numbers === null || errorUpdatedAt > dataUpdatedAt) return null
  return (
    <div className="@container border-t">
      <dl
        data-slot="machine-numbers"
        aria-busy={numbers === undefined || undefined}
        className="grid grid-cols-2 gap-x-5 gap-y-3 px-4 pt-2.5 pb-3 tabular-nums @min-[38.5rem]:grid-cols-[4.5rem_1fr_1fr_1fr]"
      >
        <Cell
          id="runs"
          label="Live runs"
          value={
            (numbers && (runs ?? numbers.runs)) ?? (
              <Skeleton className="size-3" />
            )
          }
        />
        {numbers === undefined
          ? bones.map(({ id, label, bone }) => (
              <Cell
                key={id}
                id={id}
                label={label}
                value={bone}
                bar={<Skeleton className={barBox} />}
              />
            ))
          : machineNumbersView(numbers).map(({ id, label, reading }) => (
              <Cell
                key={id}
                id={id}
                label={label}
                warning={reading?.warning}
                value={
                  reading?.value ?? (
                    <span className="text-muted-foreground">Unknown</span>
                  )
                }
                bar={
                  reading !== null && (
                    <Meter
                      value={reading.percent}
                      label={label}
                      tone={reading.warning === null ? "neutral" : "attn"}
                      className={barBox}
                    />
                  )
                }
              />
            ))}
      </dl>
    </div>
  )
}
