// The bridge to the runner (desktop shell spec, section 5.3, items 3 to 8,
// and issue 02). The window cannot open the Unix socket of the runner, so
// the `app` scheme passes each request under app://app/runner/ to it. The
// origin check here is the security boundary: a command of the runner can
// run code on the Mac, and only the page of the app may send one.
//
// The bridge to the hub (sign-in spec 5.7, issue 10) passes each request
// under app://app/hub/ to the paired hub, with the same checks. It adds the
// device credential, so the window never holds it.
//
// The bridge to an added machine (no-server issue 22) passes each request
// under app://app/remote/<runner id>/ to the local end of the SSH connection
// to it, with the checks of the runner bridge. The page names a runner id, and
// only the main process knows its socket.
//
// This file imports no Electron, so a unit test runs it on a socket of its
// own.
//
// TILLER_DESKTOP_RUNNER_SOCKET sets another socket path, for the hidden
// Electron check and its fake runner (desktop/test/fake-runner.ts).

import {
  BRIDGE_PATH,
  fileLimits,
  PROTOCOL_VERSION,
  COMMANDS_HEADER,
  PROTOCOL_VERSION_HEADER,
  RUNNER_DATA_FOLDER,
  RUNNER_ID_HEADER,
  RUNNER_SOCKET_FILE,
} from "@jrnxf/tiller/chat/protocol"
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from "node:http"
import { request as httpsRequest, type Agent } from "node:https"
import { homedir } from "node:os"
import { join } from "node:path"
import { createBrotliDecompress, createGunzip } from "node:zlib"

import { APP_ORIGIN, HUB_BRIDGE_PATH, REMOTE_BRIDGE_PATH } from "../contract"
import { runnerWatch, type RunnerWatch } from "./runner-watch"

import type { Transform } from "node:stream"

/**
 * The socket of the runner in its data folder (runner spec, section 5.7).
 * The runner reads the same parts (runner/launchd/paths.ts).
 */
export const RUNNER_SOCKET = join(
  homedir(),
  ...RUNNER_DATA_FOLDER,
  RUNNER_SOCKET_FILE,
)

/**
 * The paths of the runner that only the main process calls (`remote/home.ts`):
 * the private push key, and who may read which machine. A script in the window
 * must not get the key, or open the page of the phone to a site.
 */
const OWNER_PATHS: ReadonlySet<string> = new Set([
  "/v1/push/keys",
  "/v1/home",
  "/v1/door/machines",
])

/** The socket path that the shell reads: the env override, or the constant. */
export function runnerSocket(): string {
  const override = process.env.TILLER_DESKTOP_RUNNER_SOCKET
  return override === undefined || override === "" ? RUNNER_SOCKET : override
}

/**
 * The values of `Sec-Fetch-Dest` that may load an answer of the runner: a
 * fetch, an image or a media file. Each other value, such as a page, a
 * frame, a script, a style or a worker, is refused: an answer of the
 * runner, such as an HTML attachment, must never load as one of those in
 * the app origin. An allow-list, so a new value of a later Chromium is
 * refused too. The list matches the load lock (runner-loads.ts).
 */
export const ALLOWED_DESTINATIONS: ReadonlySet<string> = new Set([
  "empty",
  "image",
  "audio",
  "video",
  "track",
])

/**
 * How long the source has to start its answer once a request with no body
 * has gone out. A source that takes the request and then hangs must not
 * hang the window: the bridge answers 504. The timer stops at the first
 * byte of the answer, so a stream stays open for as long as it runs.
 *
 * A request with a body gets the longer of this and `SEND_IDLE_TIMEOUT_MS`
 * from the flush of the body, as nginx `proxy_read_timeout` (60s), which
 * also starts once the request has gone out. The flush comes when the last
 * bytes enter the socket buffers, not when the source reads them, so a slow
 * source may still be reading the body when the timer starts.
 */
export const ANSWER_TIMEOUT_MS = 10_000

/**
 * How long one write of a request body may wait for the source, as nginx
 * `proxy_send_timeout` (60s, "only between two successive write
 * operations"). Each write that the socket takes starts it again, so a slow
 * source that still reads keeps going. A source that never takes the
 * connection (a dropped SYN, a hang before the TLS handshake) or stops
 * reading gets 504 (sign-in issue 14). After the flush of the body, the
 * answer timer gets at least this much too.
 */
export const SEND_IDLE_TIMEOUT_MS = 60_000

/**
 * The most bytes of one write of a request body. Electron gives a file as
 * one chunk, and a write of it all would show no progress until its end.
 */
const SEND_SLICE_BYTES = 64 * 1024

/**
 * The headers of each answer under /runner/. `sandbox` gives an HTML answer
 * an opaque origin even if it loads, and `nosniff` keeps a runner answer
 * from running as a script or a style.
 */
export const RUNNER_ANSWER_HEADERS = {
  "Content-Security-Policy": "sandbox",
  "X-Content-Type-Options": "nosniff",
} as const

// The headers of one hop, which the bridge does not pass on (RFC 9110,
// section 7.6.1). `host` names the app origin, not the runner.
const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
])

const NONE: ReadonlySet<string> = new Set()

// A final status that has no body (the Fetch standard, "null body status").
// Node gives no 1xx status as the answer, so 101 and 103 never come here.
const NO_BODY = new Set([204, 205, 304])

/** The request of `protocol.handle`. Electron adds `initiatorOrigin`. */
type SchemeRequest = Request & { initiatorOrigin?: string }

function problem(
  status: number,
  code: string,
  message: string,
  more: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ code, message, ...more }), {
    status,
    headers: { "Content-Type": "application/json", ...RUNNER_ANSWER_HEADERS },
  })
}

/**
 * Why the bridge refuses a request, or null when it may reach the runner.
 * The initiator comes first: a sandboxed frame has the origin `null`, and a
 * request that the browser started itself has none.
 */
export function refusal(request: SchemeRequest): string | null {
  const origin = request.initiatorOrigin
  if (origin !== APP_ORIGIN) {
    return `the initiator is ${origin === undefined ? "absent" : origin}`
  }
  const destination = request.headers.get("sec-fetch-dest")
  if (destination !== null && !ALLOWED_DESTINATIONS.has(destination)) {
    return `the destination is ${destination}`
  }
  return null
}

/**
 * The path of the runner for a URL under /runner/: the raw path less the
 * prefix, with the query. Null when the raw path does not start with the
 * prefix, such as `/runner%2Fv1/info`: the scheme decodes it to a runner
 * path, but the runner would read another one.
 */
export const runnerPath = (url: URL): string | null =>
  pathUnder(BRIDGE_PATH, url)

function pathUnder(prefix: string, url: URL): string | null {
  const { pathname, search } = url
  if (pathname === prefix) return `/${search}`
  if (!pathname.startsWith(`${prefix}/`)) return null
  return `${pathname.slice(prefix.length)}${search}`
}

/** What the bridge asks and tells the state of a runner. */
type Watch = Pick<RunnerWatch, "reason"> & {
  answered(status: number | undefined): void
}

function forwardHeaders(request: Request): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of request.headers) {
    if (!HOP_HEADERS.has(name)) out[name] = value
  }
  return out
}

function answerHeaders(
  answer: IncomingMessage,
  drop: ReadonlySet<string> = NONE,
): Headers {
  const out = new Headers()
  for (const [name, value] of Object.entries(answer.headers)) {
    if (value === undefined || HOP_HEADERS.has(name) || drop.has(name)) {
      continue
    }
    for (const one of Array.isArray(value) ? value : [value]) {
      out.append(name, one)
    }
  }
  for (const [name, value] of Object.entries(RUNNER_ANSWER_HEADERS)) {
    out.set(name, value)
  }
  return out
}

/**
 * A decoder for the `Content-Encoding` of an answer that the bridge asked
 * for (`HUB_ACCEPT_ENCODING`), or null for a body that passes as it is.
 */
function decoderOf(answer: IncomingMessage): Transform | null {
  const encoding = answer.headers["content-encoding"]?.trim().toLowerCase()
  if (encoding === "br") return createBrotliDecompress()
  if (encoding === "gzip") return createGunzip()
  return null
}

/**
 * The answer body as a web stream, with no buffer: each chunk of the socket
 * goes on as it comes, so an SSE frame reaches the window when the runner
 * writes it. A cancel of the window destroys the request to the socket.
 * With a decoder, the body is the decoded bytes: the decoder gives out each
 * chunk that it can decode at once, so a frame that the source flushed is
 * not held back.
 */
function streamOf(
  answer: IncomingMessage,
  close: () => void,
  decoder: Transform | null = null,
): ReadableStream<Uint8Array> {
  const body = decoder ?? answer
  const end = () => {
    decoder?.destroy()
    close()
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (decoder !== null) answer.pipe(decoder)
      body.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk))
        // Hold the socket while the window has not read the last chunk.
        if ((controller.desiredSize ?? 0) <= 0) body.pause()
      })
      body.on("end", () => {
        controller.close()
        end()
      })
      body.on("error", (error) => {
        try {
          controller.error(error)
        } catch {
          // The stream has ended or was canceled.
        }
        end()
      })
      if (decoder !== null) {
        answer.on("error", (error) => {
          try {
            controller.error(error)
          } catch {
            // The stream has ended or was canceled.
          }
          end()
        })
      }
      // The socket closed before the end of the body.
      answer.on("close", () => {
        if (answer.complete) {
          // A decoder may still hold the last bytes: its end closes.
          close()
          return
        }
        try {
          controller.error(new Error("The runner closed the answer."))
        } catch {
          // The stream has ended or was canceled.
        }
        end()
      })
    },
    pull() {
      body.resume()
    },
    cancel() {
      end()
    },
  })
}

/** What the relay does at each end of one request. */
type RelayHooks = {
  /**
   * How long the source has to start its answer to a request with no body.
   * A request with a body gets the longer of this and `sendIdleMs` after
   * the flush.
   */
  timeoutMs: number
  /** How long one write of the request body may wait for the source. */
  sendIdleMs: number
  /**
   * The answer when a timer fires: `send` when the source stopped taking
   * the body, `answer` when it started no answer in time.
   */
  timedOut(stage: "send" | "answer", ms: number): Response
  /** The answer when the request fails before an answer. */
  failed(error: NodeJS.ErrnoException): Response
  /** An answer of the source in place of its own, or null to pass it on. */
  answered(answer: IncomingMessage): Response | null
  /**
   * Decode a `br` or `gzip` body, which the request asked for, so the
   * window gets the plain bytes.
   */
  decode?: boolean
}

/**
 * Passes one allowed request to its source (the socket of the runner, or
 * the hub), and the answer back. A close of the window closes the request,
 * and the end of the answer closes it too.
 */
function relay(
  request: Request,
  upstream: ClientRequest,
  hooks: RelayHooks,
  answerDrop: ReadonlySet<string> = NONE,
  /** The body to send in place of the body of the request. */
  chunks?: Iterable<Uint8Array>,
): Promise<Response> {
  return new Promise((resolve) => {
    // The window left while the bridge read its body: an abort event that
    // fired before now never reaches the listener below.
    if (request.signal.aborted) {
      upstream.on("error", () => {})
      upstream.destroy()
      resolve(problem(499, "request_closed", "The request closed first."))
      return
    }
    let closed = false
    /** The source started its answer: no timer starts after it. */
    let answered = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // A write callback that never comes must not hold the send for good.
    const { promise: stopped, resolve: stop } = Promise.withResolvers<void>()
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      upstream.destroy()
      stop()
    }
    request.signal.addEventListener("abort", close, { once: true })

    // One timer at a time: the send timer while a write waits for the
    // source, then the answer timer from the flush of the body until the
    // first byte of the answer. A slow upload that still moves does not
    // count. The answer clears it, so an SSE stream stays open.
    const arm = (stage: "send" | "answer", ms: number) => {
      clearTimeout(timer)
      if (closed || answered) return
      timer = setTimeout(() => {
        resolve(hooks.timedOut(stage, ms))
        close()
      }, ms)
    }
    /** Waits for one write or the end, with the send timer. */
    const sent = async (write: (done: () => void) => void) => {
      arm("send", hooks.sendIdleMs)
      await Promise.race([new Promise<void>(write), stopped])
      clearTimeout(timer)
    }

    // Before an answer: the source is missing or refused the connect, or
    // the window left first. After an answer, the body stream ends it.
    upstream.on("error", (error: NodeJS.ErrnoException) => {
      // Our own close (the window left, or the timeout above) destroys the
      // request, and Node then sends this event. That is no failure of the
      // source, so it must not start the restart grace of the watch.
      if (closed) {
        resolve(problem(499, "request_closed", "The request closed first."))
        return
      }
      close()
      resolve(hooks.failed(error))
    })
    upstream.on("response", (answer) => {
      answered = true
      clearTimeout(timer)
      const own = hooks.answered(answer)
      if (own !== null) {
        answer.resume()
        close()
        resolve(own)
        return
      }
      const status = answer.statusCode ?? 502
      const headers = answerHeaders(answer, answerDrop)
      if (NO_BODY.has(status) || request.method === "HEAD") {
        answer.resume()
        answer.on("end", close)
        resolve(new Response(null, { status, headers }))
        return
      }
      const decoder = hooks.decode === true ? decoderOf(answer) : null
      if (decoder !== null) {
        // The length and the coding are of the bytes on the wire.
        headers.delete("content-encoding")
        headers.delete("content-length")
      }
      resolve(
        new Response(streamOf(answer, close, decoder), { status, headers }),
      )
    })

    const body = chunks ?? request.body
    if (body === null) {
      upstream.end()
      arm("answer", hooks.timeoutMs)
      return
    }
    // Each write waits for its callback, when Node has handed the slice to
    // the socket, so the send timer sees each step. A slice is a view of
    // the chunk, not a copy.
    const send = async () => {
      for await (const chunk of body) {
        for (let at = 0; at < chunk.byteLength; at += SEND_SLICE_BYTES) {
          if (closed) return
          const slice = chunk.subarray(at, at + SEND_SLICE_BYTES)
          await sent((done) => upstream.write(slice, () => done()))
        }
      }
      if (closed) return
      await sent((done) => upstream.end(() => done()))
      // The last bytes are in the socket buffers, and the source may still
      // be reading them: see ANSWER_TIMEOUT_MS.
      arm("answer", Math.max(hooks.timeoutMs, hooks.sendIdleMs))
    }
    send().catch(() => {
      // The body of the window failed or was canceled.
      resolve(problem(499, "request_closed", "The request closed first."))
      close()
    })
  })
}

/**
 * The largest body that the bridge passes to the runner: the largest file
 * that the runner takes (`fileLimits.fileBytes`), and room for the rest.
 */
export const RUNNER_BODY_MAX = fileLimits.fileBytes + 1024 * 1024

/** Passes one allowed request to the socket, and its answer back. */
async function forward(
  socketPath: string,
  request: Request,
  path: string,
  timeoutMs: number,
  sendIdleMs: number,
  watch: Watch,
  budget: BodyBudget,
  /** The runner that the request is for. Another one refuses it. */
  runnerId?: string,
): Promise<Response> {
  const headers = forwardHeaders(request)
  if (runnerId !== undefined) headers[RUNNER_ID_HEADER.toLowerCase()] = runnerId
  // Chromium sends the body with no `Content-Length`, and the upload of the
  // runner answers 411 to a body with none (`wholeBody`).
  let body: Whole | undefined
  if (request.body !== null) {
    const whole = await wholeBody(
      request.body,
      request.signal,
      budget,
      RUNNER_BODY_MAX,
    )
    if (typeof whole === "string") return bodyRefused(whole, request, "bridge")
    body = whole
    headers["content-length"] = String(whole.size)
  }
  let upstream: ClientRequest
  try {
    upstream = httpRequest({
      socketPath,
      method: request.method,
      path,
      headers,
      // One connection for each request: a stream holds its own.
      agent: false,
    })
  } catch (error) {
    // Node refuses a header value that fetch lets through, such as a
    // control character in `Content-Type`.
    if (body !== undefined) budget.held -= body.size
    console.warn(
      `[bridge] refused ${request.method}: ${(error as NodeJS.ErrnoException).code ?? "a bad request"}`,
    )
    return problem(400, "request_invalid", "The request is not valid.")
  }
  if (body !== undefined) releaseOn(upstream, body, budget)
  return relay(
    request,
    upstream,
    {
      timeoutMs,
      sendIdleMs,
      timedOut(stage, ms) {
        console.warn(
          stage === "send"
            ? `[bridge] the runner stopped reading the body for ${ms}ms`
            : `[bridge] the runner did not answer in ${ms}ms`,
        )
        return problem(
          504,
          "runner_timeout",
          "The runner did not answer in time.",
          // A hung runner gets the grace timers too, so the window ends at
          // the banner and not at "Starting the runner…" for good.
          { reason: watch.reason() },
        )
      },
      failed(error) {
        console.warn(
          `[bridge] the runner did not answer: ${error.code ?? error.message}`,
        )
        // The window reads the state of the runner from the reason (spec
        // 5.5). Each 503 has one, so a stream that drops gets it too.
        return problem(
          503,
          "runner_unreachable",
          "The runner does not answer on its socket.",
          { reason: watch.reason() },
        )
      },
      answered(answer) {
        const status = answer.statusCode ?? 502
        watch.answered(status)
        // The window would follow it inside the app, so an added machine could
        // send a command of the owner on to the runner of this Mac.
        if (!REDIRECTS.has(status)) return null
        console.warn(`[bridge] refused a redirect ${status} of the runner`)
        return problem(
          502,
          "runner_redirect",
          "The runner answered a redirect.",
        )
      },
    },
    NONE,
    body?.chunks,
  )
}

/** The refusal of a path that only the main process calls, or null. */
function ownerPath(request: Request, path: string): Response | null {
  if (!OWNER_PATHS.has(new URL(path, "http://runner").pathname)) return null
  console.warn(`[bridge] refused ${request.method} ${path.split("?")[0]}`)
  return problem(403, "forbidden", "The window may not call this path.")
}

/** The connection to an added machine, for the bridge (remote/tunnel.ts). */
export type RemoteTarget = Watch & {
  /** The local end of the connection, or null while there is none. */
  socket(): string | null
}

/**
 * The handler of the paths under app://app/remote/<runner id>/. `machine`
 * gives the connection to the added machine with this runner, or null. A
 * machine with no connection answers at once, as a runner that is off.
 */
export function remoteBridge(
  machine: (runnerId: string) => RemoteTarget | null,
  options: { answerTimeoutMs?: number; sendIdleMs?: number } = {},
) {
  const budget: BodyBudget = { held: 0 }
  return async (raw: Request): Promise<Response> => {
    const request = raw as SchemeRequest
    const why = refusal(request)
    if (why !== null) {
      console.warn(`[bridge] refused ${request.method}: ${why}`)
      return problem(403, "forbidden", "Only the app may call the runner.")
    }
    const url = new URL(request.url)
    // An id has no character that a URL escapes, so the raw segment is the id.
    const runnerId = pathUnder(REMOTE_BRIDGE_PATH, url)?.split(/[/?]/)[1] ?? ""
    const target = machine(runnerId)
    const path = pathUnder(`${REMOTE_BRIDGE_PATH}/${runnerId}`, url)
    if (target === null || path === null)
      return problem(404, "machine_unknown", "This Mac has no such machine.")
    const owned = ownerPath(request, path)
    if (owned !== null) return owned
    const socket = target.socket()
    if (socket === null) {
      return problem(
        503,
        "runner_unreachable",
        "This Mac has no connection to the machine.",
        { reason: target.reason() },
      )
    }
    return forward(
      socket,
      request,
      path,
      options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS,
      options.sendIdleMs ?? SEND_IDLE_TIMEOUT_MS,
      target,
      budget,
      runnerId,
    )
  }
}

/**
 * The handler of the paths under app://app/runner/. It refuses (403) a
 * request that does not come from the page of the app, with no call to the
 * socket, and passes each other one to the runner.
 */
export function runnerBridge(
  socketPath: string,
  options: {
    answerTimeoutMs?: number
    sendIdleMs?: number
    watch?: RunnerWatch
  } = {},
) {
  const timeoutMs = options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS
  const sendIdleMs = options.sendIdleMs ?? SEND_IDLE_TIMEOUT_MS
  const watch = options.watch ?? runnerWatch()
  const budget: BodyBudget = { held: 0 }
  return async (raw: Request): Promise<Response> => {
    const request = raw as SchemeRequest
    const why = refusal(request)
    if (why !== null) {
      console.warn(`[bridge] refused ${request.method}: ${why}`)
      return problem(403, "forbidden", "Only the app may call the runner.")
    }
    const path = runnerPath(new URL(request.url))
    if (path === null) return problem(404, "path_unknown", "No such path.")
    const owned = ownerPath(request, path)
    if (owned !== null) return owned
    return forward(
      socketPath,
      request,
      path,
      timeoutMs,
      sendIdleMs,
      watch,
      budget,
    )
  }
}

// --- The hub ------------------------------------------------------------------

/** The origin of the paired hub and the device credential (hub.ts). */
export type HubAccess = {
  origin: string
  credential: string
  /** The public id of the credential, as `/v1/devices/:id` names it. */
  credentialId: string
}

/**
 * The request headers of the window that go to the hub. Each other header
 * stays here: a proxy in front of the hub may act on one that the window
 * sets, such as `X-Original-URL`, `X-HTTP-Method-Override` or `Forwarded`.
 * The bridge sets the credential and the `Content-Length` itself.
 */
const HUB_REQUEST_KEEP: ReadonlySet<string> = new Set([
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-none-match",
  "last-event-id",
  PROTOCOL_VERSION_HEADER.toLowerCase(),
  // Without it the hub sends the slash command list with each state.
  COMMANDS_HEADER.toLowerCase(),
])

/**
 * The largest body that the bridge passes to the hub: the largest request
 * that the hub takes (`MAX_UPLOAD_REQUEST_BYTES`, a file of 25 MiB and room
 * for the rest).
 */
export const HUB_BODY_MAX = 26 * 1024 * 1024

/**
 * The most bytes that the bodies of all requests in flight may hold at one
 * time: two of the largest. A window that sends many large bodies at once
 * gets 503 and does not fill the memory of the main process.
 */
export const HUB_BODIES_MAX = 2 * HUB_BODY_MAX

/** The bytes that the bodies in flight hold, shared by each request. */
type BodyBudget = { held: number }

/** A body that the bridge read whole, and the bytes it holds. */
type Whole = { chunks: Uint8Array[]; size: number }

/**
 * The whole body of a request of the window. Chromium sends the body of an
 * `app:` request in chunks, with no `Content-Length`, and the uploads of the
 * hub and the runner answer 411 to a body with none. So the bridge reads the
 * body first, and sends its length. The read stops at a close of the window
 * (`closed`), a body over `max` (`too_large`), or the bodies in flight of
 * this bridge over two of the largest (`busy`). The bytes of a whole body stay in the budget
 * until the caller gives them back.
 */
async function wholeBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  budget: BodyBudget,
  max: number,
): Promise<Whole | "closed" | "too_large" | "busy"> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  // An abort does not always end the read of the body, so race the two.
  const { promise: closed, resolve } = Promise.withResolvers<"closed">()
  const onAbort = () => resolve("closed")
  if (signal.aborted) onAbort()
  signal.addEventListener("abort", onAbort, { once: true })
  let outcome: Whole | "closed" | "too_large" | "busy" = "closed"
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), closed])
      if (next === "closed") break
      if (next.done) {
        outcome = { chunks, size }
        break
      }
      const bytes = next.value.byteLength
      if (size + bytes > max) {
        outcome = "too_large"
        break
      }
      if (budget.held + bytes > 2 * max) {
        outcome = "busy"
        break
      }
      budget.held += bytes
      size += bytes
      chunks.push(next.value)
    }
  } catch {
    outcome = "closed"
  }
  signal.removeEventListener("abort", onAbort)
  if (typeof outcome === "string") {
    budget.held -= size
    reader.cancel().catch(() => {})
  }
  return outcome
}

/** The answer to a body that `wholeBody` did not read whole. */
function bodyRefused(
  why: "closed" | "too_large" | "busy",
  request: Request,
  tag: "bridge" | "hub",
): Response {
  if (why === "closed") {
    return problem(499, "request_closed", "The request closed first.")
  }
  if (why === "too_large") {
    return problem(413, "payload_too_large", "The body is too large.")
  }
  console.warn(`[${tag}] refused ${request.method}: the bodies hold too much`)
  return problem(
    503,
    "bridge_busy",
    "Other uploads use the memory of the bridge. Try again soon.",
  )
}

/**
 * Gives the bytes of a whole body back to the budget once, when the request
 * has handed its last byte to the socket (`finish`) or has closed. A chunk
 * that the stream has passed on still waits in the buffer of the request
 * until then.
 */
function releaseOn(upstream: ClientRequest, whole: Whole, budget: BodyBudget) {
  let left = whole.size
  const release = () => {
    budget.held -= left
    left = 0
  }
  upstream.once("finish", release)
  upstream.once("close", release)
}

/** The answer headers of the hub that never reach the window. */
const HUB_ANSWER_DROP: ReadonlySet<string> = new Set(["set-cookie"])

/**
 * The codings that the bridge asks of the hub, which compresses its JSON
 * and its SSE streams (platform/http/compress.ts). The bridge decodes them,
 * so the window gets plain bytes. A link to a hub that is far away carries
 * 4x to 17x fewer bytes.
 */
const HUB_ACCEPT_ENCODING = "br, gzip"

/**
 * An encoded slash, backslash or percent sign in a path. No route of the hub
 * needs one, and a proxy in front of the hub may decode it, so the hub could
 * read another route than the bridge checked: `/v1/pair%2Fredeem` would be a
 * redeem.
 */
const ENCODED_SEPARATOR = /%(?:2f|5c|25)/i

// A control character (`\p{Cc}`: U+0000 to U+001F and U+007F to U+009F) in a
// decoded path. No route of the hub has one, and a proxy that cuts the path
// at a NUL would read `/v1/pair/redeem%00.json` as a redeem.
const CONTROL = /\p{Cc}/u

/**
 * The path of a URL as the hub reads it, decoded. Null for a path that no
 * route of the hub has, and that a proxy in front of the hub may read in its
 * own way: an encoded separator, an escape that does not decode (`%u002f`,
 * which an IIS-style proxy reads as a slash, or the overlong `%c0%af`), or a
 * `;` (a Tomcat-style proxy drops what follows it in a segment), or a
 * control character (`CONTROL`). With no `%25`, one decode leaves no escape.
 */
function hubPathOf(url: URL): string | null {
  if (ENCODED_SEPARATOR.test(url.pathname)) return null
  let path: string
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  return path.includes(";") || CONTROL.test(path) ? null : path
}

/**
 * True for a path that the window may not call. A redeem through the bridge
 * would give a script of the window a credential of its own, which outlasts
 * the window. The removal of this Mac goes only through `leaveHub`, which
 * also removes the file and the runner pairing.
 *
 * The check takes the decoded path (`hubPathOf`), parses it again, then
 * drops empty segments as the hub router does and lowercases each one: a
 * refusal of more is safe.
 */
function hubRefuses(
  method: string,
  path: string,
  credentialId: string,
): boolean {
  const segments = new URL(path, "https://hub.invalid").pathname
    .toLowerCase()
    .split("/")
    .filter((segment) => segment !== "")
  const is = (...expected: string[]) =>
    segments.length === expected.length &&
    expected.every((segment, index) => segments[index] === segment)
  if (is("v1", "pair", "redeem")) return true
  return (
    method === "DELETE" &&
    (is("v1", "devices", "current") ||
      is("v1", "devices", credentialId.toLowerCase()))
  )
}

/** A redirect would send the window to another URL than the bridge. */
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/**
 * The path of the hub for a URL under /hub/, with the query, as
 * `runnerPath` reads a runner path. Null when the raw path does not start
 * with the prefix.
 */
export function hubPath(url: URL): string | null {
  const { pathname, search } = url
  if (pathname === HUB_BRIDGE_PATH) return `/${search}`
  if (!pathname.startsWith(`${HUB_BRIDGE_PATH}/`)) return null
  return `${pathname.slice(HUB_BRIDGE_PATH.length)}${search}`
}

/**
 * The URL of a path on the hub, or null when the path would leave the hub:
 * a path such as `//other.example.com/v1/info` names another host.
 */
export function hubUrlOf(path: string, origin: string): URL | null {
  let url: URL
  try {
    url = new URL(path, origin)
  } catch {
    return null
  }
  return url.protocol === "https:" && url.origin === new URL(origin).origin
    ? url
    : null
}

/**
 * The handler of the paths under app://app/hub/ (sign-in spec 5.7). It
 * keeps each check of the runner bridge: the same refusal, the same answer
 * headers, and a close of the answer closes the request. It adds the device
 * credential as a bearer and sends the request over HTTPS with the agent of
 * the hub. The window never sees the credential.
 */
export function hubBridge(options: {
  access(): Promise<HubAccess | null>
  agent(): Agent | null
  /**
   * Each status of the hub, with the access that the request carried, so
   * the pairing sees a 401 to its own credential.
   */
  saw?(status: number, access: HubAccess): void
  answerTimeoutMs?: number
  sendIdleMs?: number
}) {
  const timeoutMs = options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS
  const sendIdleMs = options.sendIdleMs ?? SEND_IDLE_TIMEOUT_MS
  const budget: BodyBudget = { held: 0 }
  return async (raw: Request): Promise<Response> => {
    const request = raw as SchemeRequest
    const why = refusal(request)
    if (why !== null) {
      console.warn(`[hub] refused ${request.method}: ${why}`)
      return problem(403, "forbidden", "Only the app may call the hub.")
    }
    const path = hubPath(new URL(request.url))
    if (path === null) return problem(404, "path_unknown", "No such path.")
    const access = await options.access()
    const agent = options.agent()
    if (access === null || agent === null) {
      return problem(404, "hub_none", "This Mac has no hub.")
    }
    const url = hubUrlOf(path, access.origin)
    if (url === null) {
      console.warn(`[hub] refused ${request.method}: the path leaves the hub`)
      return problem(400, "path_invalid", "The path leaves the hub.")
    }
    const decoded = hubPathOf(url)
    if (decoded === null) {
      console.warn(`[hub] refused ${request.method}: a path no route has`)
      return problem(
        400,
        "path_invalid",
        "The path holds an encoded separator, a bad escape, a semicolon or a control character.",
      )
    }
    if (hubRefuses(request.method, decoded, access.credentialId)) {
      console.warn(`[hub] refused ${request.method} ${url.pathname}`)
      return problem(403, "forbidden", "The app does this itself.")
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of request.headers) {
      if (HUB_REQUEST_KEEP.has(name)) headers[name] = value
    }
    headers.authorization = `Bearer ${access.credential}`
    headers["accept-encoding"] = HUB_ACCEPT_ENCODING
    headers[PROTOCOL_VERSION_HEADER.toLowerCase()] ??= String(PROTOCOL_VERSION)
    let body: Whole | undefined
    if (request.body !== null) {
      const whole = await wholeBody(
        request.body,
        request.signal,
        budget,
        HUB_BODY_MAX,
      )
      if (typeof whole === "string") return bodyRefused(whole, request, "hub")
      body = whole
      headers["content-length"] = String(whole.size)
    }
    let upstream: ClientRequest
    try {
      upstream = httpsRequest(url, {
        method: request.method,
        headers,
        agent,
      })
    } catch (error) {
      // Node refuses a header value that fetch lets through, such as a
      // control character in `Content-Type`.
      if (body !== undefined) budget.held -= body.size
      console.warn(
        `[hub] refused ${request.method}: ${(error as NodeJS.ErrnoException).code ?? "a bad request"}`,
      )
      return problem(400, "request_invalid", "The request is not valid.")
    }
    if (body !== undefined) releaseOn(upstream, body, budget)
    return relay(
      request,
      upstream,
      {
        timeoutMs,
        sendIdleMs,
        timedOut(stage, ms) {
          console.warn(
            stage === "send"
              ? `[hub] the hub stopped reading the body for ${ms}ms`
              : `[hub] the hub did not answer in ${ms}ms`,
          )
          return problem(504, "hub_timeout", "The hub did not answer in time.")
        },
        failed(error) {
          console.warn(
            `[hub] the hub did not answer: ${error.code ?? error.message}`,
          )
          return problem(
            502,
            "hub_unreachable",
            "The hub could not be reached.",
          )
        },
        answered(answer) {
          const status = answer.statusCode ?? 502
          options.saw?.(status, access)
          if (!REDIRECTS.has(status)) return null
          console.warn(`[hub] refused a redirect ${status} of the hub`)
          return problem(502, "hub_redirect", "The hub answered a redirect.")
        },
        decode: true,
      },
      HUB_ANSWER_DROP,
      body?.chunks,
    )
  }
}
