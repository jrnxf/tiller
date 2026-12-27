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

/** Sends one frame of the live stream. The frames go out in this order. */
export type SendLive = (frame: ApiLiveFrame | Promise<ApiLiveFrame>) => void

/**
 * Frames that another part adds to the live stream. It is called once for
 * each stream, and it listens to its changes at once. The function that it
 * returns sends the snapshot, which is the first frame of the stream, and
 * then the changes that came before it.
 */
export type LiveSource = (
  send: SendLive,
  onClose: (callback: () => void) => void,
) => () => Promise<void>

export type EventRouteDeps = {
  keepaliveMs: number
  /** With none, the stream opens with a snapshot of no runs. */
  source?: LiveSource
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

function streamLive(
  source: LiveSource | undefined,
  stream: SseStream,
): Promise<void> {
  let following = false
  // A frame can wait for a read, as a run frame waits for the thread of its
  // run. Each frame waits for the frame before it, so the client gets them in
  // the order of the calls.
  let last: Promise<void> = Promise.resolve()

  const send: SendLive = (frame) => {
    last = last
      .then(async () => {
        const ready = await frame
        stream.send({ event: ready.type, data: ready })
      })
      .catch(logError("live"))
  }

  const open = source?.(send, (callback) => stream.onClose(callback))

  // A mark changed: the app reads the marks again. One frame stands for
  // any number of changes before the snapshot.
  let marksBuffered = false
  stream.onClose(
    subscribeMarkChanges(() => {
      if (following) send({ type: "marks" })
      else marksBuffered = true
    }),
  )

  // An automation changed: the app reads the automations again. One frame
  // stands for any number of changes before the snapshot.
  let automationsBuffered = false
  stream.onClose(
    subscribeAutomationChanges(() => {
      if (following) send({ type: "automations" })
      else automationsBuffered = true
    }),
  )

  return (async () => {
    // The snapshot is the first frame, also with no runs: the app takes a
    // second one as the sign that the stream was down, and reads again.
    if (open === undefined) send({ type: "snapshot", runs: [] })
    else await open()
    following = true
    if (marksBuffered) send({ type: "marks" })
    if (automationsBuffered) send({ type: "automations" })
  })()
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
          (stream) => streamLive(deps.source, stream),
        ),
    },
  ]
}
