import { sseResponse, type SseStream } from "@jrnxf/tiller/chat/server"

import { connections } from "../../access/connections"
import { subscribeAutomationChanges } from "../../automations/changes"
import { subscribeMarkChanges } from "../../repo/marks"

import type { ApiLiveFrame } from "../api-types"
import type { Route, RouteContext } from "../router"

/**
 * The milliseconds between two keepalive comments. A proxy or a client that
 * waits for data drops a connection that is quiet for a minute or more. 15 s
 * is well under that.
 */
export const KEEPALIVE_MS = 15_000

export type EventRouteDeps = {
  keepaliveMs: number
}

export function logError(what: string) {
  return (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error)
    console.error(`The ${what} stream failed: ${text}`)
  }
}

/**
 * Opens an SSE stream. The stream of a credential joins the map of open
 * connections, so a removal of the credential ends it at once (sign-in spec
 * 5.10). A token of today has no credential to remove.
 */
export function openStream(
  context: RouteContext,
  { what, keepaliveMs }: { what: string; keepaliveMs: number },
  write: (stream: SseStream) => Promise<void>,
): Response {
  const options = {
    server: context.server,
    keepaliveMs,
    onError: logError(what),
  }
  const { credentialId } = context
  return sseResponse(context.request, options, (stream) => {
    if (credentialId !== null) {
      stream.onClose(connections.join(credentialId, () => stream.close()))
    }
    return write(stream)
  })
}

/**
 * Sends the live frames. The snapshot is the first one, with no runs: the app
 * takes a second one as the sign that the stream was down, and reads again.
 */
async function streamLive(stream: SseStream): Promise<void> {
  const send = (frame: ApiLiveFrame) =>
    stream.send({ event: frame.type, data: frame })
  send({ type: "snapshot", runs: [] })
  // A mark changed: the app reads the marks again.
  stream.onClose(subscribeMarkChanges(() => send({ type: "marks" })))
  // An automation changed: the app reads the automations again.
  stream.onClose(
    subscribeAutomationChanges(() => send({ type: "automations" })),
  )
}

/** The live stream of the app. */
export function eventRoutes(deps: EventRouteDeps): Route[] {
  return [
    {
      method: "GET",
      path: "/api/events",
      handler: (context) =>
        openStream(
          context,
          { what: "live", keepaliveMs: deps.keepaliveMs },
          streamLive,
        ),
    },
  ]
}
