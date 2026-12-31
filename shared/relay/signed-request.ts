// The signature of a request to the relay. It covers the relay, the method, the
// path, the body, the time and an id that works one time. So a
// changed request does nothing. A copy does nothing too, with one exception for
// a push: docs/relay.md has it.
//
// The address of a machine is a hash of its public key. So the relay knows the
// owner of an address with no list, and nobody can take the address of another
// machine.
import { fromBase64url, toBase64url } from "./base64url"

const VERSION = "tiller-relay-1"
const SCHEME = "Tiller"

/** How far the clocks of the relay and of a runner can differ. */
export const RELAY_CLOCK_MS = 5 * 60 * 1000

export type RelayCall = {
  /** The host of the relay, with its port. */
  host: string
  method: string
  path: string
  body: string
}

export type SignedBy = {
  /** The public key, 32 bytes in base64url. */
  key: string
  /** The time of the runner, in ms. */
  time: number
  /** Works one time. */
  id: string
  signature: string
}

async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
}

const utf8 = (text: string) => new TextEncoder().encode(text)

/** The address of the machine with this public key: 22 letters. */
export async function machineOf(key: string): Promise<string> {
  return toBase64url((await hash(fromBase64url(key))).slice(0, 16))
}

/** The name of a push token at the relay: 11 letters. */
export async function slotOf(token: string): Promise<string> {
  return toBase64url((await hash(utf8(token))).slice(0, 8))
}

async function signedText(
  { body, host, method, path }: RelayCall,
  { id, time }: { id: string; time: number },
) {
  const sum = toBase64url(await hash(utf8(body)))
  return utf8([VERSION, host, method, path, time, id, sum].join("\n"))
}

/** The value of the `authorization` header. `privateKey` is an Ed25519 key. */
export async function signCall(
  call: RelayCall,
  by: { key: string; privateKey: CryptoKey; time: number },
): Promise<string> {
  const id = toBase64url(crypto.getRandomValues(new Uint8Array(16)))
  const signature = await crypto.subtle.sign(
    "Ed25519",
    by.privateKey,
    await signedText(call, { id, time: by.time }),
  )
  return `${SCHEME} ${by.key}.${by.time}.${id}.${toBase64url(new Uint8Array(signature))}`
}

const SIGNED =
  /^Tiller (?<key>[\w-]{43})\.(?<time>\d{13})\.(?<id>[\w-]{22})\.(?<signature>[\w-]{86})$/

/** Reads the header, and proves nothing. */
export function readSigned(header: string | null): SignedBy | null {
  const { id, key, signature, time } = SIGNED.exec(header ?? "")?.groups ?? {}
  if (!id || !key || !signature || !time) return null
  return { id, key, signature, time: Number(time) }
}

export async function isSigned(
  call: RelayCall,
  by: SignedBy,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      fromBase64url(by.key),
      "Ed25519",
      false,
      ["verify"],
    )
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      fromBase64url(by.signature),
      await signedText(call, by),
    )
  } catch {
    // Not a key.
    return false
  }
}
