// The paths of the terminals of a thread (runner spec 5.17, thread screens
// issue 17). Only the socket serves them: the file mode of the socket is the
// check of the owner. The version header check of `/v1/` ran before this.
import {
  TERMINAL_INPUT_MAX,
  terminalInputSchema,
  terminalSizeSchema,
  type TerminalFrame,
} from "@jrnxf/tiller/chat/protocol"

import {
  TerminalRefused,
  type TerminalRefusedCode,
  type Terminals,
} from "../terminal/terminals"

const TERMINAL_PATH = /^\/v1\/terminals\/([^/]+)(?:\/([^/]+))?$/

/** The status of each refusal. */
const REFUSED_STATUS: Record<TerminalRefusedCode, number> = {
  thread_unknown: 404,
  thread_archived: 409,
  folder_missing: 409,
  terminal_limit: 409,
  terminal_unknown: 404,
  terminal_ended: 409,
}

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

function terminalMissing(): Response {
  return problem(404, "terminal_unknown", "This thread holds no such terminal.")
}

/** The JSON of a body, or undefined when it is not JSON. */
async function jsonOf(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown
  } catch {
    return undefined
  }
}

/** The answer of a refusal. Any other error goes on to the server. */
function refusal(error: unknown): Response {
  if (!(error instanceof TerminalRefused)) throw error
  return problem(REFUSED_STATUS[error.code], error.code, error.message)
}

/** The SSE text of a frame: its type is the event name. */
function frameMessage(frame: TerminalFrame): string {
  return `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`
}

/**
 * The SSE answer of a reader. A comment goes out at once, so the bridge of
 * the app gets its first byte before its wait ends (10s,
 * `desktop/main/bridge.ts`), even for a quiet shell. A reader that leaves
 * closes the source, through the signal of the request and the cancel.
 */
function terminalStream(
  request: Request,
  source: { frames: AsyncIterable<TerminalFrame>; close(): void },
): Response {
  const encoder = new TextEncoder()
  const frames = source.frames[Symbol.asyncIterator]()
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    source.close()
  }
  request.signal.addEventListener("abort", close, { once: true })
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(": open\n\n"))
    },
    async pull(controller) {
      const next = await frames.next()
      if (next.done === true) {
        close()
        controller.close()
        return
      }
      controller.enqueue(encoder.encode(frameMessage(next.value)))
    },
    cancel: close,
  })
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    },
  })
}

/** A size from a body, or the answer that refuses it. */
async function sizeOf(request: Request) {
  const parsed = terminalSizeSchema.safeParse(await jsonOf(request))
  if (!parsed.success) {
    return problem(
      400,
      "size_invalid",
      "The body must hold cols from 2 to 500 and rows from 2 to 200.",
    )
  }
  return parsed.data
}

/**
 * The answer of a terminal path, or null for a path or a method that is
 * not one of them.
 */
export async function terminalPaths(
  terminals: Terminals,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const match = TERMINAL_PATH.exec(url.pathname)
  if (match === null) return null
  let thread: string
  let id: string | null
  try {
    thread = decodeURIComponent(match[1] ?? "")
    id = match[2] === undefined ? null : decodeURIComponent(match[2])
  } catch {
    // A bad escape such as `%E0`.
    return problem(404, "path_unknown", "No such path.")
  }
  const method = request.method

  if (id === null) {
    if (method === "GET") {
      const list = terminals.list(thread)
      if (list === null) {
        return problem(
          404,
          "thread_unknown",
          "This runner holds no such thread.",
        )
      }
      return Response.json({ terminals: list })
    }
    if (method === "POST") {
      const size = await sizeOf(request)
      if (size instanceof Response) return size
      try {
        return Response.json(
          { id: terminals.create(thread, size) },
          { status: 201 },
        )
      } catch (error) {
        return refusal(error)
      }
    }
    return null
  }

  if (method === "GET") {
    const reader = terminals.attach(thread, id)
    if (reader === null) return terminalMissing()
    return terminalStream(request, reader)
  }
  if (method === "POST") {
    const body = await jsonOf(request)
    const data =
      typeof body === "object" && body !== null && "data" in body
        ? body.data
        : undefined
    if (typeof data === "string" && data.length > TERMINAL_INPUT_MAX) {
      return problem(
        413,
        "input_too_long",
        `One input holds at most ${TERMINAL_INPUT_MAX} code units.`,
      )
    }
    const parsed = terminalInputSchema.safeParse(body)
    if (!parsed.success) {
      return problem(400, "input_invalid", "The body must hold data, a text.")
    }
    try {
      terminals.write(thread, id, parsed.data.data)
    } catch (error) {
      return refusal(error)
    }
    return new Response(null, { status: 204 })
  }
  if (method === "PUT") {
    const size = await sizeOf(request)
    if (size instanceof Response) return size
    try {
      terminals.resize(thread, id, size)
    } catch (error) {
      return refusal(error)
    }
    return new Response(null, { status: 204 })
  }
  if (method === "DELETE") {
    if (!(await terminals.end(thread, id))) return terminalMissing()
    return new Response(null, { status: 204 })
  }
  return null
}
