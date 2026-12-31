// The switch of the relay in Settings of the Mac app (docs/relay.md). Only the
// socket serves this path: `DOOR_PATHS` has no line for it.
import { appleRelayPutSchema } from "@jrnxf/tiller/chat/protocol"

import type { Push } from "../push/push"

/** The answer of `PUT /v1/push/relay`, or null for another path. */
export async function relayPath(
  { apple }: Push,
  request: Request,
  { pathname }: URL,
): Promise<Response | null> {
  if (pathname !== "/v1/push/relay" || request.method !== "PUT") return null
  const asked = appleRelayPutSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!asked.success) {
    return Response.json(
      { code: "body_invalid", message: "The body must be { on }." },
      { status: 400 },
    )
  }
  const problem = await apple.setRelay(asked.data.on)
  return problem === null
    ? Response.json(apple.state())
    : Response.json({ code: "relay", message: problem }, { status: 502 })
}
