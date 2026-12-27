// A client of the HTTP API of the service that runs now. The client
// commands use it, so they open no database and load no agents folder.

import type { ApiError } from "./http/api-types"

/** The service refused a request, or no service answered. */
export class ServiceError extends Error {
  /** The status of the answer. Undefined when no service answered. */
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = "ServiceError"
    this.status = status
  }
}

export type ServiceClient = {
  get<T>(path: string): Promise<T>
  /** A request that changes state, with a JSON body. */
  send<T>(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<T>
  /** An SSE stream, from the event after `after`. */
  stream(path: string, after: number, signal?: AbortSignal): Promise<Response>
}

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== "object" || value === null) return false
  const error = (value as { error?: unknown }).error
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { message?: unknown }).message === "string"
  )
}

/**
 * A client of the service at `origin`, such as http://127.0.0.1:3000. With
 * `token`, each request carries it as a bearer token: the runs token, or the
 * ticket token for a route that takes only it (platform/http/guards.ts).
 * Since the sign-in, each command sends one, from loopback too.
 */
export function createClient(origin: string, token?: string): ServiceClient {
  // Another program can answer at the address, such as a web app on the
  // default port that sends HTML. Each read of an answer checks its shape, so
  // the command names the address and not a JSON parse error. The status
  // stays on the error, so readEvents does not try a 4xx again.
  function notAgents(response: Response, what: string): ServiceError {
    return new ServiceError(
      `${origin} does not answer as a tiller service (status ${response.status}, ${what}). Name the service with --url or TILLER_URL.`,
      response.status,
    )
  }
  async function json<T>(response: Response): Promise<T> {
    const text = await response.text()
    try {
      return JSON.parse(text) as T
    } catch {
      throw notAgents(response, "a body that is not JSON")
    }
  }
  // The service checks the Origin of each request that changes state
  // (platform/http/guards.ts). The origin of the service itself passes.
  async function request(path: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers)
    if (token !== undefined) headers.set("authorization", `Bearer ${token}`)
    let response: Response
    try {
      response = await fetch(`${origin}${path}`, { ...init, headers })
    } catch {
      throw new ServiceError(
        `No service answers at ${origin}. Start it with "tiller start", or name it with --url or TILLER_URL.`,
      )
    }
    if (response.ok) return response
    // Each error of the service has the ApiError shape.
    const body = await json<unknown>(response)
    if (!isApiError(body)) throw notAgents(response, "an error with no message")
    throw new ServiceError(body.error.message, response.status)
  }
  return {
    async get<T>(path: string) {
      return json<T>(await request(path, {}))
    },
    async send<T>(
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      path: string,
      body?: unknown,
    ) {
      const response = await request(path, {
        method,
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      })
      return json<T>(response)
    },
    async stream(path, after, signal) {
      const response = await request(path, {
        signal,
        headers: {
          accept: "text/event-stream",
          ...(after > 0 ? { "last-event-id": String(after) } : {}),
        },
      })
      // chat/server/sse.ts sends this type. With another, framesOf would
      // find no frame, and a follow would try again with no end.
      const type = response.headers.get("content-type") ?? ""
      if (!type.toLowerCase().startsWith("text/event-stream")) {
        await response.body?.cancel()
        throw notAgents(response, "not an event stream")
      }
      return response
    },
  }
}
