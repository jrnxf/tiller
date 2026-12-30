import { expect, test } from "bun:test"

import { deviceRedeemSchema, deviceRowSchema, doorPatchSchema } from "./access"

// A secret that a runner puts in a row of the device list by mistake must stay
// out of the state of the app. The parse is a second wall only: the real
// guard is what the runner sends.
const secrets = {
  credential: "agd_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3JldA",
  digest: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  code: "K7M29QXAP4TB",
}

test("a device list row passes a credential field through to the app", () => {
  const row = {
    id: "0b9f5c1e-8c0e-4f43-9a51-3f1f1d6c2a10",
    name: "Safari on iPhone",
    client: "browser",
    createdAt: 1_766_400_000_000,
    lastUsedAt: null,
    lastAddress: "192.0.2.10",
    expired: false,
    current: true,
  }
  expect(deviceRowSchema.parse({ ...row, ...secrets })).toEqual(row)
})

// Bug: a device pairs with a name that rewrites other rows of the list in a
// terminal, or that looks like the name of another device.
test("a device pairs with an escape sequence in its name", () => {
  const redeem = { code: "K7M29QXAP4TB", kind: "device", client: "browser" }
  for (const name of [
    "Safari on iPhone",
    "iPad \u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
  ]) {
    expect(deviceRedeemSchema.safeParse({ ...redeem, name }).success).toBe(true)
  }
  for (const name of [
    "Mac\u001b[1A\u001b[2K",
    "Mac\rPixel",
    "Mac\u0007",
    "Mac\u202Eenohp",
    "\u200B",
    "Mac\u2028Pixel",
  ]) {
    expect(deviceRedeemSchema.safeParse({ ...redeem, name }).success).toBe(
      false,
    )
  }
})

// http carries the credential in the clear, so only a host that names this
// computer may use it: localhost, 127.0.0.0/8 or [::1].
test("the door takes a public origin that is not https", () => {
  for (const origin of [
    "https://tiller.example.com",
    "http://127.0.0.1:3000",
    "http://127.10.20.30",
    "http://[::1]:3000",
    "http://localhost:3000",
    "http://LOCALHOST:3000",
  ]) {
    expect(doorPatchSchema.safeParse({ origin }).success).toBe(true)
  }
  for (const origin of [
    "http://tiller.example.com",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "http://localhost@evil.example",
    "http://127.0.0.1@evil.example",
    "http://localhost.",
    "http://128.0.0.1",
    "http://[::ffff:127.0.0.1]",
    "javascript:alert(1)",
    "ftp://127.0.0.1",
    "https://user:secret@tiller.example.com",
    "not a url",
    "",
  ]) {
    expect(doorPatchSchema.safeParse({ origin }).success).toBe(false)
  }
})
