// The branch of the folder of a new thread, as its machine reads it (thread
// protocol 5.27).
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadListValue } from "@/app/thread-list"

import type { FolderBranch } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "./protocol-client"

/** A branch can change in a terminal while the page shows. */
const BRANCH_POLL_MS = 15_000

/**
 * The branch of `folder`. Undefined: the machine did not say yet. Null: the
 * folder has no branch to show.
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
}): FolderBranch | null | undefined {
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
  const { data, refetch } = useQuery({
    queryKey: ["protocol", "folder-branch", machine, folder],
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
  return folder === null ? null : data
}
