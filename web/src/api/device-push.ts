// The push of this device, from the runner whose door serves the page (no
// server spec 5.6). `/v1/push` is about the device that asks, so no call
// names one.
import {
  pushStateSchema,
  type PushPatch,
  type PushState,
} from "@jrnxf/tiller/chat/protocol"
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { api, ApiRequestError } from "@/api/client"
import {
  activeRegistration,
  pushSupported,
  sameKey,
  subscribeWith,
} from "@/lib/browser-push"
import { atDoor } from "@/lib/shell"

const PATH = "/v1/push"

export type DevicePush = PushState & {
  /**
   * What this browser can do: `unsupported` takes no push, and in
   * `unavailable` its service worker did not start.
   */
  browser: "ready" | "unsupported" | "unavailable"
}

/**
 * A new subscription, in the browser and at the runner. The runner can take
 * the key of another machine between the read of its key and the write here.
 * It then refuses the subscription, and one with its new key works.
 */
async function subscribe(
  registration: ServiceWorkerRegistration,
  publicKey: string,
  again = true,
): Promise<PushState> {
  const made = await subscribeWith(registration, publicKey)
  try {
    // toJSON() has the endpoint and the two keys that the path reads.
    const body = { ...made.toJSON(), publicKey }
    return pushStateSchema.parse(await api.put(PATH, body))
  } catch (error) {
    // 409: `key_changed`.
    const changed = error instanceof ApiRequestError && error.status === 409
    if (!again || !changed) throw error
    await made.unsubscribe()
    const state = pushStateSchema.parse(await api.get(PATH))
    return await subscribe(registration, state.publicKey, false)
  }
}

const drop = async () => pushStateSchema.parse(await api.delete(PATH))

/**
 * Runs one read or write of the subscription at a time, in all the tabs. A
 * read in the middle of "off" would find the browser subscribed and the runner
 * not, and turn it on again.
 */
const inTurn = <T>(work: () => Promise<T>): Promise<T> =>
  navigator.locks.request("device-push", work)

/**
 * The state of the push, with the runner and the browser made to match. The
 * runner holds no subscription of a browser that paired again, or whose push
 * service said that it is gone. A new one works in both cases. It asks the
 * owner nothing, as they allowed it before.
 */
async function readPush(): Promise<DevicePush> {
  if (!pushSupported()) {
    return {
      ...pushStateSchema.parse(await api.get(PATH)),
      browser: "unsupported",
    }
  }
  const registration = await activeRegistration()
  return await inTurn(async () => {
    const state = pushStateSchema.parse(await api.get(PATH))
    if (registration === null) return { ...state, browser: "unavailable" }
    const held = await registration.pushManager.getSubscription()
    if (held === null) {
      return {
        ...(state.subscription === null ? state : await drop()),
        browser: "ready",
      }
    }
    if (
      sameKey(held, state.publicKey) &&
      state.subscription?.endpoint === held.endpoint
    ) {
      return { ...state, browser: "ready" }
    }
    await held.unsubscribe()
    return {
      ...(await subscribe(registration, state.publicKey)),
      browser: "ready",
    }
  })
}

export const devicePushQuery = queryOptions({
  queryKey: ["push", "device"],
  queryFn: readPush,
  staleTime: 60_000,
})

/**
 * The push of this device, or a query that never runs on a page of another
 * source. The shell calls it too, so the browser and the runner match after
 * each load.
 */
export function useDevicePush(options: { refetchInterval?: number } = {}) {
  return useQuery({ ...devicePushQuery, ...options, enabled: atDoor })
}

/** Null: the owner did not allow it. */
async function turnOn(publicKey: string): Promise<PushState | null> {
  if ((await Notification.requestPermission()) !== "granted") return null
  const registration = await activeRegistration()
  if (registration === null) {
    throw new Error("The service worker did not start.")
  }
  return await inTurn(async () => {
    const held = await registration.pushManager.getSubscription()
    await held?.unsubscribe()
    return await subscribe(registration, publicKey)
  })
}

async function turnOff(): Promise<PushState> {
  const registration = await activeRegistration()
  return await inTurn(async () => {
    // The runner first: it then sends nothing, also when the browser fails.
    const state = await drop()
    const held = await registration?.pushManager.getSubscription()
    await held?.unsubscribe()
    return state
  })
}

/** Changes the push of this device. The screen shows what the runner answers. */
function useWrite<T>(write: (value: T) => Promise<PushState | null>) {
  const client = useQueryClient()
  const { queryKey } = devicePushQuery
  return useMutation({
    // One after the other, so the last pick of the owner is the last write.
    scope: { id: queryKey.join("/") },
    mutationFn: async (value: T) => {
      // A read that runs now could land after the write, with the old state.
      await client.cancelQueries({ queryKey })
      return await write(value)
    },
    onSuccess: (state) => {
      if (state === null) return
      client.setQueryData(queryKey, { ...state, browser: "ready" as const })
    },
    // The runner can hold the change when only its answer was lost.
    onError: () => void client.invalidateQueries({ queryKey }),
  })
}

/** Turns the push of this device on with the key of the runner, or off. */
export const useSwitchPush = () =>
  useWrite((publicKey: string | null) =>
    publicKey === null ? turnOff() : turnOn(publicKey),
  )

export const usePatchPush = () =>
  useWrite(async (patch: PushPatch) =>
    pushStateSchema.parse(await api.patch(PATH, patch)),
  )
