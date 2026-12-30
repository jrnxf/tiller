// The agents of the runner, for Settings, and the add and the remove of an
// ACP agent of the owner (more drivers issue 11): the shell reaches the
// runner through the bridge, and a dev build in the browser reads the fake
// source. A page at a door has no agents of its own.
import {
  acpAgentsPath,
  noAcpAgentsPath,
  type AcpAgentsPath,
} from "@jrnxf/tiller/chat/client"
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"
import * as React from "react"

import { readsMacRunner, runnerRequest } from "./runner-settings"
import { fakeSource, toBridge } from "./thread-sources"
import { recall, remember } from "@/lib/remember"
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
 * How long one read of the agents may take. The runner answers at once and
 * waits for no check, so a slow answer is a runner that is down or hung.
 */
const READ_TIMEOUT_MS = 2000

/** The owner fixes a problem in a terminal: the row follows in some seconds. */
const PROBLEM_POLL_MS = 5000
/** An open page still sees a sign-out, or a runner that went off. */
const OPEN_POLL_MS = 15_000

/** The rows of the last visit, for the shape of the skeleton. */
const SHAPE_KEY = "tiller.agents-shape.v2"

/**
 * An agent of the last visit. `env`: the number of its variables, or null for
 * an agent that comes with the app.
 */
export type AgentShape = { id: string; env: number | null }

const FIRST_SHAPE: readonly AgentShape[] = [
  { id: "claude", env: null },
  { id: "codex", env: null },
]

/** The last read failed, so the rows before it say nothing of now. */
type ReadState = { dataUpdatedAt: number; errorUpdatedAt: number }

// `isError` is false while a failed query reads again, so the row would
// flicker. The times of the last answer and the last failure do not.
const isDown = ({ dataUpdatedAt, errorUpdatedAt }: ReadState) =>
  errorUpdatedAt > dataUpdatedAt

/** The agents of the runner of this Mac: Claude, Codex, then the added ones. */
export const acpAgentsQuery = queryOptions({
  queryKey: acpAgentsKey,
  queryFn: async ({ signal }) => {
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS)
    try {
      const agents = await appAcpAgentsPath.list(
        AbortSignal.any([signal, timeout]),
      )
      remember(
        SHAPE_KEY,
        agents.map(({ id, agent }): AgentShape => ({
          id,
          env: agent?.env.length ?? null,
        })),
      )
      return agents
    } catch (error) {
      // The abort gives "signal timed out", and a bridge with no runner
      // behind it gives "Failed to fetch".
      if (timeout.aborted || error instanceof TypeError) {
        throw new Error("The runner did not answer.", { cause: error })
      }
      throw error
    }
  },
  refetchInterval: ({ state }) => {
    if (isDown(state)) return PROBLEM_POLL_MS
    const all = state.data?.map(({ status }) => status) ?? []
    if (all.some((status) => status?.checking)) return CHECK_POLL_MS
    return all.some((status) => status?.problem !== undefined)
      ? PROBLEM_POLL_MS
      : OPEN_POLL_MS
  },
  // A failed read shows the error row with "Try again" at once.
  retry: false,
})

/** The first read of the agents, when Settings opens. */
export function loadAcpAgents(client: QueryClient): void {
  if (readsMacRunner) void client.prefetchQuery(acpAgentsQuery)
}

export type AgentsRead = {
  /** Undefined until the first answer, and while the runner is down. */
  agents: ProviderInfo[] | undefined
  /** Why the last read failed, or null. */
  error: Error | null
  reading: boolean
  readAgain: () => void
}

/** The agents of the runner of this Mac, and how the last read went. */
export function useAcpAgents(): AgentsRead {
  const query = useQuery({ ...acpAgentsQuery, enabled: readsMacRunner })
  const down = isDown(query)
  const [failure, setFailure] = React.useState<Error | null>(null)
  if (query.error !== null && query.error !== failure) setFailure(query.error)
  return {
    agents: down ? undefined : query.data,
    error: down ? (query.error ?? failure) : null,
    reading: query.isFetching,
    readAgain: () => void query.refetch(),
  }
}

/** The shape of the rows before the first answer. */
export function agentsShape(): readonly AgentShape[] {
  return recall<AgentShape[]>(SHAPE_KEY) ?? FIRST_SHAPE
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
