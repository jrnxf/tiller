// Web Push: the payload that a phone shows, and one send to one device. The
// sender signs each push with its VAPID key pair, web-push encrypts the
// payload (aes128gcm), and the push service of the browser vendor hands it to
// the phone.

// web-push ships no types, so this file brings them to each project.
// oxlint-disable-next-line typescript/triple-slash-reference -- An import cannot reach a file that only declares a module.
/// <reference path="./web-push-module.d.ts" />

import { request, type Agent } from "node:https"
import * as webpush from "web-push"

/** What an alert says, and the page that a tap opens. */
export type PushNotice = {
  title: string
  body: string
  /** A path of the app, or an absolute URL. */
  url: string
}

/** The push address of one device, as its browser gives it. */
export type PushTarget = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export type VapidDetails = {
  publicKey: string
  privateKey: string
  /** A mailto: or https: URL. */
  subject: string
}

/**
 * The plaintext limit. The encrypted body adds 103 bytes (the 86 byte
 * header of aes128gcm, one padding byte, and the 16 byte tag), and the push
 * services take a body of 4096 bytes. So the encrypted payload is 4096 bytes
 * or less.
 */
export const maxPayloadBytes = 4096 - 103

// A push that the phone cannot take now waits at the push service for this
// long, then goes. An approval older than a day is not news.
const timeToLiveSeconds = 24 * 60 * 60

/** The most time that one send takes, from the name lookup to the answer. */
const SEND_LIMIT_MS = 15_000

const encoder = new TextEncoder()
const size = (text: string) => encoder.encode(text).length

// The bytes that one code point takes inside a JSON string, as UTF-8.
function jsonBytes(point: number): number {
  if (point === 0x22 || point === 0x5c) return 2 // \" and \\
  if (point < 0x20) {
    // \b \t \n \f \r have a short escape. The rest are \u00XX.
    return point >= 0x08 && point <= 0x0d && point !== 0x0b ? 2 : 6
  }
  if (point < 0x80) return 1
  if (point < 0x800) return 2
  // A lone surrogate is written as \uXXXX.
  if (point >= 0xd800 && point <= 0xdfff) return 6
  return point < 0x10000 ? 3 : 4
}

const ellipsisBytes = 3

// Cuts the text so that its JSON string takes `limit` bytes or less (the
// quotes not counted). It cuts at a code point and marks the cut. One pass.
function cut(text: string, limit: number): string {
  let total = 0
  for (const char of text) total += jsonBytes(char.codePointAt(0) ?? 0)
  if (total <= limit) return text
  if (limit < ellipsisBytes) return ""
  let used = 0
  let end = 0
  for (const char of text) {
    used += jsonBytes(char.codePointAt(0) ?? 0)
    if (used > limit - ellipsisBytes) break
    end += char.length
  }
  return `${text.slice(0, end)}…`
}

/** The value of `web_push` that marks a declarative push message. */
const declarativeWebPush = 8030

/**
 * The JSON payload of a notification, at most `maxPayloadBytes` bytes. It is
 * a declarative push message (Push API). Safari 18.4 and later shows it, and
 * opens `navigate` on a tap with no service worker. A tap on a Home Screen
 * app that waits in the background runs no notificationclick (WebKit bug
 * 282935), so the app came back on the page that it showed before. Another
 * browser hands the JSON to the push event of the service worker. WebKit
 * parses `navigate` with no base URL, so it must be absolute. `origin` is
 * the public origin of the app.
 *
 * `send` names one send of one runner, so the device can report that the push
 * came. The message is then `mutable` too: with that field Safari also starts
 * the service worker, which reports. Safari still shows the declared alert when
 * the worker shows none. It gives the worker the notification and not the
 * message, so `send` is the `data` of the notification.
 */
export function buildPayload(
  notification: PushNotice,
  origin: string,
  send?: { id: string; runner: string },
): string {
  const navigate = new URL(notification.url, origin).href
  let { title, body } = notification
  const encode = () =>
    JSON.stringify({
      web_push: declarativeWebPush,
      notification: {
        title,
        body,
        navigate,
        ...(send === undefined ? {} : { data: send }),
      },
      ...(send === undefined ? {} : { mutable: true }),
    })
  // The body gives way first, then the title. The URL stays whole, as a cut
  // URL opens the wrong page. The room is what the JSON of the other fields
  // leaves, so the escapes of the cut text are counted.
  if (size(encode()) > maxPayloadBytes) {
    const full = body
    body = ""
    body = cut(full, Math.max(0, maxPayloadBytes - size(encode())))
  }
  if (size(encode()) > maxPayloadBytes) {
    const full = title
    title = ""
    title = cut(full, Math.max(0, maxPayloadBytes - size(encode())))
  }
  const payload = encode()
  if (size(payload) > maxPayloadBytes) {
    throw new Error("The notification URL is too long for a push payload.")
  }
  return payload
}

/**
 * The host of a push service, for a log. The path of the endpoint is the
 * address of the device, so it stays out.
 */
export function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return "unknown host"
  }
}

/**
 * How a send ended. `gone`: the push service says that the subscription is
 * over, because the owner removed the app or the permission. `again`: a later
 * try can work.
 */
export type PushOutcome =
  | { state: "sent" }
  | { state: "gone"; status: number }
  | { state: "failed"; message: string; again: boolean }

function outcomeOf(status: number): PushOutcome {
  if (status >= 200 && status < 300) return { state: "sent" }
  if (status === 404 || status === 410) return { state: "gone", status }
  return {
    state: "failed",
    message: `status ${status}`,
    again: status === 408 || status === 429 || status >= 500,
  }
}

/**
 * Sends one payload to one device. It never rejects. A message of a failure
 * holds no endpoint and no key. It follows no redirect: a 3xx is a failure.
 *
 * The send of web-push itself has no limit on the whole time, only on a
 * silent socket, and reads the whole answer. A push service is a host that
 * the client named, so this one ends at the status and at `SEND_LIMIT_MS`.
 */
export function sendPush(
  target: PushTarget,
  payload: string,
  options: { vapid: VapidDetails; agent?: Agent; limitMs?: number },
): Promise<PushOutcome> {
  return new Promise((resolve) => {
    let details: ReturnType<typeof webpush.generateRequestDetails>
    try {
      details = webpush.generateRequestDetails(target, payload, {
        vapidDetails: options.vapid,
        TTL: timeToLiveSeconds,
        // Each push is an alert for a person. With less, Android holds it
        // back while the phone sleeps.
        urgency: "high",
      })
    } catch {
      resolve({
        state: "failed",
        message: "the subscription or the key pair is not valid",
        again: false,
      })
      return
    }
    const call = request(details.endpoint, {
      method: details.method,
      headers: details.headers,
      agent: options.agent,
    })
    const end = (outcome: PushOutcome) => {
      clearTimeout(limit)
      resolve(outcome)
      call.destroy()
    }
    const limit = setTimeout(() => {
      end({ state: "failed", message: "no answer in time", again: true })
    }, options.limitMs ?? SEND_LIMIT_MS)
    call.on("response", (answer) => end(outcomeOf(answer.statusCode ?? 0)))
    // It stays for the whole life of the call: a destroyed call can fail
    // once more, and an error with no listener ends the process.
    call.on("error", (error: NodeJS.ErrnoException) => {
      end({
        state: "failed",
        message: error.code ?? "the request failed",
        // The agent of the runner refused the address of the host.
        again: error.code !== "PRIVATE_ADDRESS",
      })
    })
    call.end(details.body)
  })
}
