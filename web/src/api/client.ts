import type { ApiError, ApiErrorCode } from "@platform/http/api-types"

// The service codes, plus two that only the app can see: the request did not
// reach the service, or the app follows no machine that can answer it.
export type ApiRequestErrorCode = ApiErrorCode | "network" | "not_connected"

export class ApiRequestError extends Error {
  readonly code: ApiRequestErrorCode
  /** The HTTP status. 0 when the request never got an answer. */
  readonly status: number

  constructor(code: ApiRequestErrorCode, message: string, status: number) {
    super(message)
    this.name = "ApiRequestError"
    this.code = code
    this.status = status
  }
}

function isApiError(body: unknown): body is ApiError {
  if (typeof body !== "object" || body === null || !("error" in body)) {
    return false
  }
  const { error } = body
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  )
}

function isProblem(body: unknown): body is { code: string; message: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    typeof body.code === "string" &&
    "message" in body &&
    typeof body.message === "string"
  )
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

export async function toError(response: Response): Promise<ApiRequestError> {
  const body = await readJson(response)
  if (isApiError(body)) {
    return new ApiRequestError(
      body.error.code,
      body.error.message,
      response.status,
    )
  }
  // The door of a runner answers `{code, message}`, as the thread protocol.
  if (isProblem(body)) {
    return new ApiRequestError(
      body.code as ApiErrorCode,
      body.message,
      response.status,
    )
  }
  return new ApiRequestError(
    "internal",
    `The service answered ${response.status} with an unexpected body.`,
    response.status,
  )
}

// The device holds no valid credential: no cookie, or one that the hub
// removed or that ended (sign-in spec 5.5). The first 401 `signin_required`
// turns the gate on, and the app then shows the sign-in page in place of the
// screen. A sign-in loads the page again, which turns it off.
let signinRequired = false
const signinListeners = new Set<() => void>()

export const signinGate = {
  /** True after an answer said that this device must sign in. */
  get: (): boolean => signinRequired,
  subscribe: (listener: () => void): (() => void) => {
    signinListeners.add(listener)
    return () => {
      signinListeners.delete(listener)
    }
  },
}

/** Turns the gate on. The door calls it for a 401 of any read. */
export function requireSignin(): void {
  if (signinRequired) return
  signinRequired = true
  for (const listener of signinListeners) listener()
}

export type ApiClient = {
  get<T>(path: string, signal?: AbortSignal): Promise<T>
  post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
  put<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
  patch<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
  delete<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
}

type Fetcher = (path: string, init: RequestInit) => Promise<Response>

export function createClient(
  fetcher: Fetcher = fetch,
  /** Another machine of this device ends its own pairing, not this page. */
  onSignedOut: () => void = requireSignin,
): ApiClient {
  async function request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const init: RequestInit = {
      method,
      credentials: "same-origin",
      signal,
    }
    // A state change always says it carries JSON. The service rejects any
    // other type (spec 5.13), and the check also holds for a call with no body.
    if (method !== "GET") {
      init.headers = { "Content-Type": "application/json" }
      if (body !== undefined) init.body = JSON.stringify(body)
    }

    let response: Response
    try {
      response = await fetcher(path, init)
    } catch (error) {
      if (signal?.aborted) throw error
      throw new ApiRequestError(
        "network",
        "The service did not answer. Check the connection.",
        0,
      )
    }
    if (!response.ok) {
      const error = await toError(response)
      if (error.status === 401 && error.code === "signin_required") {
        onSignedOut()
      }
      throw error
    }
    // A delete of the access paths answers 204 with no body.
    if (response.status === 204) return undefined as T
    const parsed = await readJson(response)
    if (parsed === undefined) {
      throw new ApiRequestError(
        "internal",
        "The service answered with a body that is not JSON.",
        response.status,
      )
    }
    // The route types in api-types.ts say what each path returns. The caller
    // names it, as a fetch wrapper cannot know it.
    return parsed as T
  }

  return {
    get: (path, signal) => request("GET", path, undefined, signal),
    post: (path, body, signal) => request("POST", path, body, signal),
    put: (path, body, signal) => request("PUT", path, body, signal),
    patch: (path, body, signal) => request("PATCH", path, body, signal),
    delete: (path, body, signal) => request("DELETE", path, body, signal),
  }
}

// The global fetch is read at each call, not at import, so a test that fakes
// it does not depend on which file imported this module first.
export const api = createClient((input, init) => fetch(input, init))
