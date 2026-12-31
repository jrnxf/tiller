// The line of a branch (edit and branch spec 6): the thread that it came from,
// and that the files did not go back.
import { titleOf } from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { useMachineKey } from "@/app/machine"
import { useThreadListValue } from "@/app/thread-list"
import { MarkerRow } from "@/components/chat/markers"
import { cn } from "@/lib/utils"

/** What the line knows of the first thread. */
type First = { title: string } | "asks" | "deleted" | "unknown"

/**
 * The first thread of a branch: its title of now. The list of the machine
 * leaves archived threads out, so a thread that it does not hold is looked up
 * in the archive once.
 */
function useFirstThread(threadId: string): First {
  const machine = useMachineKey()
  const client = useThreadActions()?.client
  const listed = useThreadListValue(({ all, archived }) => {
    const row = [...all, ...archived].find(
      ({ source, summary }) => source === machine && summary.id === threadId,
    )
    return row === undefined ? null : titleOf(row.summary)
  })
  // The list that this device kept can be old: only a list of the machine
  // says that it does not hold the thread.
  const loaded = useThreadListValue(({ sources }) => {
    const own = sources.find(({ config }) => config.key === machine)
    return own?.loaded === true && own.saved !== true
  })
  const archive = useQuery({
    queryKey: ["protocol", "archived-title", machine, threadId],
    queryFn: async () => {
      const row = (await client?.threads("only"))?.find(
        ({ id }) => id === threadId,
      )
      return row === undefined ? null : titleOf(row)
    },
    enabled: loaded && listed === null && client !== undefined,
    staleTime: 0,
  })
  // An archive takes the thread out of the list before the answer comes: the
  // last title stands in between.
  const [last, setLast] = React.useState(listed)
  if (listed !== null && listed !== last) setLast(listed)
  if (listed !== null) return { title: listed }
  if (archive.isSuccess && !archive.isFetching) {
    return archive.data === null ? "deleted" : { title: archive.data }
  }
  if (last !== null) return { title: last }
  return archive.isError ? "unknown" : "asks"
}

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
  const first = useFirstThread(thread)
  return (
    <div
      data-slot="branched-from"
      className={cn("flex flex-col gap-1 py-1", afterTurn && "mt-7")}
    >
      <MarkerRow truncate>
        {first === "deleted" ? (
          "Branched from a deleted thread"
        ) : (
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="shrink-0">Branched from</span>
            <Link
              to="/threads/$threadId"
              params={{ threadId: thread }}
              data-command="open-first-thread"
              className={
                first === "asks"
                  ? "invisible"
                  : "min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
              }
            >
              {typeof first === "string" ? "another thread" : first.title}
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
