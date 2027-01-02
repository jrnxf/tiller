// The live state mark of a child thread (tools for threads spec 5.6 and
// 5.7), from the summary of the child. The child rows of the panel, the
// child card and the wait line of a turn share it, so one state looks the
// same in each place.
import { isQuiet, restAge, restedAt, shortAge } from "@jrnxf/tiller/chat/client"
import { childStateOf, type ChildState } from "@shared/thread/turn-words"
import {
  CheckIcon,
  CircleStopIcon,
  CircleXIcon,
  ClockIcon,
  MinusIcon,
  RotateCcwIcon,
} from "lucide-react"

import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { ThreadRow } from "@jrnxf/tiller/chat/client"

/** The dashed ring of a thing that runs, as the state pill draws it. */
function Ring({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-3 shrink-0 animate-spin-slow rounded-full border border-dashed border-current motion-reduce:animate-none",
        className,
      )}
    />
  )
}

/** The state of a child at the time of the page clock. Null for no summary yet. */
export function useChildState(child: ThreadRow | null): ChildState | null {
  return useClockValue((now) =>
    child === null ? null : childStateOf(child, now),
  )
}

/**
 * The mark of a child: live, waits on the owner, failed, stopped, cut, at a
 * limit or done. A child that the list does not hold yet (`null`) gets the
 * live ring: its start call just made it.
 */
export function ChildMark({ state }: { state: ChildState | null }) {
  if (state === null || state === "running")
    return <Ring className="text-live" />
  if (state === "waiting") return <Ring className="text-attn" />
  if (state === "failed") {
    return <CircleXIcon aria-hidden className="size-3.5 text-fail" />
  }
  if (state === "stopped") {
    return (
      <CircleStopIcon aria-hidden className="size-3.5 text-muted-foreground" />
    )
  }
  if (state === "cut") {
    return (
      <RotateCcwIcon aria-hidden className="size-3.5 text-muted-foreground" />
    )
  }
  if (state === "limit") {
    return <ClockIcon aria-hidden className="size-3.5 text-muted-foreground" />
  }
  // An ended thread is not a success: a neutral mark, not the green check.
  if (state === "ended") {
    return <MinusIcon aria-hidden className="size-3.5 text-muted-foreground" />
  }
  return <CheckIcon aria-hidden className="size-3.5 text-pass" />
}

/**
 * The time at the end of a child row. A run that may be quiet does not move
 * `lastAt`, so a child that works counts from the start of its state.
 */
export function childAge(child: ThreadRow, now: number): string {
  if (isQuiet(child)) return "Quiet"
  const works = child.state === "running" || child.state === "waiting"
  const at = (works ? child.stateSince : undefined) ?? restedAt(child)
  if (at === null) return ""
  return works ? shortAge(now - at) : restAge(now - at)
}
