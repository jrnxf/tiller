import { keys } from "./keys"
import { refresh } from "./refresh"

import type { QueryClient, QueryKey } from "@tanstack/react-query"

/** What a caller knows about the run that changed. */
export type RunChange = {
  /** The run. With no id, any run may be the one that changed. */
  runId?: string | undefined
  /** The agent of the run. With no id, it may be a run of any agent. */
  agentId?: string | undefined
  /**
   * The thread of the run: the id of its first run. The thread page reads
   * the runs of the thread from that run, so a new run of the thread changes
   * it.
   */
  chain?: string | undefined
  /**
   * The run that this follow-up continues: the tip of the thread until now.
   * The page of that run reads the tip from its row, so it follows the
   * thread only when the row loads again.
   */
  continues?: string | null | undefined
}

/**
 * The query caches that go stale when a run changes. This is the one list:
 * a cache that shows data of a run gets its key here, and every caller has it.
 * An unknown id widens its part of the list to the prefix of the family.
 */
function staleKeys({
  runId,
  agentId,
  chain,
  continues,
}: RunChange): QueryKey[] {
  return [
    // The run row, the first run of its thread, and the thread feeds. The prefix of all runs covers
    // the feeds too, and a second mark would load them a second time.
    ...(runId === undefined
      ? [keys.allRuns]
      : [
          keys.run(runId),
          ...(chain === undefined || chain === runId ? [] : [keys.run(chain)]),
          ...(continues == null || continues === chain
            ? []
            : [keys.run(continues)]),
          keys.allFeeds,
        ]),
    // The newest runs of the agent.
    agentId === undefined ? keys.allAgentRuns : keys.agentRuns(agentId),
    // A run of a schedule moves its next slot.
    keys.schedule,
    // The machine answer counts the live runs and the queued runs.
    keys.machine,
  ]
}

/**
 * Marks stale all that a changed run can show in: the run, the runs of its
 * agent, the thread lists, the schedule and the machine.
 * The set is the same for every kind of change, so no caller has its own
 * list. That is cheap: a stale mark loads again only the queries on screen.
 */
export function runChanged(client: QueryClient, change: RunChange = {}): void {
  for (const queryKey of staleKeys(change)) void refresh(client, queryKey)
}

/**
 * Marks stale what a change of the workspace row of a run can show in: the
 * row of that run, the feeds, whose failed rows say if a retry can copy the
 * volume, and the machine, which lists the live sandboxes and the disk. A
 * chat page reads each of its runs with the query of that run, so the row
 * of a source run loads again there too. The state and the cost
 * of the run did not change, so the rest of `runChanged` stays.
 */
export function workspaceChanged(
  client: QueryClient,
  { runId, agentId }: { runId: string; agentId: string },
): void {
  for (const queryKey of [
    keys.run(runId),
    keys.allFeeds,
    keys.agentRuns(agentId),
    keys.machine,
  ]) {
    void refresh(client, queryKey)
  }
}
