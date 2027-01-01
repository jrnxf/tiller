// What iOS and Apple say about the alerts of this phone.
import {
  applicationId,
  ApplicationReleaseType,
  getIosApplicationReleaseTypeAsync,
  getIosPushNotificationServiceEnvironmentAsync,
} from "expo-application"
import {
  addPushTokenListener,
  getDevicePushTokenAsync,
  getPermissionsAsync,
  IosAuthorizationStatus,
  requestPermissionsAsync,
  type NotificationPermissionsStatus,
} from "expo-notifications"

import type { Permission, PhoneAlerts } from "./alerts"

function permissionOf({ ios }: NotificationPermissionsStatus): Permission {
  switch (ios?.status) {
    case undefined:
    case IosAuthorizationStatus.NOT_DETERMINED:
      return "ask"
    case IosAuthorizationStatus.DENIED:
      return "off"
    default:
      return "on"
  }
}

/**
 * The server of Apple that knows the token. The signature of the app says it.
 * A build of the App Store has no profile to read, and it is always production.
 */
async function environment(): Promise<"sandbox" | "production"> {
  switch (await getIosApplicationReleaseTypeAsync()) {
    case ApplicationReleaseType.SIMULATOR:
      return "sandbox"
    case ApplicationReleaseType.APP_STORE:
      return "production"
  }
  switch (await getIosPushNotificationServiceEnvironmentAsync()) {
    case "development":
      return "sandbox"
    case "production":
      return "production"
    default:
      // A guess would send each alert to a server that does not know the token.
      throw new Error("The app has no push entitlement.")
  }
}

// Each call of `getDevicePushTokenAsync` asks Apple again and ends the call
// before it, so all callers share one.
let token: Promise<string> | null = null
let known: string | null = null

function readToken(): Promise<string> {
  token ??= getDevicePushTokenAsync().then(
    ({ data }) => String(data),
    (error: unknown) => {
      token = null
      throw error
    },
  )
  return token
}

/** Calls `changed` when Apple gives this phone another token. */
export function onToken(changed: () => void) {
  addPushTokenListener(({ data }) => {
    const next = String(data)
    if (next === known) return
    known = next
    token = Promise.resolve(next)
    changed()
  })
}

export const phoneAlerts: PhoneAlerts = {
  permission: async () => permissionOf(await getPermissionsAsync()),
  request: async () =>
    permissionOf(
      await requestPermissionsAsync({
        ios: { allowAlert: true, allowSound: true, allowBadge: false },
      }),
    ),
  async address() {
    if (applicationId === null) throw new Error("The app has no id.")
    return {
      token: await readToken(),
      environment: await environment(),
      topic: applicationId,
    }
  },
}
