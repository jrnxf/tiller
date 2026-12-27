import { ACCESS_REFUSAL } from "@jrnxf/tiller/chat/protocol"

import { changesState, HttpError, type Route } from "./router"

import type { CheckedCredential } from "../access/credential"
import type { Config } from "../config"

export type GuardPolicy = {
  // Lowercase `host[:port]` values that a Host header may carry.
  hosts: ReadonlySet<string>
  // Origins that a state-changing request may carry.
  origins: ReadonlySet<string>
  // The peer addresses that may call the service, each with its proof (the
  // outer wall of sign-in spec 5.1). Undefined: every peer is trusted.
  // Loopback is always trusted.
  trustedPeers?: ReadonlySet<string>
}

// Spec 5.13 names the configured origin. For local use we also allow the
// loopback names and the listen host on the port that is really bound, so the
// service works at http://127.0.0.1:<port> with no proxy. The port must match,
// so another local service cannot borrow the check. The Host check blocks DNS
// rebinding. The Origin check blocks a page on another origin.
// A browser sends an IPv6 literal in brackets: `[fd00::5]:3000`.
function bracketed(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
}

// The cap on a declared Content-Length for each route but the upload of a
// file, before the route reads the body. Bun.serve takes the upload
// (MAX_UPLOAD_REQUEST_BYTES), so the other routes keep the old cap of the
// server here. A body with no Content-Length passes this check, so each route
// caps the bytes it reads itself (interactive session spec 8).
const MAX_OTHER_BODY_BYTES = 1024 * 1024

export function guardPolicy(config: Config, boundPort: number): GuardPolicy {
  const publicUrl = new URL(config.publicOrigin)
  const local = new Set<string>()
  for (const name of new Set([
    "localhost",
    "127.0.0.1",
    "[::1]",
    bracketed(config.listenHost.toLowerCase()),
  ])) {
    // A wildcard bind address is not a name a browser sends.
    if (name === "0.0.0.0" || name === "::" || name === "[::]") continue
    local.add(`${name}:${boundPort}`)
  }
  return {
    hosts: new Set([publicUrl.host, ...local]),
    origins: new Set([
      config.publicOrigin,
      ...[...local].map((host) => `http://${host}`),
    ]),
    trustedPeers:
      config.trustedPeers === undefined
        ? undefined
        : new Set([
            ...config.trustedPeers,
            config.listenHost.replace(/^\[(.*)\]$/, "$1").toLowerCase(),
          ]),
  }
}

// The address of a peer as one form: lowercase, and an IPv4 address that a
// dual-stack socket gives as `::ffff:10.0.0.5` in its plain form.
function plainAddress(address: string): string {
  const lower = address.toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
  return mapped?.[1] ?? lower
}

function isLoopback(address: string): boolean {
  return address === "::1" || /^127\.\d+\.\d+\.\d+$/.test(address)
}

// True when the peer may call the service, with its proof: the service trusts
// every peer, or this one is loopback or on the list. A request with no peer
// address is not trusted.
export function isTrustedPeer(
  policy: Pick<GuardPolicy, "trustedPeers">,
  peer: string | null,
): boolean {
  if (policy.trustedPeers === undefined) return true
  if (peer === null) return false
  const address = plainAddress(peer)
  return isLoopback(address) || policy.trustedPeers.has(address)
}

// The token of an `Authorization: Bearer` header, or null for no header and
// for another scheme.
function bearerOf(header: string | null): string | null {
  const match = header === null ? null : /^bearer(?: +(.*))?$/i.exec(header)
  return match ? (match[1] ?? "") : null
}

function isJson(contentType: string | null): boolean {
  if (contentType === null) return false
  const type = contentType.split(";")[0]?.trim().toLowerCase()
  return type === "application/json"
}

/** The cookie of a browser that holds its device credential (sign-in spec 5.5). */
export const SESSION_COOKIE = "__Host-tiller_session"

/** The credential in the session cookie of a request, or null for none. */
export function sessionOf(request: Request): string | null {
  const header = request.headers.get("cookie")
  if (header === null) return null
  const value = new Bun.CookieMap(header).get(SESSION_COOKIE)
  return value === null || value === "" ? null : value
}

/**
 * Checks the secret of a credential, through `checkCredential` of
 * platform/access. Null for an unknown, malformed or expired one.
 */
export type CredentialCheck = (
  secret: string,
) => Promise<CheckedCredential | null>

/** How a request proved who sent it (sign-in spec 5.9, step 3). */
export type Proof =
  | { kind: "public" }
  | {
      kind: "credential"
      credential: CheckedCredential
      by: "cookie" | "bearer"
    }

export type GuardResult =
  | { ok: true; proof: Proof }
  | { ok: false; error: HttpError }

/** The marks of a route that the guard reads. */
export type RouteMarks = Pick<
  Route,
  "public" | "runnerPath" | "acceptsRunner" | "exemptOrigin" | "acceptsBytes"
>

const signinRequired = (message: string) =>
  new HttpError(401, ACCESS_REFUSAL.signinRequired, message, {
    "WWW-Authenticate": "Bearer",
  })

// The proof of a checked credential on this route. A runner credential holds
// the runner paths and the paths that take it beside a device (the
// automations), and nothing else. A device credential holds each route but
// the runner paths (sign-in rule 5).
function credentialProof(
  checked: CheckedCredential | null,
  route: RouteMarks | null,
  by: "cookie" | "bearer",
): Proof | HttpError {
  if (checked === null) {
    return signinRequired("This credential is not valid. Sign in again.")
  }
  const fits =
    checked.kind === "runner"
      ? route?.runnerPath === true || route?.acceptsRunner === true
      : route?.runnerPath !== true
  if (!fits) {
    return new HttpError(
      403,
      ACCESS_REFUSAL.credentialKind,
      checked.kind === "runner"
        ? "A runner credential holds the line, the files and the automations of its runner, and nothing else."
        : "This path takes a runner credential.",
    )
  }
  return { kind: "credential", credential: checked, by }
}

// Step 3 of sign-in spec 5.9: a public path, a device credential, or a runner
// credential on a runner path.
async function proofOf(
  route: RouteMarks | null,
  bearer: string | null,
  session: string | null,
  credentials: CredentialCheck,
): Promise<Proof | HttpError> {
  // A public path reads no credential, so a file of the web build costs no
  // database read.
  if (route?.public === true) return { kind: "public" }
  if (bearer !== null) {
    return credentialProof(await credentials(bearer), route, "bearer")
  }
  if (session === null) return signinRequired("Sign in to use this hub.")
  const checked = await credentials(session)
  // A runner sends its credential as a bearer, never as the cookie of a
  // browser. A runner credential in the cookie is a copied secret, so no route
  // takes it, a runner path neither.
  if (checked?.kind === "runner") {
    return new HttpError(
      403,
      ACCESS_REFUSAL.credentialKind,
      "A runner credential is sent only as a bearer, never in the session cookie.",
    )
  }
  return credentialProof(checked, route, "cookie")
}

const fail = (error: HttpError): GuardResult => ({ ok: false, error })

// Returns how the request proved itself, or the error to send. The order is
// that of sign-in spec 5.9. `route` is null when no route matched: such a
// request gets the strict checks, and the server passes the public mark for a
// read of a file of the web build. `peer` is the address of the connection,
// from the server, never from a header. The proof runs on each peer,
// loopback too: the reverse proxy connects from loopback for each browser.
export async function checkRequest(
  request: Request,
  policy: GuardPolicy,
  route: RouteMarks | null,
  peer: string | null,
  credentials: CredentialCheck,
): Promise<GuardResult> {
  const bearer = bearerOf(request.headers.get("authorization"))
  // 1. The caller rule. A peer that is not trusted reaches no route, so a
  // stolen credential sent from there does not work. It also gets no
  // credential check: the check marks the last use, costs a database read and
  // tells if the secret is valid. The Host and Origin checks cannot stop such
  // a peer: it can send the listen address of the service in both.
  if (!isTrustedPeer(policy, peer)) {
    return fail(
      new HttpError(403, "forbidden", "This address may not call the service."),
    )
  }
  // 2. The Host check.
  const host = request.headers.get("host")?.toLowerCase()
  if (host === undefined || !policy.hosts.has(host)) {
    return fail(new HttpError(403, "forbidden", "This Host is not allowed."))
  }
  // 3. The proof.
  const session = sessionOf(request)
  const proof = await proofOf(route, bearer, session, credentials)
  if (proof instanceof HttpError) return fail(proof)
  if (!changesState(request.method)) return { ok: true, proof }

  // 4. The Origin check, on a request that carries the cookie. A request with
  // a bearer skips it: a page of another site cannot set that header.
  if (route?.exemptOrigin !== true && bearer === null && session !== null) {
    const origin = request.headers.get("origin")
    if (origin === null || !policy.origins.has(origin)) {
      return fail(
        new HttpError(403, "forbidden", "This Origin is not allowed."),
      )
    }
  }
  // 5. The size cap and the JSON check.
  if (
    route?.acceptsBytes !== true &&
    Number(request.headers.get("content-length") ?? 0) > MAX_OTHER_BODY_BYTES
  ) {
    return fail(
      new HttpError(
        413,
        "payload_too_large",
        `The body is larger than ${MAX_OTHER_BODY_BYTES} bytes.`,
      ),
    )
  }
  // A body of any other type is how a cross-site form would arrive. A request
  // with no body, such as a cancel, has no type to check. The upload route
  // takes the bytes of a file, so only it skips this rule. The Origin check
  // above stays its first guard (interactive session spec 4.3).
  if (
    request.body !== null &&
    route?.acceptsBytes !== true &&
    !isJson(request.headers.get("content-type"))
  ) {
    return fail(
      new HttpError(
        415,
        "unsupported_media_type",
        "The body must be application/json.",
      ),
    )
  }
  return { ok: true, proof }
}
