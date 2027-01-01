// A request to the push server of Apple, and its answer (phone app spec 5.5).
// The runner sends with the key of the owner, and the relay with the key of
// the app from the App Store.

export type AppleEnvironment = "sandbox" | "production"
export type AppleHosts = Record<AppleEnvironment, string>

export const APPLE_HOSTS: AppleHosts = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
}

/** Apple wants this after the bundle id in the topic of a Live Activity. */
export const LIVE_TOPIC_SUFFIX = ".push-type.liveactivity"

/** An error answer of Apple is a short JSON. */
export const APPLE_ANSWER_CHARS = 4096

export type AppleRequest = {
  environment: AppleEnvironment
  /** The device token, in hex. */
  token: string
  topic: string
  type: "alert" | "liveactivity"
  priority: 5 | 10
  /** When Apple stops to try, in ms. */
  expiresAt: number
  /** The id of the send, a UUID. */
  id: string
  payload: string
}

/**
 * How a send ended. `gone`: the token works no more. `since` is the time when
 * Apple says that it ended, in ms, or null when the token never was good.
 * `again`: a later try can work.
 */
export type AppleOutcome =
  | { state: "sent" }
  | { state: "gone"; reason: string; since: number | null }
  | { state: "failed"; message: string; again: boolean }

export const applePath = ({ token }: Pick<AppleRequest, "token">) =>
  `/3/device/${token}`

export function appleHeaders(
  request: Omit<AppleRequest, "environment" | "payload" | "token">,
  provider: string,
): Record<string, string> {
  return {
    authorization: `bearer ${provider}`,
    "apns-id": request.id,
    "apns-topic": request.topic,
    "apns-push-type": request.type,
    "apns-priority": String(request.priority),
    "apns-expiration": String(Math.floor(request.expiresAt / 1000)),
    "content-type": "application/json",
  }
}

export function outcomeOf({
  body,
  status,
}: {
  body: string
  status: number
}): AppleOutcome {
  if (status === 200) return { state: "sent" }
  let reason = ""
  let since: number | null = null
  try {
    const answer = JSON.parse(body) as { reason?: unknown; timestamp?: unknown }
    // It goes to the log and to Settings, so it must be a word.
    if (/^\w{1,64}$/.test(String(answer.reason))) reason = String(answer.reason)
    if (typeof answer.timestamp === "number") since = answer.timestamp
  } catch {
    // An answer with no JSON: the status says enough.
  }
  if (status === 410 && since !== null) return { state: "gone", reason, since }
  if (reason === "BadDeviceToken") return { state: "gone", reason, since: null }
  return {
    state: "failed",
    message: `status ${status}${reason === "" ? "" : ` ${reason}`}`,
    again: status === 429 || status >= 500,
  }
}
