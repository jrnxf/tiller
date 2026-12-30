// What makes this machine one of several (no server spec 5.7): the home, whose
// page may read it, and the push key pair that it shares with the home. A
// program of the owner carries both from one socket to the other, over SSH.
//
// Only the socket serves these paths: its file mode is the check of the owner.
// `DOOR_PATHS` has no line for them, and the Mac app refuses them to its
// window. No answer but the one of `/v1/push/keys` holds a key, and no line of
// the log does.
import { homePatchSchema, type Home } from "@jrnxf/tiller/chat/protocol"

import type { Push } from "../push/push"
import type { RunnerDoor } from "./door"

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

/** The answer of `/v1/home` and `/v1/push/keys`, or null for another path. */
export async function homePath(
  door: RunnerDoor,
  push: Push,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const { method } = request
  if (url.pathname === "/v1/push/keys" && method === "GET") {
    return Response.json(push.keys())
  }
  if (url.pathname !== "/v1/home") return null
  const home = (shared: Home["push"]): Home => {
    const { on, origin } = door.state()
    return { home: door.home(), door: on ? origin : null, push: shared }
  }
  if (method === "GET") return Response.json(home(null))
  if (method !== "PUT") return null
  const patch = homePatchSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!patch.success) {
    return problem(
      400,
      "body_invalid",
      "The body must be { home?, push?, leave? }, with an https origin of a plain host name or null, and a key pair.",
    )
  }
  if (patch.data.leave) {
    // The page of the home first, or it could subscribe again after.
    await door.setHome(null)
    push.leaveHome()
    console.log(
      "This machine left its home, and has the push key of it no more.",
    )
    return Response.json(home(null))
  }
  let shared: Home["push"] = null
  if (patch.data.push !== undefined) {
    shared = push.takeKeys(patch.data.push)
    if (shared === null) {
      return problem(400, "keys_invalid", "The two keys are not one pair.")
    }
    console.log(
      shared === "shared"
        ? "This machine signs its pushes with the key of its home."
        : "This machine keeps its own push key: a device here has a subscription made with it.",
    )
  }
  if (patch.data.home !== undefined) await door.setHome(patch.data.home)
  return Response.json(home(shared))
}
