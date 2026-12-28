// The plan limits (more drivers spec 5.8). The shell reads `GET /v1/limits`
// of its runner through the protocol source of the page, and a dev build in
// the browser reads the fake source. A page from the door of a runner reads
// that runner. Another browser has no runner: the
// sidebar foot, the phone and Usage read the last limits that each Mac sent
// to the hub (`usePlanUsageRead`).
import {
  focusManager,
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import { atDoor } from "../lib/shell"
import { hubRunnersQuery } from "./access"
import {
  limitsOfRunners,
  newestLimits,
  planLimitsReadOf,
  type LimitsReading,
  type PlanLimitsRead,
} from "./limits-view"
import { HOME, useOtherMachines } from "./other-machines"
import {
  otherClient,
  protocolClient,
  protocolProvidersQuery,
} from "./protocol-source"
import { readsMacRunner } from "./runner-settings"
import { useMachineKey } from "@/app/machine"

import type { RunnerView } from "@jrnxf/tiller/chat/client"
import type {
  HubRunnerList,
  PlanLimits,
  ProviderInfo,
} from "@jrnxf/tiller/chat/protocol"

/** The page reads the limits of one runner, and not those that a hub holds. */
const readsRunner = readsMacRunner || atDoor

const NO_LIMITS: readonly PlanLimits[] = []

export const planLimitsQuery = queryOptions({
  queryKey: ["protocol", "limits"],
  queryFn: async (): Promise<readonly PlanLimits[]> => {
    const client = await protocolClient()
    return client === null ? NO_LIMITS : client.limits()
  },
  // The runner keeps the windows in memory, so a read is cheap. Each Codex
  // process and each Claude turn moves them, so read again as the host
  // usage does.
  refetchInterval: 30_000,
  // The runner is on this Mac, so a failed read does not pass with a second
  // try a second later. The app default (two retries, 1s and 2s apart) held
  // the error line back about 3s more. The read of the interval is the
  // retry, and the shell reads again when the runner comes back.
  retry: false,
})

/** The limits of a machine, by the key of its source. */
export const planLimitsAt = (key: string) =>
  key === HOME
    ? planLimitsQuery
    : queryOptions({
        ...planLimitsQuery,
        queryKey: ["protocol", "limits", key],
        queryFn: async (): Promise<readonly PlanLimits[]> =>
          (await otherClient(key)?.limits()) ?? NO_LIMITS,
      })

/**
 * Starts the read of the limits and of the provider list, for the loader of
 * Usage. The loader does not wait: on a cold start the window would stay
 * blank until the runner answers (950ms for an 800ms answer, against 240ms).
 * A move to Usage in the app finds the limits in the cache, since the
 * sidebar foot reads them, so the meters show with no skeleton. Else the
 * skeleton has two cards for each ready provider, from the provider list.
 */
export function startPlanLimits(client: QueryClient): void {
  if (!readsRunner) return
  void client.prefetchQuery(protocolProvidersQuery)
  void client.prefetchQuery(planLimitsQuery)
}

/**
 * Reads the limits and the provider list again. While the window is hidden
 * it only marks them stale: TanStack Query reads a stale query again when
 * the window shows (`refetchOnWindowFocus`, on `visibilitychange`).
 */
export async function readPlanLimitsAgain(client: QueryClient): Promise<void> {
  const refetchType = focusManager.isFocused() ? "active" : "none"
  await Promise.all([
    client.invalidateQueries({
      queryKey: planLimitsQuery.queryKey,
      refetchType,
    }),
    client.invalidateQueries({
      queryKey: protocolProvidersQuery.queryKey,
      refetchType,
    }),
  ])
}

/**
 * Reads the limits again when the runner of this Mac comes back. A read
 * that failed while the runner started does not retry, so without this the
 * composer line, the sidebar foot and "This Mac" of Usage would stay empty
 * until the next read of the interval, up to 30s later. The shell mounts it
 * once, for every page.
 */
export function useReadPlanLimitsWhenRunnerReturns(
  state: RunnerView["state"],
): void {
  const client = useQueryClient()
  // The view is "ok" before the first read. If that read fails, the view
  // goes to "starting", and its return to "ok" reads the limits again.
  const last = React.useRef(state)
  React.useEffect(() => {
    const was = last.current
    last.current = state
    if (state !== "ok" || was === "ok") return
    void readPlanLimitsAgain(client)
  }, [client, state])
}

/**
 * The plan limits of the machine of this part of the page (this Mac in the
 * shell), and whether the first read failed. A later
 * failed read keeps the limits of the last read that answered, as the query
 * does. With no runner, or a runner with no such path, the list is empty.
 */
export function usePlanLimitsRead(): PlanLimitsRead {
  const query = useQuery({
    ...planLimitsAt(useMachineKey()),
    enabled: readsRunner,
  })
  if (!readsRunner) return { limits: NO_LIMITS, failed: false }
  return planLimitsReadOf(query)
}

/**
 * The plan limits of this Mac. Undefined while the first read runs, and
 * empty with no runner, a runner with no such path, or a first read that
 * failed.
 */
export function usePlanLimits(): readonly PlanLimits[] | undefined {
  return usePlanLimitsRead().limits
}

const limitsOfHub = ({ runners }: HubRunnerList) => limitsOfRunners(runners)

/**
 * The readings of the other machines of this device. A machine that does not
 * answer keeps its last one, which then says how old it is.
 */
function useOtherLimits(): readonly LimitsReading[] {
  const machines = useOtherMachines()
  return useQueries({
    queries: machines
      .filter((machine) => !machine.signedOut)
      .map((machine) => planLimitsAt(machine.key)),
  }).flatMap(({ data = NO_LIMITS, dataUpdatedAt, errorUpdatedAt }) =>
    data.map((limits) => ({
      ...limits,
      online: errorUpdatedAt <= dataUpdatedAt,
    })),
  )
}

/**
 * The plan limits for the sidebar foot, the phone and Usage: the newest of
 * each provider from the machines of this page, or in the browser those that
 * the Macs sent to the hub. A Mac sends them each minute.
 */
export function usePlanUsageRead(): PlanLimitsRead {
  const home = usePlanLimitsRead()
  const others = useOtherLimits()
  const hub = useQuery({
    ...hubRunnersQuery,
    refetchInterval: 30_000,
    enabled: !readsRunner,
    select: limitsOfHub,
  })
  if (!readsRunner) return planLimitsReadOf(hub)
  if (others.length === 0) return home
  // A home that is silent or off does not hide what another machine gave.
  return {
    limits: newestLimits([...(home.limits ?? NO_LIMITS), ...others]),
    failed: false,
  }
}

/**
 * The providers of this Mac: which are ready, and why not. Undefined before
 * the first read, and with no runner.
 */
export function useMacProviders(): readonly ProviderInfo[] | undefined {
  const { data } = useQuery({
    ...protocolProvidersQuery,
    enabled: readsRunner,
  })
  return data
}
