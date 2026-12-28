// The push subscription of this browser: what the Push API gives, with no
// word on who sends. The runner (api/device-push.ts) and the hub
// (components/notifications-setting.tsx) both read it.

/** The VAPID key is base64url text. `subscribe` wants its bytes. */
function keyBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** True when this browser can take a push. An iPhone tab cannot: the app must be on the Home Screen. */
export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  )
}

// How long the page waits for the service worker. `ready` never settles when
// the registration failed, so the wait has a bound.
const registrationWaitMs = 5000

/** The active registration, or null when the worker did not start in time. */
export async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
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
export function sameKey(
  subscription: PushSubscription,
  publicKey: string,
): boolean {
  const held = subscription.options.applicationServerKey
  // A browser that does not tell the key gets the benefit of the doubt.
  if (held == null) return true
  const want = keyBytes(publicKey)
  const have = new Uint8Array(held)
  return have.length === want.length && have.every((v, i) => v === want[i])
}

/** A new subscription for the pushes that `publicKey` signs. */
export function subscribeWith(
  registration: ServiceWorkerRegistration,
  publicKey: string,
): Promise<PushSubscription> {
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  })
}
