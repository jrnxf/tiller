// The ACP agents of the owner (more drivers issue 11): the shell reaches the
// runner through the bridge, and a dev build in the browser reads the fake
// source. A page at a door has no agents of its own.
import {
  acpAgentsPath,
  noAcpAgentsPath,
  type AcpAgentsPath,
} from "@jrnxf/tiller/chat/client"
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"

import { readsMacRunner, runnerRequest } from "./runner-settings"
import { fakeSource, toBridge } from "./thread-sources"
import { shell } from "@/lib/shell"

import type {
  ProviderInfo,
  Receipt,
  RunnerCommand,
} from "@jrnxf/tiller/chat/protocol"

export const appAcpAgentsPath: AcpAgentsPath = shell
  ? acpAgentsPath(runnerRequest(toBridge))
  : import.meta.env.DEV
    ? acpAgentsPath(
        runnerRequest(async (request) => (await fakeSource()).fetch(request)),
      )
    : noAcpAgentsPath

const acpAgentsKey = ["runner", "acp-agents"] as const

/** The list of the new thread screen, which holds the agents too. */
const providersKey = ["protocol", "providers"] as const

/** How often a list reads again while the runner checks an agent. */
const CHECK_POLL_MS = 1000

/**
 * The refetch interval of a list of providers: short while the runner
 * checks an agent, as no request waits for a check (`runner/providers/acp.ts`).
 */
export function whileChecking(
  providers: readonly ProviderInfo[] | undefined,
): number | false {
  return providers?.some((provider) => provider.checking === true)
    ? CHECK_POLL_MS
    : false
}

/**
 * How long one read of the agents may take. Settings holds back the groups
 * under Providers until the first read answers, so a runner that is down or
 * hung must not hold them for the 10s of the bridge.
 */
const READ_TIMEOUT_MS = 2000

/** The agents of the runner of this Mac, the oldest first. */
export const acpAgentsQuery = queryOptions({
  queryKey: acpAgentsKey,
  queryFn: async ({ signal }) => {
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS)
    try {
      return await appAcpAgentsPath.list(AbortSignal.any([signal, timeout]))
    } catch (error) {
      // The abort gives "signal timed out", and a bridge with no runner
      // behind it gives "Failed to fetch".
      if (timeout.aborted || error instanceof TypeError) {
        throw new Error("The runner did not answer.", { cause: error })
      }
      throw error
    }
  },
  refetchInterval: (query) => whileChecking(query.state.data),
  // One read, and no retries: a failed read shows the error row with "Try
  // again" at once, and the groups under it show too. "Try again" reads
  // again. A new read on mount would hide the row again while it runs.
  retry: false,
  retryOnMount: false,
})

/**
 * How long the loader of Settings waits for the agents. It is under the
 * pending time of the router (150ms), so the pending screen never shows: a
 * quick answer opens Settings with its rows in one paint, and a slow one does
 * not keep the window blank on a cold start.
 */
const LOAD_WAIT_MS = 100

/**
 * The first read of the agents, for the loader of Settings. The list of the
 * new thread screen holds the agents too, so a move from there reads
 * nothing. A failed read does not stop the screen: the group shows the
 * error.
 */
export async function loadAcpAgents(client: QueryClient): Promise<void> {
  if (!readsMacRunner) return
  const providers = client.getQueryState<ProviderInfo[]>(providersKey)
  if (
    client.getQueryData(acpAgentsKey) === undefined &&
    providers?.data !== undefined
  ) {
    client.setQueryData(
      acpAgentsKey,
      providers.data.filter((provider) => provider.kind === "acp"),
      { updatedAt: providers.dataUpdatedAt },
    )
  }
  const read = client.ensureQueryData(acpAgentsQuery).catch(() => undefined)
  await Promise.race([
    read,
    new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS)),
  ])
}

/** The agents of the runner of this Mac, the oldest first. */
export function useAcpAgents() {
  return useQuery({ ...acpAgentsQuery, enabled: readsMacRunner })
}

/**
 * True once the list of agents answered, with the agents or an error, or
 * when the app has no runner. Until then Settings holds back the groups from
 * Providers down: the number of rows is not known, and rows that came later
 * would push the groups under them down.
 */
export function useAcpAgentsAnswered(): boolean {
  const { data, error } = useAcpAgents()
  return !readsMacRunner || data !== undefined || error !== null
}

/**
 * Sends one runner command, then reads the agents and the providers of the
 * new thread screen again.
 */
export async function sendAcpCommand(
  client: QueryClient,
  command: RunnerCommand,
): Promise<Receipt> {
  const receipt = await appAcpAgentsPath.send(command)
  await Promise.all([
    client.invalidateQueries({ queryKey: acpAgentsKey }),
    client.invalidateQueries({ queryKey: providersKey }),
  ])
  return receipt
}
