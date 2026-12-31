// The first thread of a branch (edit and branch spec 6), as this device knows
// it: the list of the machine leaves archived threads out, so a thread that it
// does not hold is looked up in the archive.
import { titleOf } from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadListValue } from "@/app/thread-list"

import type { ThreadListSnapshot } from "@jrnxf/tiller/chat/client"
import type { BranchOf, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** What this device knows of the first thread. */
export type FirstThread = {
  /** `asks`: the archive did not say yet. `unknown`: it gave no answer. */
  state: "found" | "asks" | "deleted" | "unknown"
  /** The last title that this device saw, or null. */
  title: string | null
  /** The archive is read now, so the state can change in a moment. */
  reads: boolean
}

type Archive = {
  machine: string
  client: () => Promise<ProtocolClient | null>
  /** False: the caller does not need the answer now. */
  enabled?: boolean
}

function listedThread(
  { all, archived }: ThreadListSnapshot,
  machine: string,
  thread: string,
): ThreadSummary | undefined {
  const here = ({ source, summary }: ThreadListSnapshot["all"][number]) =>
    source === machine && summary.id === thread
  return (all.find(here) ?? archived.find(here))?.summary
}

/**
 * The archive of the machine, for a thread that its list does not hold. It is
 * read again at each return to the window, and the last answer stands in that
 * time and after a read that failed.
 */
function useArchive(
  missing: string | null,
  { machine, client, enabled = true }: Archive,
) {
  // The list that this device kept can be old: only a list of the machine
  // says that it does not hold the thread.
  const loaded = useThreadListValue(({ sources }) => {
    const own = sources.find(({ config }) => config.key === machine)
    return own?.loaded === true && own.saved !== true
  })
  const { data, isError, isFetching } = useQuery({
    queryKey: ["protocol", "archive-of-first-thread", machine, missing],
    queryFn: async () => {
      const source = await client()
      if (source === null) throw new Error("The machine did not answer.")
      return source.threads("only")
    },
    enabled: enabled && loaded && missing !== null,
    staleTime: 0,
  })
  return { rows: data, isError, isFetching }
}

/** The first thread of a branch, with its title of now. */
export function useFirstThread(
  threadId: string | undefined,
  archive: Archive,
): FirstThread {
  const { machine } = archive
  const listed = useThreadListValue((snapshot) => {
    if (threadId === undefined) return null
    const summary = listedThread(snapshot, machine, threadId)
    return summary === undefined ? null : titleOf(summary)
  })
  const answer = useArchive(
    listed === null ? (threadId ?? null) : null,
    archive,
  )
  // An archive takes the thread out of the list before the answer comes: the
  // last title stands in between.
  const [last, setLast] = React.useState(listed)
  if (listed !== null && listed !== last) setLast(listed)
  if (listed !== null) return { state: "found", title: listed, reads: false }
  const reads = answer.isFetching
  if (answer.rows !== undefined) {
    const row = answer.rows.find(({ id }) => id === threadId)
    return row === undefined
      ? { state: "deleted", title: null, reads }
      : { state: "found", title: titleOf(row), reads }
  }
  return { state: answer.isError ? "unknown" : "asks", title: last, reads }
}

/**
 * Walks from a thread to the one that it is a branch of, and on. Gives the
 * first one that `find` does not know, with the last entry that came from it.
 * Null: each one is known.
 */
function walk(
  find: (id: string) => ThreadSummary | undefined,
  from: { id: string; copied: number },
) {
  let { id, copied } = from
  // A thread cannot be its own first thread, so the walk ends.
  for (let row = find(id); row !== undefined; row = find(id)) {
    if (row.branchOf === undefined) return null
    id = row.branchOf.thread
    copied = Math.min(copied, row.branchOf.copied)
  }
  return { id, copied }
}

/**
 * The last copied entry of a branch that no thread can branch from any more,
 * or 0. The session of a copied message is with the thread that it was sent
 * in, and the runner walks there from branch to branch. So one deleted thread
 * on the way closes each entry that came through it.
 */
export function useClosedCopies(
  branchOf: BranchOf | undefined,
  archive: Archive,
): number {
  const { machine } = archive
  const start = branchOf?.thread
  const copied = branchOf?.copied ?? 0
  // A string, as the list gives a new object at each read.
  const end = useThreadListValue((snapshot) => {
    if (start === undefined) return null
    const missing = walk((id) => listedThread(snapshot, machine, id), {
      id: start,
      copied,
    })
    return missing === null ? null : `${missing.copied} ${missing.id}`
  })
  const [through = "0", missing = null] = end?.split(" ") ?? []
  const { rows } = useArchive(missing, archive)
  return useThreadListValue((snapshot) => {
    if (missing === null || rows === undefined) return 0
    const gone = walk(
      (id) =>
        listedThread(snapshot, machine, id) ??
        rows.find((row) => row.id === id),
      { id: missing, copied: Number(through) },
    )
    return gone?.copied ?? 0
  })
}
