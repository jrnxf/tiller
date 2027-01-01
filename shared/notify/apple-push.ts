// The alert of the phone app. Apple carries it, and Apple must not read it: the
// title, the text and the ids are in a box that only the phone opens. The part
// that Apple reads says "A thread needs you" and nothing more.
//
// The box is AES-256-GCM. Its bytes are the iv (12), the ciphertext and the tag
// (16), in base64url with no padding. The additional data is the `id` of the
// send, so a box works only in its own alert. apple-push.fixture.json holds one
// box with its key: the phone app tests its own code with that file.
import { createCipheriv, randomBytes } from "node:crypto"

import { cut, size } from "./bytes"

import type { AppleBox } from "./alert-text"

/** Apple takes at most this many bytes for the whole payload. */
export const APPLE_PAYLOAD_BYTES = 4096

/** The most bytes of a title and of the line below it. A command that fits has room. */
const LINE_BYTES = 256

const IV_BYTES = 12
const TAG_BYTES = 16

/** Encrypts a text for the phone that made the key. */
export function sealBox(
  text: string,
  { key, id, iv }: { key: string; id: string; iv?: Uint8Array },
): string {
  const start = iv ?? randomBytes(IV_BYTES)
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64url"),
    start,
  )
  cipher.setAAD(Buffer.from(id))
  const inside = [cipher.update(text, "utf8"), cipher.final()]
  return Buffer.concat([start, ...inside, cipher.getAuthTag()]).toString(
    "base64url",
  )
}

/** The JSON payload of an alert, at most `APPLE_PAYLOAD_BYTES` bytes. */
export function buildApplePayload(
  alert: AppleBox,
  send: { id: string; runner: string; key: string; iv?: Uint8Array },
): string {
  const { id, iv, key, runner } = send
  const payload = (box: string) =>
    JSON.stringify({
      aps: {
        alert: { title: "tiller", body: "A thread needs you" },
        "mutable-content": 1,
        // An alert that stays closed has it too: iOS shows the words that the
        // app gave this category when the owner hides the previews.
        category: "thread",
        sound: "default",
      },
      runner,
      id,
      box,
    })
  const box = {
    ...alert,
    title: cut(alert.title, LINE_BYTES),
    subtitle: cut(alert.subtitle, LINE_BYTES),
  }
  // Four characters of base64url hold three bytes.
  const room = Math.floor(((APPLE_PAYLOAD_BYTES - size(payload(""))) * 3) / 4)
  const rest = size(JSON.stringify({ ...box, body: "" }))
  const body = cut(alert.body, room - IV_BYTES - TAG_BYTES - rest)
  // No Approve stands next to a cut command.
  const answerable = alert.answerable && body === alert.body
  const text = JSON.stringify({ ...box, body, answerable })
  return payload(sealBox(text, { key, id, iv }))
}
