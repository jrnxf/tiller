// The phone access of the runner of this Mac (no server spec 5.3), for
// Settings → Phone: the door, the check of its public address, Tailscale, the
// pairings and the paired devices. The shell asks the socket of the runner
// through the bridge, and a dev build in the browser asks the fake source.
// The door itself serves none of these paths, so a phone never reads them.
import {
  appleKeyStateSchema,
  appleKeyTestSchema,
  deviceClientOf,
  DEVICES_EVENT,
  doorCheckSchema,
  doorSchema,
  doorServeSchema,
  doorTailscaleSchema,
  pairingStatusSchema,
  runnerDeviceListSchema,
  runnerPairingSchema,
  type AppleKeyPut,
  type AppleKeyState,
  type Door,
  type DoorPatch,
  type DoorServe,
  type RunnerDeviceRow,
} from "@jrnxf/tiller/chat/protocol"
import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"

import { CLIENT_LABEL, isPairingLink, type PairingSource } from "@/api/access"
import { ApiRequestError } from "@/api/client"
import { followLive } from "@/api/live-stream"
import { runnerRequest } from "@/api/runner-settings"
import { FAKE_BASE, fakeSource, toBridge } from "@/api/thread-sources"
import { shell } from "@/lib/shell"

const send = runnerRequest(
  shell
    ? toBridge
    : async (request: Request) => (await fakeSource()).fetch(request),
)

/** The JSON of an answer, or null for one with no body. */
async function ask(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options: { body?: unknown; signal?: AbortSignal } = {},
): Promise<unknown> {
  const { body, ...rest } = options
  const response = await send(path, {
    method,
    ...rest,
    ...(method === "GET"
      ? {}
      : { headers: { "content-type": "application/json" } }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (response.status === 204) return null
  const value: unknown = await response.json().catch(() => null)
  if (response.ok) return value
  const { message } = (value ?? {}) as { message?: unknown }
  throw new ApiRequestError(
    response.status === 404 ? "not_found" : "internal",
    typeof message === "string"
      ? message
      : `The runner answered ${response.status}.`,
    response.status,
  )
}

const doorKey = ["phone", "door"] as const
const tailscaleKey = ["phone", "tailscale"] as const
export const phonesKey = ["phone", "devices"] as const

/** `GET /v1/door`. The runner tries a port that is taken again on its own. */
export const doorQuery = queryOptions({
  queryKey: doorKey,
  queryFn: async ({ signal }): Promise<Door> =>
    doorSchema.parse(await ask("GET", "/v1/door", { signal })),
  refetchInterval: 5_000,
})

/** `PATCH /v1/door`. The screen then shows what the runner answers. */
export function useChangeDoor() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (patch: DoorPatch) => {
      // A read that runs now could land after the write, with the old values.
      await client.cancelQueries({ queryKey: doorKey })
      return doorSchema.parse(await ask("PATCH", "/v1/door", { body: patch }))
    },
    onSuccess: (door) => client.setQueryData(doorKey, door),
  })
}

/**
 * `POST /v1/door/check`: does the public address reach this runner? The key
 * holds what can change the answer, so a new address is checked at once.
 * `waiting`: the screen goes on when the address answers, so it asks again on
 * its own. Tailscale can need some time for the certificate of a new address.
 */
export function doorCheckQuery(
  door: Door | undefined,
  { serving, waiting }: { serving: boolean; waiting: boolean },
) {
  return queryOptions({
    queryKey: ["phone", "check", door?.origin, door?.port, serving],
    queryFn: async ({ signal }) =>
      doorCheckSchema.parse(await ask("POST", "/v1/door/check", { signal })),
    enabled: door?.state === "on",
    // A failure is an answer here: the row shows it with "Check again".
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      waiting && query.state.data?.result !== "ok" ? 3_000 : false,
  })
}

/**
 * `GET /v1/door/tailscale`. The owner signs in, connects it or changes its
 * rules in another program, which tells the window nothing, so the screen
 * reads again.
 */
export function tailscaleQuery(door: Door | undefined) {
  return queryOptions({
    queryKey: [...tailscaleKey, door?.port],
    queryFn: async ({ signal }) =>
      doorTailscaleSchema.parse(
        await ask("GET", "/v1/door/tailscale", { signal }),
      ),
    enabled: door !== undefined,
    refetchInterval: (query) =>
      query.state.data?.state === "serving" ? 30_000 : 5_000,
  })
}

/**
 * `POST /v1/door/tailscale`: the runner makes or removes the rule of Tailscale
 * that leads to the door. A `problem` in the answer says why it did not.
 */
export function useServeTailscale() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (on: boolean): Promise<DoorServe> => {
      // A read that runs now could land after the write, with the old values.
      await Promise.all(
        [doorKey, tailscaleKey].map((queryKey) =>
          client.cancelQueries({ queryKey }),
        ),
      )
      return doorServeSchema.parse(
        await ask("POST", "/v1/door/tailscale", { body: { on } }),
      )
    },
    onSuccess: ({ door, tailscale }) => {
      client.setQueryData(doorKey, door)
      client.setQueryData([...tailscaleKey, door.port], tailscale)
    },
  })
}

async function readPhones(signal?: AbortSignal): Promise<RunnerDeviceRow[]> {
  const list = await ask("GET", "/v1/devices", { signal })
  return runnerDeviceListSchema.parse(list).devices
}

/** `GET /v1/devices`: each device that can come through the door. */
export const phonesQuery = queryOptions({
  queryKey: phonesKey,
  queryFn: ({ signal }) => readPhones(signal),
  // The last use of a phone changes with no event.
  refetchInterval: 15_000,
})

/** `DELETE /v1/devices/:id`. The runner closes each open stream of it. */
export function useRemovePhone() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      await client.cancelQueries({ queryKey: phonesKey })
      await ask("DELETE", `/v1/devices/${encodeURIComponent(id)}`)
    },
    onSuccess: (_, id) =>
      client.setQueryData<RunnerDeviceRow[]>(phonesKey, (rows) =>
        rows?.filter((each) => each.id !== id),
      ),
  })
}

const appleKeyKey = ["phone", "apple-key"] as const
const APPLE_KEY_PATH = "/v1/push/apple-key"

/** `GET /v1/push/apple-key`: the push key of Apple, with no text of it. */
export const appleKeyQuery = queryOptions({
  queryKey: appleKeyKey,
  queryFn: async ({ signal }): Promise<AppleKeyState> =>
    appleKeyStateSchema.parse(await ask("GET", APPLE_KEY_PATH, { signal })),
  // A phone that turns its alerts on, and a key that Apple refuses, send no
  // event.
  refetchInterval: 15_000,
})

/** Runs a write, and then shows the state that its answer holds. */
function useAppleKeyChange<Input, Answer>(
  write: (input: Input) => Promise<Answer>,
  stateOf: (answer: Answer) => AppleKeyState,
) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: Input) => {
      await client.cancelQueries({ queryKey: appleKeyKey })
      return write(input)
    },
    onSuccess: (answer) => client.setQueryData(appleKeyKey, stateOf(answer)),
    // The cache of mutations keeps the input, which can be the key.
    gcTime: 0,
  })
}

/** `PUT /v1/push/apple-key`. */
export function useAddAppleKey() {
  return useAppleKeyChange(
    async (body: AppleKeyPut) =>
      appleKeyStateSchema.parse(await ask("PUT", APPLE_KEY_PATH, { body })),
    (state) => state,
  )
}

/** `DELETE /v1/push/apple-key`. */
export function useRemoveAppleKey() {
  return useAppleKeyChange(
    async (_: void) =>
      appleKeyStateSchema.parse(await ask("DELETE", APPLE_KEY_PATH)),
    (state) => state,
  )
}

/** `PUT /v1/push/relay`: the relay of the publisher, on or off. */
export function useSetRelay() {
  return useAppleKeyChange(
    async (on: boolean) =>
      appleKeyStateSchema.parse(
        await ask("PUT", "/v1/push/relay", { body: { on } }),
      ),
    (state) => state,
  )
}

/** `POST /v1/push/apple-key/test`: an alert to each phone with the app. */
export function useTestAppleKey() {
  return useAppleKeyChange(
    async (_: void) =>
      appleKeyTestSchema.parse(await ask("POST", `${APPLE_KEY_PATH}/test`)),
    ({ state }) => state,
  )
}

const pairingPath = (id: string) => `/v1/pairings/${encodeURIComponent(id)}`

/** The pairings of the runner, for the pairing sheet. */
export const phonePairing: PairingSource = {
  id: "phone",
  title: "Pair a phone",
  line: "Scan the code with the camera of your phone. Then add the page to its Home Screen.",
  description: "A code that works one time.",
  pairedLine:
    "The code no longer works. You can remove the device in the list.",
  failedTitle: "The runner made no code",
  create: async () => {
    const { id, code, link, expiresAt } = runnerPairingSchema.parse(
      await ask("POST", "/v1/pairings", { body: {} }),
    )
    if (link === null || !isPairingLink(link, code)) {
      throw new Error("The runner gave no link for the pairing.")
    }
    return { id, code, link, expiresAt }
  },
  read: async (id, signal) =>
    pairingStatusSchema.parse(await ask("GET", pairingPath(id), { signal })),
  end: (id) => ask("DELETE", pairingPath(id)),
  // A page that goes away can lose this one. The code then ends at its time.
  endOnPageHide: (id) => {
    ask("DELETE", pairingPath(id)).catch(() => undefined)
  },
  onUsed: (client) => {
    void client.invalidateQueries({ queryKey: phonesKey })
  },
}

/** "Safari on iPhone", or the client for a name that draws blank. */
export function phoneClient(row: Pick<RunnerDeviceRow, "client">): string {
  return CLIENT_LABEL[deviceClientOf(row.client)]
}

/**
 * Gives the devices when the stream of the runner opens and after each new
 * device, until the returned function runs.
 */
export function followPhones(
  onPhones: (rows: RunnerDeviceRow[]) => void,
): () => void {
  return followLive({
    fetch: (input, init) =>
      send(input.slice(FAKE_BASE.length), init as RequestInit),
    url: `${FAKE_BASE}/v1/devices/events`,
    onFrame: (name) => {
      if (name !== DEVICES_EVENT) return
      readPhones().then(onPhones, (error: unknown) => {
        console.warn(`[phone] the devices did not load: ${String(error)}`)
      })
    },
  })
}
