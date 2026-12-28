// The line above the composer of a thread that shows only from the saved copy
// of this device (no server spec 5.5): the machine does not answer, and when
// the copy was last in step. It sits where the line of the hub sits.
import { shortAge } from "@jrnxf/tiller/chat/client"
import { WifiOffIcon } from "lucide-react"
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { useThreadView } from "@/components/thread/thread-view"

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
  const machine = useThreadListSnapshot().sources.find(
    (source) => source.config.kind === "runner",
  )
  const [opened] = React.useState(() => Date.now())
  // A machine that is off for a while shows the line in the first frame.
  const since = Math.min(opened, machine?.downSince ?? opened)
  const [now, setNow] = React.useState(opened)
  const shows = now - since >= SHOW_MS
  React.useEffect(() => {
    const tick = () => setNow(Date.now())
    if (shows) {
      const timer = setInterval(tick, 30_000)
      return () => clearInterval(timer)
    }
    const timer = setTimeout(tick, Math.max(0, since + SHOW_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [shows, since])
  if (!shows) return null
  return (
    <div
      data-slot="saved-line"
      // Above the queue of the composer, as the plan line sits.
      className="relative shrink-0 -translate-y-[var(--conversation-overlay,0px)] px-4 md:px-5"
    >
      <p
        role="status"
        className="mx-auto flex w-full max-w-(--chat-width) items-start gap-2 pb-2 text-ui leading-5 text-muted-foreground"
      >
        <WifiOffIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>
          <span className="font-medium text-foreground">
            {machine?.info?.name ?? "The machine"} does not answer.
          </span>{" "}
          This is the copy on this device, last in step{" "}
          {shortAge(now - inStepAt)} ago.
        </span>
      </p>
    </div>
  )
}
