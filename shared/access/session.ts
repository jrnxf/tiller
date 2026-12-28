// How a request carries the credential of a device (sign-in spec 5.5): a
// browser in an `HttpOnly` cookie, each other client as a bearer. The hub
// and the door of the runner read both the same way.

/** The cookie of a browser that holds its device credential. */
export const SESSION_COOKIE = "__Host-tiller_session"

/**
 * 400 days, the cap of Chromium. The server, not the cookie, decides when the
 * credential ends (sign-in spec 5.2).
 */
export const SESSION_MAX_AGE_S = 34_560_000

// The attributes of sign-in spec 5.5, and no others. `__Host-` needs
// `Secure`, `Path=/` and no `Domain`, so no other host of the domain can set
// it. `Strict`: a page of another site sends it with no request at all.
const cookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Strict"

/** The `Set-Cookie` value that gives a browser its credential. */
export function sessionCookie(credential: string): string {
  return `${SESSION_COOKIE}=${credential}; ${cookieAttributes}; Max-Age=${SESSION_MAX_AGE_S}`
}

/** The `Set-Cookie` value that clears the credential of a browser. */
export const clearedSessionCookie = `${SESSION_COOKIE}=; ${cookieAttributes}; Max-Age=0`

/** The credential in the session cookie of a request, or null for none. */
export function sessionOf(request: Request): string | null {
  const header = request.headers.get("cookie")
  if (header === null) return null
  const value = new Bun.CookieMap(header).get(SESSION_COOKIE)
  return value === null || value === "" ? null : value
}

/**
 * The token of an `Authorization: Bearer` header, or null for no header and
 * for another scheme.
 */
export function bearerOf(header: string | null): string | null {
  const match = header === null ? null : /^bearer(?: +(.*))?$/i.exec(header)
  return match ? (match[1] ?? "") : null
}

/** Whether a `Content-Type` is JSON. A cross-site form cannot send it. */
export function isJson(contentType: string | null): boolean {
  if (contentType === null) return false
  const type = contentType.split(";")[0]?.trim().toLowerCase()
  return type === "application/json"
}
