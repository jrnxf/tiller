// A paired device or runner for a test of the routes of the hub (sign-in spec
// 5.9). It pairs through the code of platform/access, as the sign-in page
// does, so a test request carries what a browser or a runner sends.
//
// resetDb empties the access tables too: sign in again after each reset.

import { createPairing, redeemPairing } from "@/platform/access/pairing"
import { SESSION_COOKIE } from "@/platform/http/guards"
import { createRedeemLimiter } from "@/shared/access/pairing"

import type { Db } from "@/platform/db/pool"

export type SignedIn = {
  /** The id of the credential, as a handler gets it. */
  id: string
  secret: string
  /** The `Cookie` header of a browser that holds the credential. */
  cookie: string
  /** The `Authorization` header of the Mac app or of a runner. */
  authorization: string
}

/** Pairs a device, or a runner with this id, and returns its credential. */
export async function signIn(
  db: Db,
  as: { runner: string } | "device" = "device",
): Promise<SignedIn> {
  const kind = as === "device" ? "device" : "runner"
  const { code } = await createPairing(db, { kind, createdBy: null })
  const result = await redeemPairing(
    db,
    createRedeemLimiter(),
    as === "device"
      ? { code, kind: "device", client: "browser", name: "Test browser" }
      : { code, kind: "runner", runner: { id: as.runner, name: "Test Mac" } },
  )
  if (!result.ok) throw new Error(`The test pairing failed: ${result.error}`)
  const { id, secret } = result.credential
  return {
    id,
    secret,
    cookie: `${SESSION_COOKIE}=${secret}`,
    authorization: `Bearer ${secret}`,
  }
}

/**
 * A fetch that sends each request as a browser that holds this credential:
 * with its cookie, unless the request sets its own. The Origin check of a
 * state change still applies, as for a browser.
 */
export function fetchAs(
  credential: Pick<SignedIn, "cookie">,
): (
  input: string | URL | Request,
  init?: BunFetchRequestInit,
) => Promise<Response> {
  return (input, init = {}) => {
    const headers = new Headers(init.headers)
    if (!headers.has("cookie")) headers.set("cookie", credential.cookie)
    return fetch(input, { ...init, headers })
  }
}
