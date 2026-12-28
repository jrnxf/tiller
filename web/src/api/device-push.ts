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
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { api, ApiRequestError, createClient } from "@/api/client"
import { otherMachines, useOtherMachines } from "@/api/other-machines"
import { useThreadListValue } from "@/app/thread-list"
import {
  activeRegistration,
  pushSupported,
  sameKey,
  subscribeWith,
} from "@/lib/browser-push"
import { atDoor } from "@/lib/shell"

const PATH = "/v1/push"

/** A machine that is on answers in this time. */
const MACHINE_MS = 10_000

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

/**
 * Whether the pushes of another machine reach this device. `other_key`: that
 * machine signs with a key of its own, and the one subscription of this browser
 * takes only the key of the home. `off`: this device takes no push at all.
 */
export type MachinePush = "on" | "off" | "other_key"

/**
 * Gives another machine the subscription that this device has at the home, or
 * takes it back. It never makes a new one: that would end the pushes of each
 * other machine.
 */
async function matchMachine(
  key: string,
  home: PushState,
  again = true,
): Promise<MachinePush> {
  const machine = otherMachines.at(key)
  if (machine === null) return "off"
  const { origin, fetch } = machine
  const client = createClient(
    // The lock of `inTurn` holds the switch of the owner until this ends.
    (path, init) =>
      fetch(`${origin}${path}`, {
        ...init,
        signal: AbortSignal.timeout(MACHINE_MS),
      }),
    // The machine ends its own pairing. The home stays.
    () => undefined,
  )
  const there = pushStateSchema.parse(await client.get(PATH))
  const registration = await activeRegistration()
  const held = await registration?.pushManager.getSubscription()
  const wanted = home.subscription
  const shares = there.publicKey === home.publicKey
  if (wanted === null || !shares || held?.endpoint !== wanted.endpoint) {
    // A subscription that stays would also make the machine keep its own key.
    if (there.subscription !== null) await client.delete(PATH)
    return wanted !== null && !shares ? "other_key" : "off"
  }
  let taken = there.subscription
  if (taken?.endpoint !== held.endpoint) {
    try {
      const body = { ...held.toJSON(), publicKey: home.publicKey }
      taken = pushStateSchema.parse(await client.put(PATH, body)).subscription
    } catch (error) {
      const changed = error instanceof ApiRequestError && error.status === 409
      if (!again || !changed) throw error
      return await matchMachine(key, home, false)
    }
  }
  if (taken !== null && taken.threadEnds !== wanted.threadEnds) {
    await client.patch(PATH, { threadEnds: wanted.threadEnds })
  }
  return "on"
}

/**
 * The push of each other machine, by its key. The shell calls it too: it
 * follows each change at the home, and each machine that answers again.
 */
export function useMachinePushes(): ReadonlyMap<string, MachinePush> {
  const machines = useOtherMachines()
  const { data: home } = useDevicePush()
  const open = useThreadListValue(({ sources }) =>
    sources
      .flatMap(({ config, connection }) =>
        connection === "open" ? [config.key] : [],
      )
      .join(" "),
  ).split(" ")
  return useQueries({
    queries: machines.map(({ key }) => ({
      queryKey: [
        "push",
        key,
        home?.publicKey,
        home?.subscription?.endpoint,
        home?.subscription?.threadEnds,
      ],
      queryFn: async () => {
        if (home === undefined) throw new Error("The home did not answer.")
        return await inTurn(() => matchMachine(key, home))
      },
      enabled: home?.browser === "ready" && open.includes(key),
      staleTime: 60_000,
    })),
    combine: (results) =>
      new Map(
        results.flatMap(({ data }, index) => {
          const key = machines[index]?.key
          return key === undefined || data === undefined ? [] : [[key, data]]
        }),
      ),
  })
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
