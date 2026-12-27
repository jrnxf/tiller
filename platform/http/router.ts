import type { CheckedCredential } from "../access/credential"
import type { ApiError, ApiErrorCode } from "./api-types"

export type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export type RouteContext = {
  request: Request
  url: URL
  // Decoded values of the `:name` segments of the path.
  params: Record<string, string>
  // For a route that must outlive the idle timeout of the server (SSE), and
  // for the upgrade of the line (platform/hub/line.ts).
  server: Bun.Server<unknown>
  // True when the request proved itself with the runs token. Such a caller is
  // a peer, not the owner, so a route keeps owner-only fields from it.
  byRunsToken: boolean
  // The id of the device or runner credential that proved the request (sign-in
  // spec 5.2), or null for a public path and the runs token. The id is
  // public. The secret never reaches a handler.
  credentialId: string | null
  // The checked credential itself: its id, kind and runner id. The line of a
  // runner checks the runner id of its `hello` against it (sign-in spec 5.8).
  credential: CheckedCredential | null
}

export type Route = {
  method: RouteMethod
  // Segments split by "/", and a segment that starts with ":" is a param.
  path: string
  // Answers with no credential (sign-in spec 5.9). Only these paths, and no
  // others: `GET /v1/info`, `POST /v1/pair/redeem`, the webhook routes and the
  // health check of the host. The files of the web build are public with no
  // route. The guard reads no credential on such a path.
  public?: boolean
  // Takes a runner credential, and only a runner credential (sign-in spec
  // 5.9): `DELETE /v1/runners/current`, the line path and the two file paths
  // of a runner (`/v1/runner/files/:sha256`). A device credential
  // gets 403 here, as a runner credential does on each other route.
  runnerPath?: boolean
  // Takes a runner credential beside a device credential (sign-in spec 5.9):
  // the automation routes (automations spec 5.14). The handler holds a runner
  // to its own automations.
  acceptsRunner?: boolean
  // Skips the Origin check, for a route that proves itself in another way
  // (the webhook route, by its signature). Host and Content-Type stay.
  exemptOrigin?: boolean
  // Takes the runs token in place of the Origin check, for `tiller reminders`
  // on a machine that is not a trusted peer (TRUSTED_PEERS). Such a peer reaches
  // these routes alone. Never mark an owner control.
  acceptsRunsToken?: boolean
  // Takes a body of any content type, for the upload of a file (interactive
  // session spec 4.3). Only the JSON rule of the guard skips it: the Host and
  // Origin checks stay, and the route reads the body with its own cap.
  acceptsBytes?: boolean
  handler: (context: RouteContext) => Response | Promise<Response>
}

export type Match =
  | { kind: "found"; route: Route; params: Record<string, string> }
  | { kind: "method"; allowed: RouteMethod[] }
  | { kind: "none" }

const stateChanging: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
])

export function changesState(method: string): boolean {
  return stateChanging.has(method)
}

// A thrown HttpError becomes the JSON error body. Anything else becomes a
// generic 500, so no internal text leaves the service.
export class HttpError extends Error {
  readonly status: number
  readonly code: ApiErrorCode
  readonly headers: Record<string, string>

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    headers: Record<string, string> = {},
  ) {
    super(message)
    this.name = "HttpError"
    this.status = status
    this.code = code
    this.headers = headers
  }
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, init)
}

export function errorResponse(error: HttpError): Response {
  const body: ApiError = { error: { code: error.code, message: error.message } }
  return Response.json(body, { status: error.status, headers: error.headers })
}

type Compiled = { route: Route; segments: string[] }

function split(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "")
}

export class Router {
  private readonly routes: Compiled[] = []

  constructor(routes: readonly Route[] = []) {
    for (const route of routes) this.add(route)
  }

  /** Each route, in the order of its add. */
  list(): Route[] {
    return this.routes.map(({ route }) => route)
  }

  add(route: Route): void {
    const segments = split(route.path)
    for (const existing of this.routes) {
      const same =
        existing.route.method === route.method &&
        existing.segments.length === segments.length &&
        existing.segments.every((segment, index) => {
          const other = segments[index] ?? ""
          return segment.startsWith(":")
            ? other.startsWith(":")
            : segment === other
        })
      if (same) {
        throw new Error(`Route ${route.method} ${route.path} is added twice`)
      }
    }
    this.routes.push({ route, segments })
  }

  match(method: string, pathname: string): Match {
    const parts = split(pathname)
    const allowed = new Set<RouteMethod>()
    for (const { route, segments } of this.routes) {
      if (segments.length !== parts.length) continue
      const params: Record<string, string> = {}
      let fits = true
      for (const [index, segment] of segments.entries()) {
        const part = parts[index] ?? ""
        if (segment.startsWith(":")) {
          try {
            params[segment.slice(1)] = decodeURIComponent(part)
          } catch {
            fits = false
            break
          }
        } else if (segment !== part) {
          fits = false
          break
        }
      }
      if (!fits) continue
      if (route.method === method) return { kind: "found", route, params }
      // A health monitor may send HEAD to a public read, such as /v1/info.
      // The server sends no body for HEAD.
      if (
        method === "HEAD" &&
        route.method === "GET" &&
        route.public === true
      ) {
        return { kind: "found", route, params }
      }
      allowed.add(route.method)
    }
    return allowed.size > 0
      ? { kind: "method", allowed: [...allowed] }
      : { kind: "none" }
  }
}
