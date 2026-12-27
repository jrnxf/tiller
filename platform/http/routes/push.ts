import { z } from "zod"

import {
  addPushSubscription,
  countPushSubscriptions,
  readThreadEndSince,
  removePushSubscription,
  setThreadEndPush,
} from "../../db/push"
import { parseBody, readBody } from "../request"
import { HttpError, json, type Route } from "../router"

import type { Db } from "../../db/pool"
import type { RunWatchers } from "../../notify/channel"
import type {
  PushDevicesResponse,
  PushKeyResponse,
  PushSettingsResponse,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
  PushWatchingResponse,
} from "../api-types"

// The JSON of `PushSubscription.toJSON()`: an https endpoint and two keys.
// It has `expirationTime` too, which the service ignores.
const subscribeBody = z.object({
  endpoint: z
    .url()
    .max(2048)
    .refine((value) => value.startsWith("https://"), "must be an https URL"),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(256),
  }),
})
const unsubscribeBody = z.object({ endpoint: z.string().min(1).max(2048) })
const settingsBody = z.object({ threadEnd: z.boolean() })
const watchingBody = z.object({
  endpoint: z.string().min(1).max(2048),
  runId: z.string().min(1).max(64).nullable(),
  seq: z.number().int().nonnegative(),
  page: z.string().min(1).max(64),
})

// The Web Push routes (spec 5.12, 5.14). Without VAPID keys push is off: the
// key route gives null so the UI hides its button, and the subscribe route
// answers 503 with the reason. The Origin and Content-Type checks of every
// POST and DELETE are in guards.ts.
export function pushRoutes(deps: {
  db: Db
  push: { publicKey: string } | undefined
  /** With none, the report of a page in view keeps nothing. */
  watchers?: Pick<RunWatchers, "report">
}): Route[] {
  return [
    {
      method: "GET",
      path: "/api/push/key",
      handler: () => {
        const body: PushKeyResponse = {
          publicKey: deps.push?.publicKey ?? null,
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/push/devices",
      // A tool of an agent warns when no device gets a push (guards.ts). The
      // answer is a count, with no endpoint and no key.
      acceptsRunsToken: true,
      handler: async () => {
        const body: PushDevicesResponse = {
          count: await countPushSubscriptions(deps.db),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/push/settings",
      handler: async () => {
        const body: PushSettingsResponse = {
          threadEnd: (await readThreadEndSince(deps.db)) !== null,
        }
        return json(body)
      },
    },
    {
      method: "PUT",
      path: "/api/push/settings",
      handler: async ({ request }) => {
        const { threadEnd } = parseBody(settingsBody, await readBody(request))
        await setThreadEndPush(deps.db, threadEnd, new Date())
        const body: PushSettingsResponse = { threadEnd }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/push/subscriptions",
      handler: async ({ request, credentialId }) => {
        if (deps.push === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "Push is off. Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT.",
          )
        }
        const { endpoint, keys } = parseBody(
          subscribeBody,
          await readBody(request),
        )
        // The row names the device that sent it, so the removal of that
        // device ends its push (sign-in spec 5.10).
        await addPushSubscription(deps.db, { endpoint, keys }, credentialId)
        const body: PushSubscribeResponse = { subscribed: true }
        return json(body, { status: 201 })
      },
    },
    {
      // It works with push off too, so a row from an earlier setup can go.
      method: "DELETE",
      path: "/api/push/subscriptions",
      handler: async ({ request }) => {
        const { endpoint } = parseBody(unsubscribeBody, await readBody(request))
        const body: PushUnsubscribeResponse = {
          removed: await removePushSubscription(deps.db, endpoint),
        }
        return json(body)
      },
    },
    {
      // The run that a page has in view, with the push endpoint of its
      // device, so no push covers the page there. It works with push off
      // too: then nothing reads the report.
      method: "POST",
      path: "/api/push/watching",
      handler: async ({ request }) => {
        deps.watchers?.report(parseBody(watchingBody, await readBody(request)))
        const body: PushWatchingResponse = { ok: true }
        return json(body)
      },
    },
  ]
}
