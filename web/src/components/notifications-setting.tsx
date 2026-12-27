import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import { api } from "@/api/client"
import { refresh } from "@/api/refresh"
import { SettingRow, SwitchSkeleton } from "@/components/settings-row"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { recall, remember } from "@/lib/remember"
import { readsHost } from "@/lib/shell"

import type {
  PushDevicesResponse,
  PushKeyResponse,
  PushSettingsRequest,
  PushSettingsResponse,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
} from "@platform/http/api-types"

/** The VAPID key is base64url text. `subscribe` wants its bytes. */
export function keyBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** True when this browser can take a push. An iPhone tab cannot: the app must be on the Home Screen. */
function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  )
}

export const pushKeyQuery = {
  queryKey: ["push", "key"] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api.get<PushKeyResponse>("/api/push/key", signal),
  staleTime: Infinity,
}

const devicesKey = ["push", "devices"] as const

// How long the page waits for the service worker. `ready` never settles when
// the registration failed, so the wait has a bound.
const registrationWaitMs = 5000

/** The active registration, or null when the worker did not start in time. */
async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const none = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), registrationWaitMs)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, none])
  } finally {
    clearTimeout(timer)
  }
}

/** False when the subscription was made with another VAPID key. */
function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const held = subscription.options.applicationServerKey
  // A browser that does not tell the key gets the benefit of the doubt.
  if (held == null) return true
  const want = keyBytes(publicKey)
  const have = new Uint8Array(held)
  return have.length === want.length && have.every((v, i) => v === want[i])
}

/** Tells the service about a subscription. The route is an upsert by endpoint. */
async function postSubscription(subscription: PushSubscription) {
  // toJSON() has the endpoint and the two keys that the route reads.
  await api.post<PushSubscribeResponse>(
    "/api/push/subscriptions",
    subscription.toJSON(),
  )
}

/** Ends a subscription of the browser, and the row of the service for it. */
async function dropSubscription(subscription: PushSubscription) {
  await api
    .delete<PushUnsubscribeResponse>("/api/push/subscriptions", {
      endpoint: subscription.endpoint,
    })
    .catch(() => undefined)
  await subscription.unsubscribe()
}

type SubscriptionState =
  | { kind: "unavailable" }
  | { kind: "ready"; on: boolean }

/**
 * The state of this browser, made to match the service. A subscription with
 * an old key goes. One that stays is posted again, so the row of the service
 * is the one of this browser. When the post fails the query fails, and the
 * row does not say "on".
 */
async function readState(publicKey: string): Promise<SubscriptionState> {
  const registration = await activeRegistration()
  if (registration === null) return { kind: "unavailable" }
  const held = await registration.pushManager.getSubscription()
  if (held === null) return { kind: "ready", on: false }
  if (!sameKey(held, publicKey)) {
    await dropSubscription(held)
    return { kind: "ready", on: false }
  }
  await postSubscription(held)
  return { kind: "ready", on: true }
}

/**
 * The push key and the state of this browser. The shell calls it too, so the
 * subscription is posted again on each page load, and not only when the
 * settings page opens.
 */
export function usePushState() {
  // Web Push is of the host. The shell reads no host (desktop shell spec
  // 5.4) and shows its own alerts.
  const key = useQuery({ ...pushKeyQuery, enabled: readsHost })
  const supported = pushSupported()
  const subscription = useQuery({
    queryKey: ["push", "subscription", key.data?.publicKey ?? null],
    queryFn: () => readState(key.data?.publicKey ?? ""),
    enabled: supported && key.data?.publicKey != null,
    staleTime: Infinity,
    retry: false,
  })
  return { key, supported, subscription }
}

function failed(title: string) {
  toast.add({ title, description: "Try again.", timeout: 8_000 })
}

/** The line of the row on the last visit, kept for the next page load. */
const NOTIFICATIONS_LINE = "settings-notifications-line"
type Line = { blocked: string | null; warning: boolean; error: boolean }

const PUSH_OFF = "Push is off on this service."

const title = "Push notifications"
const what = "An alert on this device when a run waits for you."
const noDeviceText =
  "No device gets alerts. Turn them on here or on your phone."

function NoDevice(props: { role?: "status" | undefined }) {
  return (
    <span
      data-slot="notifications-no-device"
      className="flex items-start gap-1.5 text-attn"
      {...props}
    >
      <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
      {noDeviceText}
    </span>
  )
}

const settingsKey = ["push", "settings"] as const
const threadEndTitle = "Push when a thread ends"

/**
 * "Push when a thread ends" (hub copy spec 5.11): one switch for each device
 * that takes a push, kept on the hub. `off`: the service sends no push.
 * `noDevice`: no device takes one now.
 */
function ThreadEndSetting({
  off,
  noDevice,
}: {
  off: boolean
  noDevice: boolean
}) {
  const client = useQueryClient()
  const { data, isError } = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) =>
      api.get<PushSettingsResponse>("/api/push/settings", signal),
  })
  const save = useMutation({
    // One after the other, so the last pick of the owner is the last write.
    scope: { id: settingsKey.join("/") },
    mutationFn: (body: PushSettingsRequest) =>
      api.put<PushSettingsResponse>("/api/push/settings", body),
    onSuccess: async (settings) => {
      // A read that left before the write must not land after it.
      await client.cancelQueries({ queryKey: settingsKey })
      client.setQueryData(settingsKey, settings)
    },
    onError: () => {
      failed("The setting did not change")
      // The hub can hold the change when only its answer was lost.
      void refresh(client, settingsKey)
    },
  })
  const lost = isError && data === undefined
  const on = save.isPending ? save.variables.threadEnd : data?.threadEnd
  return (
    <SettingRow
      data-setting="push-thread-end"
      title={threadEndTitle}
      description={
        off ? (
          PUSH_OFF
        ) : lost ? (
          <span role="alert" className="text-destructive">
            The setting did not load. Reload the page to try again.
          </span>
        ) : (
          <>
            Says “Done” when an agent finishes. Not for child threads, quiet
            runs or a thread that you have open.
            {noDevice && <NoDevice />}
          </>
        )
      }
    >
      {!off && !lost && on === undefined ? (
        <SwitchSkeleton />
      ) : (
        <Switch
          aria-label={threadEndTitle}
          checked={!off && on === true}
          disabled={off || lost}
          onCheckedChange={(threadEnd) => save.mutate({ threadEnd })}
        />
      )}
    </SettingRow>
  )
}

/**
 * The switch for the notifications of spec 5.12, a row of the settings page.
 * It asks for the permission, subscribes with the public key of the service,
 * and posts the subscription. When the switch cannot act, the row says why.
 */
export function NotificationsSetting() {
  const client = useQueryClient()
  const { key, supported, subscription } = usePushState()
  // How many devices take a push. At 0 every alert is lost, and nothing
  // else shows it (host test, 2026-12-04).
  const devices = useQuery({
    queryKey: devicesKey,
    queryFn: ({ signal }) =>
      api.get<PushDevicesResponse>("/api/push/devices", signal),
    // readState posts the subscription that this browser holds again, so
    // the count waits for it. Else a first count of 0 shows the warning for
    // a device that the post adds a moment later.
    enabled:
      key.data?.publicKey != null && (!supported || !subscription.isPending),
    // A push service can drop a device at any send.
    refetchInterval: 60_000,
    retry: false,
  })
  const [denied, setDenied] = React.useState(
    () => supported && Notification.permission === "denied",
  )

  const turnOn = useMutation({
    mutationFn: async (publicKey: string) => {
      const permission = await Notification.requestPermission()
      if (permission !== "granted") {
        setDenied(permission === "denied")
        return
      }
      const registration = await activeRegistration()
      if (registration === null) {
        throw new Error("The service worker did not start.")
      }
      let made = await registration.pushManager.getSubscription()
      // A subscription of another key cannot get a push from this service.
      if (made !== null && !sameKey(made, publicKey)) {
        await dropSubscription(made)
        made = null
      }
      made ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      })
      await postSubscription(made)
    },
    onError: () => failed("Notifications did not turn on"),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ["push", "subscription"] })
      await refresh(client, devicesKey)
    },
  })

  const turnOff = useMutation({
    mutationFn: async () => {
      const registration = await activeRegistration()
      const current = await registration?.pushManager.getSubscription()
      if (current == null) return
      await api.delete<PushUnsubscribeResponse>("/api/push/subscriptions", {
        endpoint: current.endpoint,
      })
      await current.unsubscribe()
    },
    onError: () => failed("Notifications did not turn off"),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ["push", "subscription"] })
      await refresh(client, devicesKey)
    },
  })

  const publicKey = key.data?.publicKey
  // The key read failed. The state of this browser waits for the key, so
  // without a reason the switch stays off and disabled.
  const keyFailed = key.isError && publicKey === undefined
  // Why the switch cannot act, if it cannot.
  const blocked =
    publicKey === null
      ? PUSH_OFF
      : !supported
        ? "This browser cannot take them. On an iPhone, add the app to the Home Screen first."
        : denied
          ? "Blocked. Allow them in the settings of the browser."
          : keyFailed
            ? "The push key did not load. Reload the page to try again."
            : subscription.data?.kind === "unavailable"
              ? "They could not start. Reload the page to try again."
              : null

  // A failed count, or a failed refetch that keeps the old data, shows no
  // warning: the warning must not be a guess.
  const noDeviceNow =
    publicKey != null && !devices.isError && devices.data?.count === 0
  const error = subscription.isError
  // While the key or the state loads, the row keeps its shape with a
  // disabled switch, so nothing shifts when the answer comes.
  const loading = key.isPending || (blocked === null && subscription.isPending)
  const settled =
    key.isError || (!loading && (publicKey == null || !devices.isPending))
  // Until every read answers, the row shows the saved line, when its shape
  // is right. The line then wraps to the same height, so nothing shifts.
  const line: Line = { blocked, warning: noDeviceNow, error }
  const saved = recall<Line>(NOTIFICATIONS_LINE)
  const fits =
    typeof saved?.warning === "boolean" &&
    typeof saved.error === "boolean" &&
    (saved.blocked === null || typeof saved.blocked === "string")
  const shown = settled || !fits ? line : saved
  React.useEffect(() => {
    if (!settled || key.isError || devices.isError) return
    remember(NOTIFICATIONS_LINE, {
      blocked,
      warning: noDeviceNow,
      error,
    } satisfies Line)
  }, [settled, blocked, noDeviceNow, error, key.isError, devices.isError])
  const warning = shown.warning ? (
    <NoDevice role={settled ? "status" : undefined} />
  ) : null

  // A failed read is "off": the owner can turn it on, which tries again.
  const on = subscription.data?.kind === "ready" && subscription.data.on
  return (
    <>
      <SettingRow
        data-slot="notifications-setting"
        title={title}
        description={
          shown.blocked !== null ? (
            // Why this browser cannot act, and the warning under it: the
            // phone may still be the device that should take the alerts.
            <>
              {shown.blocked}
              {warning}
            </>
          ) : shown.error ? (
            <span
              role={settled ? "alert" : undefined}
              className="text-destructive"
            >
              The service did not take the subscription. Turn them on to try
              again.
            </span>
          ) : (
            // The warning takes the place of the line of what the switch
            // does, so the row keeps its height when the count comes.
            (warning ?? what)
          )
        }
      >
        <Switch
          aria-label={title}
          checked={blocked === null && on}
          disabled={
            loading || blocked !== null || turnOn.isPending || turnOff.isPending
          }
          onCheckedChange={(next) => {
            if (publicKey == null) return
            if (next) turnOn.mutate(publicKey)
            else turnOff.mutate()
          }}
        />
      </SettingRow>
      <ThreadEndSetting
        // A reason of this browser alone does not stop the other devices.
        off={shown.blocked === PUSH_OFF}
        noDevice={shown.warning}
      />
    </>
  )
}
