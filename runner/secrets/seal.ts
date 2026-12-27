// The seal of a secret answer (secret prompt spec 5.4). The runner makes one
// key pair for each secret card. The public key goes on the `secret.request`
// event, and the private key stays in the memory of the runner process: no
// file and no row holds it. The app seals the values to the public key with
// HPKE base mode (RFC 9180), DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and
// AES-256-GCM. The associated data is the thread id, a line break and the
// request id, so an answer sealed for one card opens for no other.
//
// `@hpke/core` runs on the Web Cryptography API. Measured in Bun 1.4.5 on
// 2026-12-26: a key pair, a seal and an open take about 8ms.

import {
  Aes256Gcm,
  CipherSuite,
  DhkemP256HkdfSha256,
  HkdfSha256,
} from "@hpke/core"

/** The HPKE `info` of each seal. A new form of the message gets v2. */
export const SECRET_INFO = "tiller secret v1"

/** The message pads to a multiple of this many bytes. */
export const SECRET_PAD = 256

const encoder = new TextEncoder()

function suite(): CipherSuite {
  return new CipherSuite({
    kem: new DhkemP256HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes256Gcm(),
  })
}

/** The associated data of a seal: the thread, a line break, the request. */
export function secretAad(thread: string, request: string): Uint8Array {
  return encoder.encode(`${thread}\n${request}`)
}

function toBase64url(bytes: ArrayBuffer | Uint8Array): string {
  return Buffer.from(
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
  ).toString("base64url")
}

/** The bytes of a base64url text, or null for one that is not. */
function fromBase64url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null
  return new Uint8Array(Buffer.from(text, "base64url"))
}

/** Copies bytes into an `ArrayBuffer` of their own, as `@hpke/core` takes. */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/** The key pair of one secret card. */
export type SecretKey = {
  /** The public key, base64url, for the event. */
  readonly publicKey: string
  /**
   * Opens a sealed answer with the private key. It gives the plain bytes,
   * or null when the answer does not open: a wrong key, a wrong card, or a
   * text that is not base64url.
   */
  open(
    sealed: { enc: string; sealed: string },
    aad: Uint8Array,
  ): Promise<Uint8Array | null>
}

/** Makes the key pair of one secret card. */
export async function makeSecretKey(): Promise<SecretKey> {
  const own = suite()
  const pair = await own.kem.generateKeyPair()
  const publicKey = toBase64url(
    await own.kem.serializePublicKey(pair.publicKey),
  )
  return {
    publicKey,
    async open(answer, aad) {
      const enc = fromBase64url(answer.enc)
      const sealed = fromBase64url(answer.sealed)
      if (enc === null || sealed === null) return null
      try {
        const recipient = await own.createRecipientContext({
          recipientKey: pair.privateKey,
          enc: bufferOf(enc),
          info: bufferOf(encoder.encode(SECRET_INFO)),
        })
        const plain = await recipient.open(bufferOf(sealed), bufferOf(aad))
        return new Uint8Array(plain)
      } catch {
        return null
      }
    },
  }
}

/**
 * The message of a sealed answer: the JSON `{ "values": { ... } }`, with
 * spaces added up to the next multiple of `SECRET_PAD` bytes, so the length
 * of the sealed text does not give the length of a short value.
 */
export function secretMessage(values: Record<string, string>): Uint8Array {
  const json = encoder.encode(JSON.stringify({ values }))
  const length = Math.ceil(json.length / SECRET_PAD) * SECRET_PAD
  const padded = new Uint8Array(Math.max(length, SECRET_PAD)).fill(0x20)
  padded.set(json)
  return padded
}

/**
 * Seals the values of a card to its public key, as the app does. The card
 * of issue 02 seals with the same steps in the page.
 */
export async function sealSecret(
  publicKey: string,
  aad: Uint8Array,
  values: Record<string, string>,
): Promise<{ enc: string; sealed: string }> {
  const own = suite()
  const key = fromBase64url(publicKey)
  if (key === null) throw new Error("The public key is not base64url.")
  const sender = await own.createSenderContext({
    recipientPublicKey: await own.kem.deserializePublicKey(bufferOf(key)),
    info: bufferOf(encoder.encode(SECRET_INFO)),
  })
  const sealed = await sender.seal(
    bufferOf(secretMessage(values)),
    bufferOf(aad),
  )
  return { enc: toBase64url(sender.enc), sealed: toBase64url(sealed) }
}
