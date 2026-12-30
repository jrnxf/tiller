// The approvals of the git shell settings on this Mac (runner spec 5.11),
// for Settings: the shell reaches the runner through the bridge, and a dev
// build in the browser reads the fake source. A page at a door
// lists none.
import {
  readGitCommandApprovals,
  removeGitCommandApproval,
  type RunnerRequest,
} from "@jrnxf/tiller/chat/client"
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { readsMacRunner, runnerRequest } from "./runner-settings"
import { fakeSource, toBridge } from "./thread-sources"
import { shell } from "@/lib/shell"

const macRequest: RunnerRequest | null = shell
  ? runnerRequest(toBridge)
  : import.meta.env.DEV
    ? runnerRequest(async (request) => (await fakeSource()).fetch(request))
    : null

const approvalsKey = ["runner", "git-command-approvals"] as const

/**
 * Each approval of the runner of this Mac, the newest first. Null for a
 * runner with no such path.
 */
export const gitCommandApprovalsQuery = queryOptions({
  queryKey: approvalsKey,
  queryFn: async () => {
    if (macRequest === null) return null
    const approvals = await readGitCommandApprovals(macRequest)
    return approvals === null
      ? null
      : approvals.toSorted((a, b) => b.approvedAt - a.approvedAt)
  },
  retry: false,
})

export function useGitCommandApprovals() {
  return useQuery({ ...gitCommandApprovalsQuery, enabled: readsMacRunner })
}

/** Takes one approval back, then reads the list again. */
export function useRemoveGitCommandApproval() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      if (macRequest === null) return
      await removeGitCommandApproval(macRequest, id)
    },
    // The approval screen keeps its own reads of the commands and of the
    // approvals (`git-command-approval.tsx`), under the `git-commands` key.
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: approvalsKey }),
        client.invalidateQueries({ queryKey: ["git-commands"] }),
      ]),
  })
}
