// What a machine card says of the numbers of its machine (desktop shell issue
// 24): each value in words, and how full its bar is.
import type { MachineNumbers } from "@jrnxf/tiller/chat/protocol"

/** From this share on, a number is amber, and its label says why. */
const HIGH = 0.9

const GB = 1000 ** 3
const GIB = 1024 ** 3

export type MachineNumber = {
  id: "load" | "memory" | "disk"
  label: string
  /** Null: the runner could not read it. */
  reading: {
    value: string
    /** The share in use, from 0 to 100. A load can be over its cores. */
    percent: number
    /** The word after the label at 90% or more, or null. */
    warning: string | null
  } | null
}

/** "1.4", "2" or "212": one decimal under 10, and none after. */
function short(value: number): string {
  const tenths = Math.round(value * 10) / 10
  return String(tenths < 10 ? tenths : Math.round(value))
}

/** A size of a disk, in the powers of 1000 that Finder and disk makers use. */
function diskSize(bytes: number): string {
  if (Math.round(bytes / GB) >= 1000) return `${short(bytes / GB / 1000)} TB`
  // A disk with some MB left must not read "0 GB free".
  if (Math.round((bytes / GB) * 10) < 10) {
    return `${Math.round((bytes / GB) * 1000)} MB`
  }
  return `${short(bytes / GB)} GB`
}

function reading(value: string, share: number, warning: string) {
  return {
    value,
    percent: Math.min(100, Math.round(share * 100)),
    warning: share >= HIGH ? warning : null,
  }
}

/** The three numbers with a bar, in the order of the card. */
export function machineNumbersView({
  load,
  memory,
  disk,
}: MachineNumbers): MachineNumber[] {
  return [
    {
      id: "load",
      label: "Load",
      reading:
        load === undefined
          ? null
          : reading(
              `${load.one.toFixed(1)} of ${load.cores} ${load.cores === 1 ? "core" : "cores"}`,
              load.one / load.cores,
              "busy",
            ),
    },
    {
      id: "memory",
      label: "Memory",
      reading:
        memory === undefined
          ? null
          : reading(
              // In powers of 1024, as memory is sold: 32 GiB reads "32 GB".
              `${short(memory.used / GIB)} of ${short(memory.total / GIB)} GB`,
              memory.used / memory.total,
              "almost full",
            ),
    },
    {
      id: "disk",
      label: "Disk",
      reading:
        disk === undefined
          ? null
          : reading(
              `${diskSize(disk.free)} free of ${diskSize(disk.total)}`,
              1 - disk.free / disk.total,
              "almost full",
            ),
    },
  ]
}
