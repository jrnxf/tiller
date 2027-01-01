import { restOf, shownState, type ThreadRow } from "@jrnxf/tiller/chat/client"
// The live state mark of a child thread (tools for threads spec 5.6 and
// 5.7), from the summary of the child. The child rows of the panel, the
// child card and the wait line of a turn share it, so one state looks the
// same in each place.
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

/** The state of a child as its marks and words say it. */
export type ChildState = ThreadRow["state"] | "stopped" | "cut" | "limit"

/** A turn that the owner stopped, a restart cut or a limit stopped is no success. */
export function childStateOf(child: ThreadRow, now: number): ChildState {
  const state = shownState(child, now)
  if (state !== "idle") return state
  const rest = restOf(child, now)
  return rest === "done" ? "idle" : rest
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

/** The words of the state of a child, for a screen reader. */
export const childStateWords: Record<ChildState, string> = {
  running: "runs",
  waiting: "waits on you",
  failed: "failed",
  stopped: "stopped",
  cut: "cut by a restart",
  limit: "stopped by a usage limit",
  idle: "done",
  ended: "ended",
}
