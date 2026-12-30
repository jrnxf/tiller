import { formatDuration } from "@jrnxf/tiller/chat/client"

import { Shimmer } from "./shimmer"
import { useElapsedSecs } from "@/hooks/use-elapsed-ms"
import { cn } from "@/lib/utils"

/**
 * The seconds of thinking before the label shows its count. A shorter thought
 * shows "Thinking" alone (decision 2 of the live run stability spec).
 */
const THINKING_COUNT_FROM_SECS = 3

/**
 * "Thinking 4s": the live label while the agent thinks. The light of the
 * shimmer is the full text color, so it shows on muted text in both themes.
 * `since` is a time of the runner, so a reload or a new label keeps the
 * count. The count shows from `THINKING_COUNT_FROM_SECS` on, and not at all
 * when `since` is null. `since` must stay the same until the row goes away:
 * a later `since` takes the count away or starts it again.
 */
export function ThinkingLabel({
  since,
  className,
}: {
  since: number | null
  className?: string
}) {
  const secs = useElapsedSecs(since) ?? 0
  return (
    <span data-slot="thinking" className={cn("inline-flex gap-1.5", className)}>
      <Shimmer duration={1.5} strong>
        Thinking
      </Shimmer>
      {secs >= THINKING_COUNT_FROM_SECS && (
        <span className="text-muted-foreground/70 num">
          {formatDuration(secs)}
        </span>
      )}
    </span>
  )
}

/**
 * When the model began to think: the end of the newest step that is not a
 * thought, the end of a wait, or the start of the run. The model thinks from
 * then on. A thinking step is not an end. When it closes or when the next one
 * opens, the time stays, so the count of the row neither drops nor starts
 * again before the row goes away.
 */
export function idleSince(view: {
  startedAt: number | null
  steps: readonly {
    kind: string
    startedAt: number | null
    resultAt: number | null
    usageAt: number | null
    durationMs: number | null
  }[]
  waits: readonly { to: number | null }[]
}): number | null {
  const times = [
    view.startedAt,
    ...view.steps
      .filter((s) => s.kind !== "thinking")
      .map(
        (s) =>
          s.resultAt ??
          s.usageAt ??
          (s.startedAt !== null && s.durationMs !== null
            ? s.startedAt + s.durationMs
            : s.startedAt),
      ),
    ...view.waits.map((w) => w.to),
  ].filter((t): t is number => t !== null)
  return times.length === 0 ? null : Math.max(...times)
}
