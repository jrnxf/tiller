// The rows of the Repositories screen, from the thread list and the runner's
// folders (desktop shell spec 5.12 and 5.13). The screen and the count of its
// section in the settings dialog both call `useRepositoryRows`, so the count
// is the number of rows that the screen shows (issue 22).
import { openThreadsOf } from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { useRunnerFolders } from "@/api/protocol-source"
import {
  repositoryRows,
  type RepositoryRow,
  type RunnerFolder,
} from "@/api/workspace-view"
import { useThreadListSnapshot } from "@/app/thread-list"

const NO_FOLDERS: readonly RunnerFolder[] = []

export type RepositoryRowsView = {
  rows: RepositoryRow[]
  /**
   * The thread list and the runner's list settled (an answer or a failure),
   * so the rows do not grow after this.
   */
  settled: boolean
}

export function useRepositoryRows(): RepositoryRowsView {
  const snapshot = useThreadListSnapshot()
  // Undefined while the runner's list loads, null with no runner list.
  const runnerFolders = useRunnerFolders()
  const { groups, threads, needsYou, now } = snapshot
  const rows = React.useMemo(() => {
    const open = openThreadsOf(threads, { needsYou, now })
    return repositoryRows(
      groups,
      runnerFolders ?? NO_FOLDERS,
      new Set(open.map(({ summary }) => summary.id)),
    )
  }, [groups, threads, needsYou, now, runnerFolders])
  return { rows, settled: snapshot.loaded && runnerFolders !== undefined }
}
