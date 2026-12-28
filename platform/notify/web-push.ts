// The Web Push channel (spec 5.12): one notification to each device that the
// database holds.

import {
  buildPayload,
  hostOf,
  sendPush,
  type VapidDetails,
} from "../../shared/notify/web-push"
import { listPushSubscriptions, removePushSubscription } from "../db/push"

import type { Agent } from "node:https"

import type { Db } from "../db/pool"
import type { NotificationChannel } from "./channel"

export function createWebPushChannel(options: {
  db: Db
  vapid: VapidDetails
  /** The public origin of the app. A tap opens a page on it. */
  origin: string
  /** A custom https agent. The tests trust a self-signed certificate. */
  agent?: Agent
  log?: (line: string) => void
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
      await Promise.all(
        subscriptions.map(async (subscription) => {
          const outcome = await sendPush(subscription, payload, {
            vapid,
            agent: options.agent,
          })
          if (outcome.state === "sent") return
          if (outcome.state === "failed") {
            log(`A Web Push send failed: ${outcome.message}`)
            return
          }
          // A failed delete must not fail the other sends of this push.
          try {
            await removePushSubscription(db, subscription.endpoint)
          } catch (removeError) {
            log(
              `A Web Push subscription could not be removed after a ${outcome.status} (${hostOf(subscription.endpoint)}): ${removeError instanceof Error ? removeError.message : "unknown error"}`,
            )
            return
          }
          log(
            `A Web Push subscription was removed: the push service answered ${outcome.status} (${hostOf(subscription.endpoint)}). That device gets no alert until notifications are turned on there again.`,
          )
        }),
      )
    },
  }
}
