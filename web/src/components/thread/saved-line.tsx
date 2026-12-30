// The line above the composer of a thread that shows only from the saved copy
// of this device (no server spec 5.5): the machine does not answer, and when
// the copy was last in step.
import { shortAge } from "@jrnxf/tiller/chat/client"
import { WifiOffIcon } from "lucide-react"
import * as React from "react"

import { useOwnMachine } from "@/api/own-machine"
import { useMachineKey } from "@/app/machine"
import { useThreadListSnapshot } from "@/app/thread-list"
import { useThreadView } from "@/components/thread/thread-view"
import { useClockValue } from "@/lib/clock"

/**
 * How long a thread is behind before the line shows. A short break shows only
 * "Reconnecting" in the top bar, so the conversation does not move for it.
 */
const SHOW_MS = 3_000

export function SavedLine() {
  const { inStepAt } = useThreadView()
  return inStepAt === null ? null : <BehindLine inStepAt={inStepAt} />
}

function BehindLine({ inStepAt }: { inStepAt: number }) {
  const key = useMachineKey()
  const machine = useThreadListSnapshot().sources.find(
    (source) => source.config.key === key,
  )
  const { label } = useOwnMachine(key)
  const [opened] = React.useState(() => Date.now())
  // A machine that is off for a while shows the line in the first frame.
  const since = Math.min(opened, machine?.downSince ?? opened)
  const shows = useClockValue((now) => now - since >= SHOW_MS, true)
  const age = useClockValue((now) => {
    const ms = now - inStepAt
    return ms < 60_000 ? "less than 1m" : shortAge(ms)
  }, true)
  if (!shows) return null
  return (
    <div
      data-slot="saved-line"
      // Above the queue of the composer, as the plan line sits.
      className="relative shrink-0 -translate-y-[var(--conversation-overlay,0px)] px-4 md:px-5"
    >
      <p className="mx-auto flex w-full max-w-(--chat-width) items-start gap-2 pb-2 text-ui leading-5 text-muted-foreground">
        <WifiOffIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {/* The age moves, so it stays out of the live words. */}
          <span role="status" className="font-medium text-foreground">
            {label} does not answer.
          </span>{" "}
          This is the copy on this device, last in step {age} ago.
        </span>
      </p>
    </div>
  )
}
