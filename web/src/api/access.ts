// The access paths of the hub (sign-in spec 5.10): the devices, the paired
// runners and the pairings, for Settings → Devices, the Machines screen and
// the pairing sheet (spec 5.11). Each answer is parsed with the schemas of
// `chat/protocol/access.ts`, so a field of a newer hub costs no screen.
//
// The browser build reads the hub on its own origin, with its cookie. The
// shell reads no hub until it has a paired one (sign-in issue 10).
import {
  deviceListSchema,
  deviceRowSchema,
  hubRunnerListSchema,
  pairingSchema,
  pairingStatusSchema,
  runnerAccessListSchema,
  type AccessKind,
  type DeviceClient,
  type DeviceRow,
  type HubRunnerList,
  type Pairing,
  type PairingStatus,
  type RunnerAccessRow,
} from "@jrnxf/tiller/chat/protocol"
import {
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

import { api } from "@/api/client"
import { readsHost } from "@/lib/shell"

/** The app reads a hub: the browser build, on the origin of the hub. */
export const readsHub = readsHost

/** The words of each client. A client of a newer hub reads "Device". */
export const CLIENT_LABEL: Record<DeviceClient | "unknown", string> = {
  browser: "Browser",
  "mac-app": "Mac app",
  "phone-app": "Phone app",
  unknown: "Device",
}

export const devicesKey = ["access", "devices"] as const
export const runnersAccessKey = ["access", "runners"] as const
export const hubRunnersKey = ["hub", "runners"] as const

/** `GET /v1/devices`: each device that can reach the hub. */
export const devicesQuery = queryOptions({
  queryKey: devicesKey,
  queryFn: async ({ signal }): Promise<DeviceRow[]> =>
    deviceListSchema.parse(await api.get("/v1/devices", signal)).devices,
})

/** `GET /v1/runners/access`: each runner paired with the hub. */
export const runnersAccessQuery = queryOptions({
  queryKey: runnersAccessKey,
  queryFn: async ({ signal }): Promise<RunnerAccessRow[]> =>
    runnerAccessListSchema.parse(await api.get("/v1/runners/access", signal))
      .runners,
})

/**
 * `GET /v1/runners`: each runner that ever opened a line to the hub, with
 * its line, its last numbers, its counts and its removal mark, and the
 * highest version of the hub (hub copy spec 5.12). A `machine` frame comes
 * each 60s, so Machines reads it again each 15s, as the Host card does.
 */
export const hubRunnersQuery = queryOptions({
  queryKey: hubRunnersKey,
  queryFn: async ({ signal }): Promise<HubRunnerList> =>
    hubRunnerListSchema.parse(await api.get("/v1/runners", signal)),
  refetchInterval: 15_000,
  // A removal or a pairing from the host command line sends the page no
  // event, so the list reads again each time the window comes back.
  refetchOnWindowFocus: "always",
})

const devicePath = (id: string) => `/v1/devices/${encodeURIComponent(id)}`
const pairingPath = (id: string) => `/v1/pairings/${encodeURIComponent(id)}`

/** `PATCH /v1/devices/:id`. The answer is the new row. */
export function useRenameDevice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) =>
      deviceRowSchema.parse(await api.patch(devicePath(id), { name })),
    onSuccess: (row) => {
      client.setQueryData<DeviceRow[]>(devicesKey, (rows) =>
        rows?.map((each) => (each.id === row.id ? row : each)),
      )
    },
  })
}

/**
 * `DELETE /v1/devices/:id`. The hub closes each stream of that device. A
 * removal of the device that asks is a sign out, which the caller handles.
 */
export function useRemoveDevice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.delete<undefined>(devicePath(id)),
    onSuccess: (_, id) => {
      client.setQueryData<DeviceRow[]>(devicesKey, (rows) =>
        rows?.filter((each) => each.id !== id),
      )
    },
  })
}

/** `DELETE /v1/runners/:id/access`: the runner can open no line again. */
export function useRemoveRunner() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (runner: string) =>
      api.delete<undefined>(`/v1/runners/${encodeURIComponent(runner)}/access`),
    onSuccess: (_, runner) => {
      client.setQueryData<RunnerAccessRow[]>(runnersAccessKey, (rows) =>
        rows?.filter((each) => each.runner !== runner),
      )
      // The runner now has the mark "Removed" on the hub, and its card of
      // a removed runner shows (hub copy spec 5.9).
      void client.invalidateQueries({ queryKey: hubRunnersKey })
    },
  })
}

/**
 * `DELETE /v1/runners/:id/copy`: deletes the threads of a removed runner
 * from the hub (hub copy spec 5.9). The list streams send `thread.gone`.
 */
export function useDeleteRunnerCopy() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (runner: string) =>
      api.delete<undefined>(`/v1/runners/${encodeURIComponent(runner)}/copy`),
    onSuccess: (_, runner) => {
      client.setQueryData<HubRunnerList>(hubRunnersKey, (list) =>
        list === undefined
          ? undefined
          : {
              ...list,
              runners: list.runners.map((each) =>
                each.id === runner
                  ? {
                      ...each,
                      threads: 0,
                      waiting: 0,
                      waitingThreads: [],
                      waitingThreadsMore: 0,
                    }
                  : each,
              ),
            },
      )
    },
  })
}

/**
 * `POST /v1/pairings`: a new pairing, with its code and its link. The link
 * must be `/pair` with the code in the fragment and no query, so the code
 * never reaches a server through the address (sign-in spec section 4).
 */
export async function createPairing(
  kind: AccessKind,
  signal?: AbortSignal,
): Promise<Pairing> {
  const pairing = pairingSchema.parse(
    await api.post("/v1/pairings", { kind }, signal),
  )
  if (!isPairingLink(pairing.link, pairing.code)) {
    throw new Error("The hub gave a pairing link of another shape.")
  }
  return pairing
}

/**
 * `<origin>/pair#<code>`: the code only in the fragment. The check reads
 * neither the scheme nor the host, so a hub answer that an attacker controls
 * could point the link at another site, over plain http too. It stays so on
 * purpose: the public origin of the hub need not be the origin of the page
 * (the fake service of the tests has another one).
 */
export function isPairingLink(link: string, code: string): boolean {
  const url = new URL(link)
  return (
    url.pathname === "/pair" && url.search === "" && url.hash === `#${code}`
  )
}

/** `GET /v1/pairings/:id`: open, used (and by whom) or ended. No code. */
export async function readPairing(
  id: string,
  signal?: AbortSignal,
): Promise<PairingStatus> {
  return pairingStatusSchema.parse(await api.get(pairingPath(id), signal))
}

/** `DELETE /v1/pairings/:id`: ends an open pairing. */
export function endPairing(id: string): Promise<undefined> {
  return api.delete<undefined>(pairingPath(id))
}

/**
 * Ends a pairing while the page goes away (a close or a reload of the tab).
 * `keepalive` lets the request outlive the page. A beacon cannot say it
 * carries JSON, which each state change of the service must.
 */
export function endPairingOnPageHide(id: string): void {
  void fetch(pairingPath(id), {
    method: "DELETE",
    keepalive: true,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
  }).catch(() => undefined)
}

/**
 * The warning of a removal. `last`: the current device is the only one that
 * is not expired, so after it no device can make a pairing, and only the
 * command line of the host can pair again.
 */
export function removalWarning(
  row: DeviceRow,
  rows: readonly DeviceRow[],
): "last" | "current" | "other" {
  if (!row.current) return "other"
  const others = rows.filter((each) => each.id !== row.id && !each.expired)
  return others.length === 0 ? "last" : "current"
}

/**
 * After a pairing is used, the lists read again to show the new row. A
 * runner that paired again is no longer removed, so the runners of the hub
 * read again with the paired ones.
 */
export function refreshAccess(client: QueryClient, kind: AccessKind): void {
  if (kind === "device") {
    void client.invalidateQueries({ queryKey: devicesKey })
    return
  }
  refreshRunners(client)
}

/** Reads the paired runners and the runners of the hub again, together. */
export function refreshRunners(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: runnersAccessKey })
  void client.invalidateQueries({ queryKey: hubRunnersKey })
}

/**
 * Where the pairings of a sheet come from, and its words. The sheet looks the
 * same for the hub and for the runner of this Mac.
 */
export type PairingSource = {
  /** A stable logical id. */
  id: string
  title: string
  /** Under the code: what to do with it. */
  line: string
  description: string
  /** Under "Paired: <name>". */
  pairedLine: string
  failedTitle: string
  create: () => Promise<Pairing>
  read: (id: string, signal: AbortSignal) => Promise<PairingStatus>
  end: (id: string) => Promise<unknown>
  /** Ends a pairing while the page goes away. */
  endOnPageHide: (id: string) => void
  /** After a redeem: the list of the devices reads the new row. */
  onUsed: (client: QueryClient) => void
}
