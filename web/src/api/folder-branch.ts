// The branch of the folder of a new thread, as its machine reads it (thread
// protocol 5.27).
import { useQuery, type QueryClient } from "@tanstack/react-query"
import * as React from "react"

import { useThreadListValue } from "@/app/thread-list"

import type { FolderBranch } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "./protocol-client"

/** A branch can change in a terminal while the page shows. */
const BRANCH_POLL_MS = 15_000

/** The most time that a send waits for the branch. */
const SEND_WAIT_MS = 10_000

const branchKey = (machine: string, folder: string | null) => [
  "protocol",
  "folder-branch",
  machine,
  folder,
]

/**
 * Reads the branch of `folder` for a send, and shows it on the page. It
 * throws the reason in words when the machine gives no answer in time. The
 * read is not the one of the query: that one ends with its page.
 */
export async function readBranchForSend({
  queries,
  client,
  machine,
  folder,
  signal,
}: {
  queries: QueryClient
  client: ProtocolClient
  /** The key of its source. */
  machine: string
  folder: string
  signal: AbortSignal
}): Promise<FolderBranch | null> {
  const limit = AbortSignal.timeout(SEND_WAIT_MS)
  try {
    const branch = await client.folderBranch(
      folder,
      AbortSignal.any([signal, limit]),
    )
    queries.setQueryData(branchKey(machine, folder), branch)
    return branch
  } catch (error) {
    const why = limit.aborted
      ? `No answer in ${SEND_WAIT_MS / 1000}s.`
      : error instanceof Error
        ? error.message
        : ""
    throw new Error(`The branch of this folder did not load. ${why}`.trim(), {
      cause: error,
    })
  }
}

/**
 * The branch of `folder`. Undefined: the machine did not say yet. Null: the
 * folder has no branch to show. `known` is false when a send must read it
 * first: no answer came since the page opened the folder, or the last read
 * failed. A read after a failure has no error yet, and no data.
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
}): { branch: FolderBranch | null | undefined; known: boolean } {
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
  return folder === null
    ? { branch: null, known: true }
    : {
        branch: data,
        known: isFetchedAfterMount && data !== undefined && !isError,
      }
}
