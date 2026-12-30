// The branch of the folder of a new thread, as its machine reads it (thread
// protocol 5.27).
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import { useThreadListValue } from "@/app/thread-list"

import type { FolderBranch } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "./protocol-client"

/** A branch can change in a terminal while the page shows. */
const BRANCH_POLL_MS = 15_000

/** The most time that a send waits for the branch. */
const SEND_WAIT_MS = 10_000

/** What the owner can do when the branch does not load. */
const WAY_OUT = `Pick “This checkout” to start there, or send it again.`

const branchKey = (machine: string, folder: string | null) => [
  "protocol",
  "folder-branch",
  machine,
  folder,
]

/** Shows `branch` on the page. A read on its way is older, so it ends. */
export async function showFolderBranch(
  queries: QueryClient,
  machine: string,
  folder: string,
  branch: FolderBranch | null,
): Promise<void> {
  const queryKey = branchKey(machine, folder)
  await queries.cancelQueries({ queryKey })
  queries.setQueryData(queryKey, branch)
}

/**
 * The branch of `folder`. Undefined: the machine did not say yet. Null: the
 * folder has no branch to show. `known` is false when a send must read it
 * first: no answer came since the page opened the folder, or the last read
 * failed. A read after a failure has no error yet, and no data. `failed` is
 * true until a read passes, and `branch` is then never null: an old "no branch"
 * says nothing of the folder of now. `read` is for a send that has no branch,
 * and shows its answer on the page. With no answer in time, its error has the
 * reason in words. It is not the read of the query: that one ends with its page.
 */
export function useFolderBranch({
  client,
  machine,
  folder,
  away,
}: {
  client: ProtocolClient
  /** The key of its source. */
  machine: string
  /** Null: no folder, or one that the owner does not trust. */
  folder: string | null
  away: boolean
}): {
  branch: FolderBranch | null | undefined
  known: boolean
  failed: boolean
  read: (folder: string, signal: AbortSignal) => Promise<FolderBranch | null>
} {
  // The threads that work on the machine. A change asks at once.
  const working = useThreadListValue(({ all }) =>
    all
      .flatMap(({ source, summary: { id, state, tasks = [] } }) =>
        source === machine &&
        (state === "running" || state === "waiting" || tasks.length > 0)
          ? [id]
          : [],
      )
      .toSorted()
      .join(" "),
  )
  const queries = useQueryClient()
  // The place whose last read for a send failed.
  const [unread, setUnread] = React.useState<string | null>(null)
  const at = `${machine} ${folder ?? ""}`
  const read = async (asked: string, signal: AbortSignal) => {
    const limit = AbortSignal.timeout(SEND_WAIT_MS)
    try {
      const branch = await client.folderBranch(
        asked,
        AbortSignal.any([signal, limit]),
      )
      await showFolderBranch(queries, machine, asked, branch)
      setUnread(null)
      return branch
    } catch (error) {
      setUnread(`${machine} ${asked}`)
      const why = limit.aborted
        ? `No answer in ${SEND_WAIT_MS / 1000}s.`
        : error instanceof Error
          ? error.message
          : ""
      throw new Error(
        ["The branch of this folder did not load.", WAY_OUT, why]
          .filter(Boolean)
          .join(" "),
        { cause: error },
      )
    }
  }
  const { data, refetch, isError, isFetchedAfterMount } = useQuery({
    queryKey: branchKey(machine, folder),
    queryFn: ({ signal }) =>
      folder === null ? null : client.folderBranch(folder, signal),
    enabled: folder !== null && !away,
    refetchOnMount: "always",
    refetchInterval: BRANCH_POLL_MS,
    retry: false,
  })
  const seen = React.useRef(working)
  React.useEffect(() => {
    if (seen.current === working) return
    seen.current = working
    if (folder !== null && !away) void refetch()
  }, [working, folder, away, refetch])
  if (folder === null) return { branch: null, known: true, failed: false, read }
  const known = isFetchedAfterMount && data !== undefined && !isError
  const failed = !known && (isFetchedAfterMount || unread === at)
  return { branch: failed ? (data ?? undefined) : data, known, failed, read }
}
