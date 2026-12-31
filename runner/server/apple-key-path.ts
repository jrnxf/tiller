// The push key of Apple in Settings of the Mac app (phone app spec 5.5). Only
// the socket serves these paths: `DOOR_PATHS` has no line for them. The window
// of the Mac app may use them, because no answer holds the key.
import { appleKeyPutSchema } from "@jrnxf/tiller/chat/protocol"

import type { Push } from "../push/push"

const PATH = "/v1/push/apple-key"

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

/** The answer of `/v1/push/apple-key`, or null for another path. */
export async function appleKeyPath(
  { apple }: Push,
  request: Request,
  { pathname }: URL,
): Promise<Response | null> {
  const { method } = request
  if (pathname === `${PATH}/test` && method === "POST") {
    return Response.json(await apple.test())
  }
  if (pathname !== PATH) return null
  switch (method) {
    case "GET":
      break
    case "PUT": {
      const asked = appleKeyPutSchema.safeParse(
        await request.json().catch(() => null),
      )
      if (!asked.success) {
        return problem(
          400,
          "body_invalid",
          "The body must be { key, keyId, teamId }, and each id has 10 letters and digits.",
        )
      }
      if (!apple.put(asked.data)) {
        return problem(
          400,
          "key_invalid",
          "This is not a push key of Apple. Use the whole text of the .p8 file.",
        )
      }
      console.log("The push key of Apple is added.")
      break
    }
    case "DELETE":
      await apple.remove()
      console.log("The push key of Apple is removed.")
      break
    default:
      return null
  }
  return Response.json(apple.state())
}
