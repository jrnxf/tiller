// The rows of the Repositories screen, from the thread list, the runner's
// folders and two reads of the host with no Podman (desktop shell spec 5.12 and 5.13). The screen and
// the count of its section in the settings dialog both call `useRepositoryRows`, so the count
// is the number of rows that the screen shows (issue 22).
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useRunnerFolders } from "@/api/protocol-source"
import { repositoryNamesQuery, sidebarQuery } from "@/api/queries"
import {
  repositoryRows,
  type RepositoryRow,
  type RunnerFolder,
} from "@/api/workspace-view"
import { useThreadListSnapshot } from "@/app/thread-list"
import { readsHost } from "@/lib/shell"

const NO_WAITS: readonly string[] = []
const NO_FOLDERS: readonly RunnerFolder[] = []

export type RepositoryRowsView = {
  rows: RepositoryRow[]
  /**
   * The thread list and each read of the rows settled (an answer or a
   * failure), so the rows do not grow after this. With no host, the
   * thread list and the runner's list alone.
   */
  settled: boolean
  /** The marks read failed and holds no answer: the rows may miss one. */
  marksFailed: boolean
}

export function useRepositoryRows(): RepositoryRowsView {
  const snapshot = useThreadListSnapshot()
  const names = useQuery({ ...repositoryNamesQuery, enabled: readsHost })
  // The spelling of the host: the profile keys are lowercase there.
  const waitList = useQuery({
    ...sidebarQuery,
    enabled: readsHost,
    select: (sidebar) => sidebar.profiles.map((need) => need.repository),
  })
  // Undefined while the runner's list loads, null with no runner list.
  const runnerFolders = useRunnerFolders()
  const waitNames = waitList.data ?? NO_WAITS
  const rows = React.useMemo(
    () =>
      repositoryRows(snapshot.groups, {
        marks: names.data?.marks ?? [],
        waits: waitNames,
        profiled: names.data?.profiled ?? [],
        folders: runnerFolders ?? NO_FOLDERS,
      }),
    [snapshot.groups, names.data, waitNames, runnerFolders],
  )
  // A read that is disabled stays pending, so with no host only the list
  // counts.
  const hostSettled = !readsHost || (!names.isPending && !waitList.isPending)
  return {
    rows,
    settled: snapshot.loaded && runnerFolders !== undefined && hostSettled,
    marksFailed: readsHost && names.isError && names.data === undefined,
  }
}
