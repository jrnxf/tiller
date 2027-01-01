// The line of Usage in the menu of Home: the machine with the highest use of a
// plan week.
import { quotaOfLimits } from "@shared/limits/limits-view"
import { useIsFocused } from "expo-router"
import { useEffect, useRef, useState } from "react"

import { machines } from "../machines"
import { readsOf } from "../machines/client"
import { useSlowNow } from "./clock"

import type { PlanLimits } from "@jrnxf/tiller/chat/protocol"

import type { MachineView } from "../machines/use-machines"

/** A plan week moves slowly, and a phone on a battery asks little. */
const EACH_MS = 5 * 60_000

/** "92% on Studio", or null when no machine that answers gave a plan week. */
export function useUsageLine(connected: readonly MachineView[]): string | null {
  const isFront = useIsFocused()
  const now = useSlowNow(60_000)
  const [limits, setLimits] = useState<ReadonlyMap<string, PlanLimits[]>>(
    new Map(),
  )
  const readAt = useRef(new Map<string, number>())
  const runners = connected.map(({ runner }) => runner).join(" ")
  useEffect(() => {
    if (!isFront || runners === "") return
    const read = () => {
      for (const machine of machines.open()) {
        const { runner } = machine
        if (!runners.split(" ").includes(runner)) continue
        const last = readAt.current.get(runner) ?? 0
        if (Date.now() - last < EACH_MS) continue
        readAt.current.set(runner, Date.now())
        readsOf(machine)
          .limits()
          .then((value) => setLimits((old) => new Map(old).set(runner, value)))
          // The menu then has no line for it, and the next read can work.
          .catch(() => undefined)
      }
    }
    read()
    const timer = setInterval(read, EACH_MS)
    return () => clearInterval(timer)
  }, [isFront, runners])

  let top: { percent: number; name: string } | null = null
  for (const { runner, name } of connected) {
    const quota = quotaOfLimits(limits.get(runner) ?? [], now)
    if (quota !== null && (top === null || quota.percent > top.percent)) {
      top = { percent: quota.percent, name }
    }
  }
  return top === null ? null : `${top.percent}% on ${top.name}`
}
