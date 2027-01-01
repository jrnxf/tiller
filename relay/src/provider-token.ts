// The provider token of Apple: a JWT that the push key signs. Apple refuses a
// token older than 60m, and a new one more than each 20m. The Worker runs in
// many copies that know nothing of each other. So the time in the token goes in
// steps, and the signature has no random part: each copy makes the same token,
// and no store is necessary.
import { p256 } from "@noble/curves/nist.js"

import { fromBase64url, toBase64url } from "../../shared/relay/base64url"

import type { Env } from "./env"

const STEP_MS = 30 * 60 * 1000

const utf8 = (text: string) => new TextEncoder().encode(text)
const part = (value: object) => toBase64url(utf8(JSON.stringify(value)))

/** The secret number of the key. WebCrypto signs with a random part. */
async function secretOf(pem: string): Promise<Uint8Array> {
  const der = fromBase64url(pem.replaceAll(/-----[^-]+-----|\s/g, ""))
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  )
  const { d } = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey
  if (d === undefined) throw new Error("The push key has no secret part.")
  return fromBase64url(d)
}

let made: { text: string; token: string } | null = null

/** Null when the relay has no push key, or not a good one. */
export async function providerToken(env: Env): Promise<string | null> {
  const { APPLE_KEY, APPLE_KEY_ID, APPLE_TEAM_ID } = env
  if (!APPLE_KEY || !APPLE_KEY_ID || !APPLE_TEAM_ID) return null
  const step = Math.floor(Date.now() / STEP_MS) * STEP_MS
  const text = `${part({ alg: "ES256", kid: APPLE_KEY_ID.trim() })}.${part({ iss: APPLE_TEAM_ID.trim(), iat: step / 1000 })}`
  // A new secret starts new copies of the Worker, so the key is the same one.
  if (made?.text === text) return made.token
  try {
    const signature = p256.sign(utf8(text), await secretOf(APPLE_KEY))
    made = { text, token: `${text}.${toBase64url(signature)}` }
    return made.token
  } catch {
    return null
  }
}
