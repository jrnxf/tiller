// The sender of the runner with the production relay in the local runtime of
// Cloudflare, and a fake Apple.
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { AppleResponse, startLocalRelay } from "../../relay/test/local-relay"
import { LIVE_TOPIC_SUFFIX } from "../../shared/notify/apple-request"
import { RELAY_APP, RELAY_TOKENS } from "../../shared/relay/contract"
import { openRelay } from "./relay"

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

const tokenOf = (index: number) => index.toString(16).padStart(64, "0")

async function setup(phones: number, secrets: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "runner-relay-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const server = await startLocalRelay({
    folder: join(folder, "relay"),
    secrets,
    apple: async () => new AppleResponse(null),
  })
  cleanups.push(() => server.stop())
  const relay = openRelay({
    folder,
    url: server.url.href,
    tokens: () =>
      Array.from({ length: phones }, (_, index) => ({
        token: tokenOf(index),
        environment: "sandbox" as const,
      })),
  })
  cleanups.push(() => relay.close())
  expect(await relay.turnOn()).toBeNull()
  const send = (phone: number, isUpdate = false) =>
    relay.send({
      environment: "sandbox",
      token: tokenOf(phone),
      topic: isUpdate ? `${RELAY_APP}${LIVE_TOPIC_SUFFIX}` : RELAY_APP,
      type: isUpdate ? "liveactivity" : "alert",
      priority: isUpdate ? 5 : 10,
      expiresAt: Date.now() + 60_000,
      id: crypto.randomUUID(),
      payload: "{}",
    })
  return { relay, send }
}

// Bug: my agents work all day, the counts on the Lock Screen use up the limit
// of the relay, and I get no alert until the next day.
test("an alert goes out after the updates of the Lock Screen reach their limit", async () => {
  const { relay, send } = await setup(1, { PUSHES_A_DAY: "8" })
  for (let sent = 0; sent < 6; sent += 1) {
    expect(await send(0, true)).toEqual({ state: "sent" })
  }
  expect((await send(0, true)).state).toBe("failed")
  expect(await send(0)).toEqual({ state: "sent" })
  expect(relay.state()?.fault).toMatchObject({ alertsGoOut: true })
  expect(await send(0)).toEqual({ state: "sent" })
  // The whole limit is over now.
  expect((await send(0)).state).toBe("failed")
  expect(relay.state()?.fault).toMatchObject({ alertsGoOut: false })
})

// Bug: I have more phones than the relay takes, and Settings says that no alert
// goes out, while each other phone gets its own.
test("a phone that the relay has no room for is no fault of the others", async () => {
  const { relay, send } = await setup(RELAY_TOKENS + 1)
  expect(await send(RELAY_TOKENS)).toMatchObject({
    state: "failed",
    again: false,
  })
  expect(relay.state()?.fault).toBeNull()
  expect(await send(0)).toEqual({ state: "sent" })
})
