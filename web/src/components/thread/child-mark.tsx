// The live state mark of a child thread (tools for threads spec 5.6 and
// 5.7), from the summary of the child. The child rows of the panel, the
// child card and the wait line of a turn share it, so one state looks the
// same in each place.
import { CheckIcon, CircleXIcon, MinusIcon } from "lucide-react"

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

/**
 * The mark of a child: live, waits on the owner, failed or done. A child
 * that the list does not hold yet (`null`) gets the live ring: its start
 * call just made it.
 */
export function ChildMark({ state }: { state: ThreadRow["state"] | null }) {
  if (state === null || state === "running")
    return <Ring className="text-live" />
  if (state === "waiting") return <Ring className="text-attn" />
  if (state === "failed") {
    return <CircleXIcon aria-hidden className="size-3.5 text-fail" />
  }
  // An ended thread is not a success: a neutral mark, not the green check.
  if (state === "ended") {
    return <MinusIcon aria-hidden className="size-3.5 text-muted-foreground" />
  }
  return <CheckIcon aria-hidden className="size-3.5 text-pass" />
}

/** The words of the state of a child, for a screen reader. */
export const childStateWords: Record<ThreadRow["state"], string> = {
  running: "runs",
  waiting: "waits on you",
  failed: "failed",
  idle: "done",
  ended: "ended",
}
