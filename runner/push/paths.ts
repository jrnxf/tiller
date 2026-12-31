// The `/v1/push` paths of the door (no server spec 5.6). The door gives the
// device that its credential proved, so a device reaches only its own row.
import {
  applePushSubscribeSchema,
  pushPatchSchema,
  pushReportSchema,
  pushSubscribeSchema,
} from "@jrnxf/tiller/chat/protocol"

import { isPushEndpoint } from "./address"

import type { Push } from "./push"

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

const off = () =>
  problem(409, "push_off", "This device has no push subscription.")

const removed = () =>
  problem(401, "signin_required", "This device was removed.")

/** One request of a device that the door checked. */
export type PushRequest = {
  method: string
  pathname: string
  device: string
  /** The public origin where the page of the device lives: the door, or the home. */
  origin: string
  /** The JSON of the body, or null for none. */
  body: unknown
}

export function pushPath(push: Push, request: PushRequest): Response {
  const { body, device, method, origin, pathname } = request
  if (pathname === "/v1/push/report") {
    const report = pushReportSchema.safeParse(body)
    if (!report.success) {
      return problem(400, "body_invalid", "The body must be { id, runner }.")
    }
    return push.report(device, report.data)
      ? new Response(null, { status: 204 })
      : off()
  }
  switch (method) {
    case "PUT": {
      if ((body as { kind?: unknown } | null)?.kind === "apple") {
        const phone = applePushSubscribeSchema.safeParse(body)
        if (!phone.success) {
          return problem(
            400,
            "body_invalid",
            'The body must be the subscription of the phone app: { kind: "apple", token, environment, topic, key }.',
          )
        }
        if (push.subscribeApple(device, phone.data) === "gone") return removed()
        break
      }
      const asked = pushSubscribeSchema.safeParse(body)
      if (!asked.success) {
        return problem(
          400,
          "body_invalid",
          "The body must be the subscription of a browser and its key: { publicKey, endpoint, keys: { p256dh, auth } }.",
        )
      }
      if (!isPushEndpoint(asked.data.endpoint)) {
        return problem(
          400,
          "endpoint_refused",
          "The endpoint must be a public https host.",
        )
      }
      switch (push.subscribe(device, origin, asked.data)) {
        case "gone":
          return removed()
        case "key_changed":
          return problem(
            409,
            "key_changed",
            "The runner has another push key now. Read it again, and subscribe with it.",
          )
      }
      break
    }
    case "PATCH": {
      const patch = pushPatchSchema.safeParse(body)
      if (!patch.success) {
        return problem(400, "body_invalid", "The body must be { threadEnds }.")
      }
      if (!push.setThreadEnds(device, patch.data.threadEnds)) return off()
      break
    }
    case "DELETE":
      push.unsubscribe(device)
  }
  return Response.json(push.state(device))
}
