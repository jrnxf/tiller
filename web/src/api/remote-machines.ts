// The machines that the shell added over SSH (desktop shell spec 5.26). The
// main process keeps the list and runs ssh. The window only asks, so the
// browser build has none of it.

import {
  queryOptions,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import { shell } from "@/lib/shell"

import type {
  RemoteAddResult,
  RemoteLink,
  RemoteMachine,
} from "../../../desktop/contract"

export const remoteMachinesKey = ["remote-machines"] as const

/** The list of the shell. Read it only when `shell` is there. */
export const remoteMachinesQuery = queryOptions({
  queryKey: remoteMachinesKey,
  queryFn: (): Promise<RemoteMachine[]> =>
    shell === undefined ? Promise.resolve([]) : shell.remoteMachines(),
})

export const remoteLinksQuery = queryOptions({
  queryKey: ["remote-links"],
  queryFn: (): Promise<RemoteLink[]> =>
    shell === undefined ? Promise.resolve([]) : shell.remoteLinks(),
  // A change while no card shows reaches no listener.
  staleTime: 0,
})

/**
 * The connection to each added machine, as the main process says it. A new
 * connection writes its card too, so the cards read again.
 */
export function useRemoteLinks(): RemoteLink[] {
  const client = useQueryClient()
  const { data } = useSuspenseQuery(remoteLinksQuery)
  React.useEffect(() => {
    const stop = shell?.onRemoteLinks((links) => {
      client.setQueryData(remoteLinksQuery.queryKey, links)
      refreshRemoteMachines(client)
    })
    // The change between the first read and this listener.
    void client.invalidateQueries({ queryKey: remoteLinksQuery.queryKey })
    return stop
  }, [client])
  return data
}

/** The version of the app: the add downloads the runner of this version. */
export const appVersionQuery = queryOptions({
  queryKey: ["shell-version"],
  queryFn: (): Promise<string> =>
    shell === undefined ? Promise.resolve("") : shell.version(),
  enabled: shell !== undefined,
  staleTime: Number.POSITIVE_INFINITY,
})

/** Reads the list again, after an add or a reinstall wrote it. */
export function refreshRemoteMachines(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: remoteMachinesKey })
}

function needShell() {
  if (shell === undefined)
    throw new Error("Only the Mac app adds a machine over SSH.")
  return shell
}

/** Reconnect: one `start --json` over ssh. The card shows its result. */
export function useReconnectMachine() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string): Promise<RemoteAddResult> =>
      needShell().reconnectRemoteMachine(id),
    onSettled: () => refreshRemoteMachines(client),
  })
}

/** Reinstall: the add again, on the host of a card. */
export function useReinstallMachine() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (host: string): Promise<RemoteAddResult> =>
      needShell().addRemoteMachine(host),
    onSettled: () => refreshRemoteMachines(client),
  })
}

export function useRemoveMachine() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: { id: string; what: "mac" | "runner" }) => {
      const result = await needShell().removeRemoteMachine(input.id, input.what)
      if (!result.ok) throw new Error(result.fault.message)
      return result
    },
    onSettled: () => refreshRemoteMachines(client),
  })
}
