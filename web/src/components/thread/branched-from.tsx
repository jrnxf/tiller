// The line of a branch (edit and branch spec 6): the thread that it came from,
// and that the files did not go back.
import { Link } from "@tanstack/react-router"

import { useFirstThread } from "./first-thread"
import { useThreadActions } from "./thread-actions"
import { useMachineKey } from "@/app/machine"
import { MarkerRow } from "@/components/chat/markers"
import { cn } from "@/lib/utils"

/**
 * "Branched from <title>", with a link. The second row stands under it, not
 * after it, so the line has one height at each width and with each title.
 */
export function BranchedFrom({
  thread,
  afterTurn = false,
}: {
  thread: string
  /** It stands in the item of a turn, with the room of two items over it. */
  afterTurn?: boolean
}) {
  const machine = useMachineKey()
  const client = useThreadActions()?.client ?? null
  const first = useFirstThread(thread, {
    machine,
    client: () => Promise.resolve(client),
    enabled: client !== null,
  })
  return (
    <div
      data-slot="branched-from"
      className={cn("flex flex-col gap-1 py-1", afterTurn && "mt-7")}
    >
      <MarkerRow truncate>
        {first.state === "deleted" ? (
          "Branched from a deleted thread"
        ) : (
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="shrink-0">Branched from</span>
            <Link
              to="/threads/$threadId"
              params={{ threadId: thread }}
              data-command="open-first-thread"
              className={
                first.title === null && first.state === "asks"
                  ? "invisible"
                  : "min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
              }
            >
              {first.title ?? "another thread"}
            </Link>
          </span>
        )}
      </MarkerRow>
      <p className="text-center text-xs text-pretty text-muted-foreground">
        The files are as they are now, not as they were then.
      </p>
    </div>
  )
}
