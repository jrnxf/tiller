// The production Worker in the local runtime of Cloudflare, with a signed
// request of a runner on one side and a fake Apple on the other.
import { afterEach, expect, test } from "bun:test"
import { verify } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { toBase64url } from "../../shared/relay/base64url"
import {
  machineOf,
  signCall,
  slotOf,
  type RelayCall,
} from "../../shared/relay/signed-request"
import { AppleResponse, startLocalRelay } from "./local-relay"

import type { RelayPush } from "../../shared/relay/contract"

const TOKEN = "ab".repeat(80)
const BOX = "the-closed-box-of-the-runner"

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

type Got = { url: string; headers: Headers; body: string }

async function setup(secrets: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "relay-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const got: Got[] = []
  const apple = { got, reply: () => new AppleResponse(null) }
  const relay = await startLocalRelay({
    folder,
    secrets,
    apple: async (request) => {
      const headers = new Headers([...request.headers])
      got.push({ url: request.url, headers, body: await request.text() })
      return apple.reply()
    },
  })
  cleanups.push(() => relay.stop())
  return { apple, folder, relay }
}

/** A runner, with only the part that signs. */
async function machineAt(url: URL, keys?: CryptoKeyPair) {
  const pair =
    keys ??
    (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]))
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey)
  const key = toBase64url(new Uint8Array(raw))
  const machine = await machineOf(key)
  const slot = await slotOf(TOKEN)

  const sign = (call: Omit<RelayCall, "host">) =>
    signCall(
      { host: url.host, ...call },
      { key, privateKey: pair.privateKey, time: Date.now() },
    )
  const send = (call: Omit<RelayCall, "host">, authorization: string) =>
    fetch(new URL(call.path, url), {
      method: call.method,
      headers: { authorization },
      ...(call.body === "" ? {} : { body: call.body }),
    })
  const ask = async (method: string, path: string, body: string) => {
    const call = { method, path, body }
    const answer = await send(call, await sign(call))
    return { status: answer.status, body: (await answer.json()) as unknown }
  }
  const callOf = (what: Pick<RelayPush, "priority" | "type">) => ({
    method: "POST",
    path: `/m/${machine}/push`,
    body: JSON.stringify({
      ...what,
      slot,
      expiresAt: Date.now() + 60_000,
      id: crypto.randomUUID(),
      payload: JSON.stringify({ aps: {}, box: BOX }),
    } satisfies RelayPush),
  })
  const pushCall = callOf({ type: "alert", priority: 10 })
  const updateCall = callOf({ type: "liveactivity", priority: 5 })
  const claimCall = {
    method: "PUT",
    path: `/m/${machine}`,
    body: JSON.stringify({
      tokens: [{ token: TOKEN, environment: "sandbox" }],
    }),
  }
  return {
    keys: pair,
    address: machine,
    claimCall,
    pushCall,
    sign,
    send,
    claim: () => ask("PUT", claimCall.path, claimCall.body),
    push: () => ask("POST", pushCall.path, pushCall.body),
    update: () => ask("POST", updateCall.path, updateCall.body),
    remove: () => ask("DELETE", claimCall.path, ""),
  }
}

test("a push reaches Apple unchanged, with the topic and the key of the relay, and the relay keeps no text of it", async () => {
  const { apple, folder, relay } = await setup()
  const machine = await machineAt(relay.url)
  expect(await machine.claim()).toEqual({ status: 200, body: {} })
  expect(await machine.push()).toEqual({
    status: 200,
    body: { state: "sent" },
  })

  const [request] = apple.got
  expect(request?.url).toBe(
    `https://api.sandbox.push.apple.com/3/device/${TOKEN}`,
  )
  expect(request?.headers.get("apns-topic")).toBe("co.jrnxf.tiller.phone")
  expect(JSON.parse(request?.body ?? "")).toEqual({ aps: {}, box: BOX })
  const provider = request?.headers.get("authorization")?.slice(7) ?? ""
  const [head, claims, signature] = provider.split(".")
  expect(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: relay.applePublicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature ?? "", "base64url"),
    ),
  ).toBe(true)

  await relay.stop()
  cleanups.pop()
  const files = [...new Bun.Glob("**/*").scanSync({ cwd: folder, dot: true })]
  const kept = await Promise.all(
    files.map((file) => Bun.file(join(folder, file)).text()),
  )
  // The token shows that these are the files of the relay.
  expect(kept.join()).toContain(TOKEN)
  expect(kept.join()).not.toContain(BOX)
  expect(relay.log).toEqual([])
})

test("only the runner of a machine reaches its phone, and each request works one time", async () => {
  const { apple, relay } = await setup()
  const machine = await machineAt(relay.url)
  const stranger = await machineAt(relay.url)
  await machine.claim()
  await stranger.claim()
  const { pushCall } = machine

  const asStranger = await machine.send(pushCall, await stranger.sign(pushCall))
  expect(asStranger.status).toBe(401)
  const signed = await machine.sign(pushCall)
  const changed = { ...pushCall, body: pushCall.body.replace(BOX, "other") }
  expect((await machine.send(changed, signed)).status).toBe(401)
  expect(apple.got).toHaveLength(0)

  expect((await machine.send(pushCall, signed)).status).toBe(200)
  expect((await machine.send(pushCall, signed)).status).toBe(409)
  expect(apple.got).toHaveLength(1)
})

test("a machine over its limit gets the reason, and another machine still sends", async () => {
  const { apple, relay } = await setup()
  const machine = await machineAt(relay.url)
  const other = await machineAt(relay.url)
  await machine.claim()
  await other.claim()
  const answers = await Promise.all(
    Array.from({ length: 61 }, () => machine.push()),
  )
  expect(answers.filter(({ status }) => status === 200)).toHaveLength(60)
  expect(answers.find(({ status }) => status !== 200)).toEqual({
    status: 429,
    body: {
      code: "minute",
      message: "This machine sent too many alerts in a minute.",
      until: expect.any(Number),
    },
  })
  expect((await other.push()).status).toBe(200)
  expect(apple.got).toHaveLength(61)
})

// The bug: a busy day has more updates than the limit, so no alert goes out
// until the next day.
test("the updates of a Live Activity leave a part of the day for alerts", async () => {
  const { relay } = await setup({ PUSHES_A_DAY: "8" })
  const machine = await machineAt(relay.url)
  await machine.claim()
  for (let sent = 0; sent < 6; sent += 1) {
    expect((await machine.update()).status).toBe(200)
  }
  expect((await machine.update()).body).toMatchObject({ code: "day" })
  expect((await machine.push()).status).toBe(200)
  expect((await machine.push()).status).toBe(200)
  expect((await machine.push()).body).toMatchObject({ code: "day" })
})

// The bug: a stranger tries tokens without an end, and Apple stops to trust the
// key that all machines share.
test.each(["BadDeviceToken", "DeviceTokenNotForTopic"])(
  "a machine whose phones Apple never knew (%s) is stopped for the day",
  async (reason) => {
    const { apple, relay } = await setup()
    const machine = await machineAt(relay.url)
    apple.reply = () => AppleResponse.json({ reason }, { status: 400 })
    for (let tries = 0; tries < 3; tries += 1) {
      await machine.claim()
      expect((await machine.push()).status).toBe(200)
    }
    await machine.claim()
    expect((await machine.push()).body).toMatchObject({ code: "bad-tokens" })
    expect(apple.got).toHaveLength(3)
  },
)

test("a phone that Apple does not know, and a machine that turned the relay off, get no more pushes", async () => {
  const { apple, relay } = await setup()
  const machine = await machineAt(relay.url)
  await machine.claim()
  apple.reply = () =>
    AppleResponse.json(
      { reason: "Unregistered", timestamp: 1_760_000_000_000 },
      { status: 410 },
    )
  expect((await machine.push()).body).toEqual({
    state: "gone",
    reason: "Unregistered",
    since: 1_760_000_000_000,
  })
  expect((await machine.push()).body).toMatchObject({ code: "token" })
  expect(apple.got).toHaveLength(1)

  const again = await machine.sign(machine.claimCall)
  expect((await machine.send(machine.claimCall, again)).status).toBe(200)
  expect((await machine.remove()).status).toBe(200)
  expect((await machine.push()).body).toMatchObject({ code: "machine" })
  // A copy of an older request must not bring the phone back.
  expect((await machine.send(machine.claimCall, again)).status).toBe(409)
})

test("each switch of the relay works", async () => {
  const closed = await setup({ NEW_MACHINES: "" })
  const late = await machineAt(closed.relay.url)
  expect((await late.claim()).body).toMatchObject({ code: "closed" })

  const { relay } = await setup({ BLOCKED: `other ${late.address}` })
  const blocked = await machineAt(relay.url, late.keys)
  expect((await blocked.claim()).body).toMatchObject({ code: "blocked" })

  const strict = await setup({ PUSHES_A_DAY: "0" })
  const busy = await machineAt(strict.relay.url)
  await busy.claim()
  expect((await busy.push()).body).toMatchObject({ code: "day" })
})
