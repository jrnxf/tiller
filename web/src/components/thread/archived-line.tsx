// The line above the composer of an archived thread: why no list shows it,
// and the way back. A message also takes the thread out of the archive, in
// the runner.
import { restAge } from "@jrnxf/tiller/chat/client"
import { ArchiveIcon } from "lucide-react"
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { useRowActions } from "@/components/row-menu"
import { Button } from "@/components/ui/button"
import { useClockValue } from "@/lib/clock"

export function ArchivedLine({
  threadId,
  archivedAt,
}: {
  threadId: string
  /** Undefined: the runner is older, and the line has no age. */
  archivedAt: number | undefined
}) {
  const snapshot = useThreadListSnapshot()
  const thread = [...snapshot.archived, ...snapshot.all].find(
    (row) => row.summary.id === threadId,
  )
  const actions = useRowActions()
  // A worktree comes back with its thread, which can take some seconds.
  const [leaving, setLeaving] = React.useState(false)
  const age = useClockValue((now) => {
    if (archivedAt === undefined) return ""
    const rest = restAge(now - archivedAt)
    return rest === "now" ? " just now" : ` ${rest} ago`
  })
  return (
    <div data-slot="archived-line" className="shrink-0 px-4 md:px-5">
      <div className="mx-auto w-full max-w-(--chat-width) pt-1 pb-3">
        <div className="flex h-11 items-center gap-2 rounded-md border bg-card pr-2 pl-3.5 text-sm text-muted-foreground">
          <ArchiveIcon aria-hidden className="size-3.75 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Archived{age}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={thread === undefined || leaving}
            onClick={() => {
              if (thread === undefined) return
              setLeaving(true)
              void actions
                .archive(thread, false)
                .finally(() => setLeaving(false))
            }}
          >
            Unarchive
          </Button>
        </div>
      </div>
    </div>
  )
}
