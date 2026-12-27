// The Web Push channel (spec 5.12). The service signs each push with its
// VAPID key pair, web-push encrypts the payload (aes128gcm), and the push
// service of the browser vendor hands it to the phone.

import * as webpush from "web-push"

import { listPushSubscriptions, removePushSubscription } from "../db/push"

import type { Agent } from "node:https"

import type { Db } from "../db/pool"
import type { Notification, NotificationChannel, RunWatchers } from "./channel"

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
const timeoutMs = 15_000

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
 */
export function buildPayload(
  notification: Notification,
  origin: string,
): string {
  const navigate = new URL(notification.url, origin).href
  let { title, body } = notification
  const encode = () =>
    JSON.stringify({
      web_push: declarativeWebPush,
      notification: { title, body, navigate },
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

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return "unknown host"
  }
}

export function createWebPushChannel(options: {
  db: Db
  vapid: VapidDetails
  /** The public origin of the app. A tap opens a page on it. */
  origin: string
  /** A custom https agent. The tests trust a self-signed certificate. */
  agent?: Agent
  log?: (line: string) => void
  /** The devices that show a run now. A push about that run skips them. */
  watchers?: Pick<RunWatchers, "watched">
}): NotificationChannel {
  const { db, vapid } = options
  const log = options.log ?? ((line: string) => console.warn(line))
  return {
    name: "web-push",
    async send(notification) {
      const payload = buildPayload(notification, options.origin)
      const subscriptions = await listPushSubscriptions(db)
      // With no subscription the push reaches nobody. Without this line the
      // alert is gone with no trace (host test, 2026-12-04).
      if (subscriptions.length === 0) {
        log(
          `A Web Push send reached no device: no device has notifications on. Lost: ${notification.title}`,
        )
        return
      }
      const { runId } = notification
      const targets =
        runId === undefined || options.watchers === undefined
          ? subscriptions
          : subscriptions.filter(
              (subscription) =>
                !options.watchers?.watched(subscription.endpoint, runId),
            )
      if (targets.length < subscriptions.length) {
        log(
          `A Web Push send skipped ${subscriptions.length - targets.length} of ${subscriptions.length} devices: they show the run now. ${notification.title}`,
        )
      }
      await Promise.all(
        targets.map(async (subscription) => {
          try {
            await webpush.sendNotification(subscription, payload, {
              vapidDetails: vapid,
              TTL: timeToLiveSeconds,
              timeout: timeoutMs,
              agent: options.agent,
            })
          } catch (error) {
            // The push service says the subscription is over: the owner
            // removed the app or the permission.
            if (
              error instanceof webpush.WebPushError &&
              (error.statusCode === 404 || error.statusCode === 410)
            ) {
              // A failed delete must not fail the other sends of this push.
              try {
                await removePushSubscription(db, subscription.endpoint)
              } catch (removeError) {
                log(
                  `A Web Push subscription could not be removed after a ${error.statusCode} (${hostOf(subscription.endpoint)}): ${removeError instanceof Error ? removeError.message : "unknown error"}`,
                )
                return
              }
              // The host of the push service only: the path of the endpoint
              // is the address of the device.
              log(
                `A Web Push subscription was removed: the push service answered ${error.statusCode} (${hostOf(subscription.endpoint)}). That device gets no alert until notifications are turned on there again.`,
              )
              return
            }
            // The endpoint and the keys stay out of the log.
            log(
              `A Web Push send failed: ${
                error instanceof webpush.WebPushError
                  ? `status ${error.statusCode}`
                  : error instanceof Error
                    ? error.message
                    : "unknown error"
              }`,
            )
          }
        }),
      )
    },
  }
}
