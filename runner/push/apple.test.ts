// The alerts and the Live Activity of the phone app (phone app spec 5.5, 5.6): a real runner with its
// socket and its door, a phone that pairs, and a local HTTP/2 server in the
// place of Apple. The push key is a throwaway one.
import {
  appleKeyStateSchema,
  PROTOCOL_VERSION,
  pushStateSchema,
  runnerCountsSchema,
  runnerPairingSchema,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, spyOn, test } from "bun:test"
import {
  createDecipheriv,
  generateKeyPairSync,
  randomBytes,
  verify,
} from "node:crypto"
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import {
  connect,
  createServer,
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from "node:http2"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startLocalRelay, AppleResponse } from "../../relay/test/local-relay"
import { RELAY_APP } from "../../shared/relay/contract"
import { startRunner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeStep } from "../drivers/fake"
import { startServer } from "../server/server"
import { APPLE_KEY_FILE } from "./apple-key"
import { RELAY_FILE } from "./relay"

import type { AppleBox } from "../../shared/notify/alert-text"
import type { LiveTimes } from "./live"

const ORIGIN = "https://tiller.example.com"
const TOPIC = "com.example.tiller.phone"
const TOKEN = "ab".repeat(80)
const DAY = 24 * 60 * 60

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(5)
  }
}

type Got = { headers: IncomingHttpHeaders; body: string }
type Reply = { status: number; body?: object }

/** The server in the place of Apple. `reply` is its answer from now on. */
async function startApple() {
  const got: Got[] = []
  const sessions: ServerHttp2Session[] = []
  const closing = new Set<unknown>()
  /** The key id of the first request of each connection. */
  const keyIds = new Map<unknown, string>()
  const apple = {
    got,
    sessions,
    reply: { status: 200 } as Reply,
    /** Each answer waits for it. */
    gate: Promise.resolve(),
    host: "",
    /** Closes the connection, with `lastStream` as the last request it took. */
    hangUp(lastStream: number) {
      const session = sessions.at(-1)
      closing.add(session)
      session?.goaway(0, lastStream)
      session?.close()
    },
  }
  const server = createServer()
  server.on("session", (session) => sessions.push(session))
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    // Apple works on no request that comes after its GOAWAY.
    if (stream.session !== undefined && closing.has(stream.session)) return
    let body = ""
    stream.setEncoding("utf8")
    stream.on("data", (text: string) => (body += text))
    stream.on("end", async () => {
      got.push({ headers, body })
      await apple.gate
      if (stream.destroyed) return
      const token = headers.authorization?.replace("bearer ", "") ?? ""
      const { kid } = JSON.parse(
        Buffer.from(token.split(".")[0] ?? "", "base64url").toString(),
      ) as { kid: string }
      const first = keyIds.get(stream.session) ?? kid
      keyIds.set(stream.session, first)
      // Apple takes a second key on a new connection only.
      const { body: answer, status } =
        first === kid
          ? apple.reply
          : { status: 403, body: { reason: "UnrelatedKeyIdInToken" } }
      stream.respond({ ":status": status })
      stream.end(answer === undefined ? "" : JSON.stringify(answer))
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  cleanups.push(() => {
    for (const session of sessions) session.destroy()
    server.close()
  })
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("The server has no port.")
  }
  apple.host = `http://127.0.0.1:${address.port}`
  return apple
}

function freePort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  })
  const { port } = probe
  void probe.stop(true)
  if (port === undefined) throw new Error("No free port.")
  return port
}

/** The text of a thread that works until `rest`, and asks nothing. */
const WORK = "work on secret-branch"

/**
 * The production relay, in front of the server in the place of Apple. The
 * front can take it away, or put an empty one in its place.
 */
async function startRelay(appleHost: string) {
  const relays: Awaited<ReturnType<typeof startLocalRelay>>[] = []
  const front = { url: "", isDown: false, relays, fresh }
  async function fresh() {
    const folder = mkdtempSync(join(tmpdir(), "relay-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    const relay = await startLocalRelay({
      folder,
      async apple(request) {
        const { host, pathname } = new URL(request.url)
        if (host !== "api.sandbox.push.apple.com") throw new Error(host)
        const session = connect(appleHost)
        const stream = session.request({
          ":method": "POST",
          ":path": pathname,
          ...Object.fromEntries(
            [...request.headers].filter(([name]) =>
              /^(?:apns-|authorization$)/.test(name),
            ),
          ),
        })
        stream.end(await request.text())
        const got = Promise.withResolvers<number>()
        stream.on("response", (headers) =>
          got.resolve(Number(headers[":status"])),
        )
        const body = await Array.fromAsync(stream)
        session.close()
        return new AppleResponse(Buffer.concat(body), {
          status: await got.promise,
        })
      },
    })
    cleanups.push(() => relay.stop())
    relays.push(relay)
  }
  await fresh()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const relay = relays.at(-1)
      if (front.isDown || relay === undefined) {
        return new Response("Bad gateway", { status: 502 })
      }
      const { pathname } = new URL(request.url)
      return fetch(new URL(pathname, relay.url), {
        method: request.method,
        headers: request.headers,
        body: await request.text(),
        decompress: false,
      })
    },
  })
  cleanups.push(() => server.stop(true))
  front.url = `http://127.0.0.1:${server.port}`
  return front
}

/**
 * A runner with a push key and one phone. A thread asks to run its text. With
 * `withRelay` it has no key, and the relay is there and off.
 */
async function setup(
  liveTimes?: Partial<LiveTimes>,
  retryMs: readonly number[] = [10],
  withRelay = false,
) {
  const time = { ahead: 0 }
  const apple = await startApple()
  const relay = withRelay ? await startRelay(apple.host) : null
  const topic = withRelay ? RELAY_APP : TOPIC
  const folder = mkdtempSync(join(tmpdir(), "runner-apple-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: ({ text }) => {
          const step: FakeStep =
            text === WORK
              ? { kind: "hold" }
              : {
                  kind: "approval",
                  request: {
                    step: null,
                    toolName: "Bash",
                    toolUseId: "use-1",
                    input: { command: text },
                    reason: null,
                    question: "Claude wants to use Bash.",
                    effect: "",
                    fields: [{ label: "Command", value: text }],
                    body: null,
                    calls: 1,
                  },
                }
          return {
            steps: [step],
            result: { ...stoppedResult, status: "success", subtype: "success" },
          }
        },
      }),
    keepAwake: { setTurns() {}, stop() {} },
  })
  const start = () =>
    startServer({
      folder,
      core,
      name: "test mac",
      push: {
        retryMs,
        now: () => Date.now() + time.ahead,
        liveTimes,
        appleHosts: { sandbox: apple.host, production: "http://127.0.0.1:1" },
        ...(relay === null ? {} : { relay: { url: relay.url, lookMs: 50 } }),
      },
    })
  let server = start()
  await core.ready
  cleanups.push(async () => {
    await server.stop()
    await core.stop()
  })

  const headers = {
    "Protocol-Version": String(PROTOCOL_VERSION),
    "content-type": "application/json",
  }
  const socket = (method: string, path: string, body?: unknown) =>
    fetch(`http://runner${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
      unix: server.path,
    } as RequestInit)
  const port = freePort()
  await socket("PATCH", "/v1/door", { on: true, port, origin: ORIGIN })

  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const pem = String(pair.privateKey.export({ type: "pkcs8", format: "pem" }))
  const addKey = (keyId: string) =>
    socket("PUT", "/v1/push/apple-key", {
      key: pem,
      keyId,
      teamId: "TEAM567890",
    })
  const added = withRelay ? null : await addKey("ABCDE12345")
  if (added !== null) expect(added.status).toBe(200)

  const call = (
    method: string,
    path: string,
    body?: unknown,
    credential: Record<string, string> = {},
  ) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...headers,
        host: "tiller.example.com",
        origin: ORIGIN,
        ...credential,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  /** Pairs a phone. Gives its id, and its calls at the door. */
  const pairPhone = async () => {
    const known = new Set(core.access.devices().map((row) => row.id))
    const made = await socket("POST", "/v1/pairings", {})
    const { code } = runnerPairingSchema.parse(await made.json())
    const paired = await call("POST", "/v1/pair/redeem", {
      code,
      kind: "device",
      client: "browser",
      name: "phone",
    })
    const cookie = paired.headers.get("set-cookie")?.split(";")[0] ?? ""
    const id = core.access.devices().find((row) => !known.has(row.id))?.id ?? ""
    return {
      id,
      counts: () => call("GET", "/v1/counts", undefined, { cookie }),
      push: async (method: string, body?: unknown, path = "") =>
        pushStateSchema.parse(
          await (
            await call(method, `/v1/push${path}`, body, { cookie })
          ).json(),
        ),
    }
  }
  const phone = await pairPhone()
  const { push } = phone
  const boxKey = randomBytes(32).toString("base64url")
  const subscribe = () =>
    push("PUT", {
      kind: "apple",
      token: TOKEN,
      environment: "sandbox",
      topic,
      key: boxKey,
    })
  expect((await subscribe()).apple).toEqual({
    ready: !withRelay,
    subscription: { threadEnds: false },
  })

  /** Starts a thread that asks to run `command`, and gives its id. */
  const ask = async (command: string) => {
    const thread = crypto.randomUUID()
    await core.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner: "mac-1",
      place: {},
      provider: "claude",
      model: "m",
      permissionMode: "default",
      message: { id: crypto.randomUUID(), text: command },
    })
    return thread
  }

  return {
    core,
    phone,
    stranger: () => call("GET", "/v1/counts"),
    pairPhone,
    time,
    /** Deletes each thread, so nothing works and nothing waits. */
    async rest() {
      for (const { id } of core.threads()) {
        const receipt = await core.command({
          id: crypto.randomUUID(),
          thread: id,
          type: "thread.delete",
        })
        expect(receipt.state).toBe("accepted")
      }
    },
    apple,
    relay,
    topic,
    setRelay: (on: boolean) => socket("PUT", "/v1/push/relay", { on }),
    added: (await added?.text()) ?? "",
    addKey,
    removeKey: () => socket("DELETE", "/v1/push/apple-key"),
    door: (on: boolean) => socket("PATCH", "/v1/door", { on }),
    ask,
    boxKey,
    folder,
    pem,
    publicKey: pair.publicKey,
    subscribe,
    /** False when the runner removed the subscription. */
    subscribed: async () => (await push("GET")).apple?.subscription != null,
    keyState: async () =>
      appleKeyStateSchema.parse(
        await (await socket("GET", "/v1/push/apple-key")).json(),
      ),
    test: () => socket("POST", "/v1/push/apple-key/test"),
    async restart() {
      await server.stop()
      server = start()
    },
    /** Starts a thread that asks to run `command`, and gives its alert. */
    async alert(command: string) {
      const before = apple.got.length
      const thread = await ask(command)
      await waitFor(() => apple.got.length > before, "the alert")
      const last = apple.got.at(-1)
      if (last === undefined) throw new Error("No alert.")
      const payload = JSON.parse(last.body) as { id: string; box: string }
      const bytes = Buffer.from(payload.box, "base64url")
      const opener = createDecipheriv(
        "aes-256-gcm",
        Buffer.from(boxKey, "base64url"),
        bytes.subarray(0, 12),
      )
      opener.setAAD(Buffer.from(payload.id))
      opener.setAuthTag(bytes.subarray(-16))
      const text =
        opener.update(bytes.subarray(12, -16), undefined, "utf8") +
        opener.final("utf8")
      return { ...last, payload, thread, box: JSON.parse(text) as AppleBox }
    },
  }
}

// Bugs: Apple refuses each alert, so the phone stays quiet, and the command or
// the key of the owner is in the log or at Apple.
test("Apple gets a signed alert that only the phone can read", async () => {
  const lines: unknown[][] = []
  for (const name of ["log", "error", "warn"] as const) {
    const spy = spyOn(console, name).mockImplementation((...line) => {
      lines.push(line)
    })
    cleanups.push(() => spy.mockRestore())
  }
  const h = await setup()
  const { body, box, headers, payload, thread } = await h.alert(
    "git push secret-branch",
  )

  expect(box).toMatchObject({
    thread,
    kind: "approval",
    subtitle: "Approval · test mac",
    body: "git push secret-branch",
    answerable: true,
  })
  expect(payload).toMatchObject({
    aps: {
      alert: { title: "tiller", body: "A thread needs you" },
      "mutable-content": 1,
      sound: "default",
    },
  })
  expect(headers).toMatchObject({
    ":method": "POST",
    ":path": `/3/device/${TOKEN}`,
    "apns-id": payload.id,
    "apns-topic": TOPIC,
    "apns-push-type": "alert",
    "apns-priority": "10",
  })
  const wait = Number(headers["apns-expiration"]) - Date.now() / 1000
  expect(Math.abs(wait - DAY)).toBeLessThan(60)

  const [head = "", claims = "", signature = ""] = (headers.authorization ?? "")
    .replace("bearer ", "")
    .split(".")
  const read = (part: string): unknown =>
    JSON.parse(Buffer.from(part, "base64url").toString())
  expect(read(head)).toEqual({ alg: "ES256", kid: "ABCDE12345" })
  expect(read(claims)).toMatchObject({ iss: "TEAM567890" })
  expect(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: h.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true)

  const keyLine = h.pem.split("\n")[1] ?? ""
  const told = [body, h.added, JSON.stringify(await h.keyState())]
  const secrets = [h.boxKey, "secret-branch", keyLine]
  for (const secret of secrets) {
    expect(secret).not.toBe("")
    expect(told.join()).not.toContain(secret)
  }
  const log = JSON.stringify(lines)
  expect(log).toContain("A push went out")
  for (const secret of [...secrets, TOKEN, signature]) {
    expect(log).not.toContain(secret)
  }
  expect(statSync(join(h.folder, APPLE_KEY_FILE)).mode & 0o777).toBe(0o600)
})

// Bugs: a bad hour at Apple ends the alerts of my phone for good, and a phone
// with no app gets alerts for ever.
test("only a token that ended removes the phone", async () => {
  const h = await setup()
  const madeAt = Date.now()
  const replies: [Reply, boolean][] = [
    [{ status: 503, body: { reason: "ServiceUnavailable" } }, true],
    [{ status: 429, body: { reason: "TooManyRequests" } }, true],
    // The phone wrote its token again after this time.
    [
      {
        status: 410,
        body: { reason: "Unregistered", timestamp: madeAt - 60_000 },
      },
      true,
    ],
    [
      {
        status: 410,
        body: { reason: "Unregistered", timestamp: madeAt + 60_000 },
      },
      false,
    ],
    [{ status: 400, body: { reason: "BadDeviceToken" } }, false],
  ]
  for (const [reply, stays] of replies) {
    h.apple.reply = reply
    await h.subscribe()
    expect((await h.test()).status).toBe(200)
    expect([reply, await h.subscribed()]).toEqual([reply, stays])
  }

  // A key that Apple refuses is a fault of the key, and Settings says so.
  await h.subscribe()
  h.apple.reply = { status: 403, body: { reason: "InvalidProviderToken" } }
  await h.test()
  expect(await h.keyState()).toEqual({
    keyId: "ABCDE12345",
    fault: "InvalidProviderToken",
    phones: 1,
    relay: null,
  })
  h.apple.reply = { status: 200 }
  await h.test()
  expect((await h.keyState()).fault).toBeNull()
})

// Bug: Apple closes the connection, and no alert comes until a restart.
test("the alerts use one connection, and a new one after Apple closes it", async () => {
  const h = await setup()
  await h.test()
  await h.test()
  expect(h.apple.sessions).toHaveLength(1)
  // The next request is on its way when the word of Apple comes.
  h.apple.hangUp(3)
  await h.test()
  expect(h.apple.sessions).toHaveLength(2)
  expect(h.apple.got).toHaveLength(3)
})

// Bug: I open the app, the answer about its old token comes a moment later, and
// my phone gets no alerts until I open the app again.
test("an answer about the old token leaves the new one", async () => {
  const h = await setup()
  const gate = Promise.withResolvers<void>()
  h.apple.gate = gate.promise
  h.apple.reply = { status: 400, body: { reason: "BadDeviceToken" } }
  const sending = h.test()
  await waitFor(() => h.apple.got.length === 1, "the send")
  await h.subscribe()
  gate.resolve()
  await sending
  expect(await h.subscribed()).toBe(true)
})

// Bug: Apple is slow, I restart the runner, and the threads that waited their
// turn never tell me that they need me.
test("a restart keeps the alerts that did not start", async () => {
  // With no wait, a try that the stop still plans runs before its end.
  const h = await setup(undefined, [0])
  const gate = Promise.withResolvers<void>()
  cleanups.push(() => gate.resolve())
  h.apple.gate = gate.promise
  const threads: string[] = []
  for (const command of ["one", "two", "three"]) {
    threads.push(await h.ask(command))
  }
  // An ask that comes during the restart gets no alert.
  await waitFor(
    () => threads.every((one) => h.core.thread(one)?.needsYou === true),
    "the asks",
  )
  await waitFor(() => h.apple.got.length === 1, "the first alert")
  h.apple.gate = Promise.resolve()
  await h.restart()
  await waitFor(() => h.apple.got.length === 3, "the alerts that waited")
  // The first one can have come, so it does not go out again.
  await Bun.sleep(100)
  expect(h.apple.got).toHaveLength(3)
})

// Bug: I replace the key, and the test alert says that Apple refused the new one.
test("a new key works at once", async () => {
  const h = await setup()
  await h.test()
  await h.addKey("FGHIJ67890")
  expect(await (await h.test()).json()).toMatchObject({
    sent: 1,
    problem: null,
  })
})

const START_TOKEN = "cd".repeat(80)
const LIVE_TOKEN = "ef".repeat(80)

/** The waits of the Live Activity, short. The repeat stays out of the way. */
const SOON = { joinMs: 1, gapMs: 1, workMs: 1, restMs: 1 }

type LivePayload = {
  aps: {
    event: string
    timestamp: number
    "content-state": {
      needsYou: number
      working: number
      thread?: string
      at: number
    }
    attributes?: { runner: string; activity: string }
  }
}

type Phone = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["pairPhone"]>>

/** The pushes of the Live Activities so far. */
const livePushes = (h: { apple: { got: Got[] } }) =>
  h.apple.got
    .filter(({ headers }) => headers["apns-push-type"] === "liveactivity")
    .map(({ body, headers }) => {
      const { aps } = JSON.parse(body) as LivePayload
      const { needsYou, working } = aps["content-state"]
      return {
        body,
        aps,
        headers,
        token: headers[":path"]?.replace("/3/device/", ""),
        /** What it does, in short: "update 1 need, 2 work, priority 10". */
        line: `${aps.event} ${needsYou} need, ${working} work, priority ${String(headers["apns-priority"])}`,
      }
    })

const linesOf = (h: { apple: { got: Got[] } }) =>
  livePushes(h).map(({ line }) => line)

const openOf = async (phone: Phone) => (await phone.push("GET")).live?.activity

/** The phone gives its token to start, and a thread works. Gives the activity. */
async function begin(
  h: Awaited<ReturnType<typeof setup>>,
  phone: Phone,
  tokens = { start: START_TOKEN, live: LIVE_TOKEN },
): Promise<string> {
  const at = livePushes(h).length
  await phone.push(
    "PUT",
    { token: tokens.start, environment: "sandbox", topic: h.topic },
    "/live",
  )
  if (h.core.threads().length === 0) await h.ask(WORK)
  await waitFor(() => livePushes(h).length > at, "the start")
  const activity = livePushes(h)[at]?.aps.attributes?.activity ?? ""
  await phone.push("PUT", { token: tokens.live }, `/live/${activity}`)
  return activity
}

// Bugs: the Lock Screen says that nothing needs me while a thread waits, the
// activity stays there after the last thread, Apple reads a title of mine, and
// the widget says other numbers than the Lock Screen.
test("the activity follows the counts, and Apple reads no text of a thread", async () => {
  const h = await setup(SOON)
  const activity = await begin(h, h.phone)
  const comes = (line: string) =>
    waitFor(() => linesOf(h).at(-1) === line, line)
  // It works for a moment before it asks, so an update can come between.
  const asks = await h.ask("git push secret-branch")
  await comes("update 1 need, 1 work, priority 10")
  await h.ask(WORK)
  await comes("update 1 need, 2 work, priority 5")
  const more = livePushes(h).at(-1)
  const counts = runnerCountsSchema.parse(await (await h.phone.counts()).json())
  expect(counts).toEqual({
    needsYou: 1,
    working: 2,
    thread: asks,
    at: expect.any(Number) as number,
  })
  expect((await h.stranger()).status).toBe(401)
  await h.rest()
  await comes("end 0 need, 0 work, priority 10")

  const pushes = livePushes(h)
  const [start] = pushes
  expect(start?.line).toBe("start 0 need, 1 work, priority 10")
  expect(start?.aps.attributes).toEqual({ runner: h.core.id, activity })
  expect(more?.aps["content-state"].thread).toBe(asks)
  expect(start?.token).toBe(START_TOKEN)
  expect(new Set(pushes.slice(1).map(({ token }) => token))).toEqual(
    new Set([LIVE_TOKEN]),
  )
  for (const { body, headers } of pushes) {
    expect(headers["apns-topic"]).toBe(`${TOPIC}.push-type.liveactivity`)
    expect(body).not.toContain("secret-branch")
  }
  // iOS drops an update that is not newer than the last one.
  const times = pushes.map(({ aps }) => aps.timestamp)
  expect(times).toEqual([...new Set(times)].toSorted((a, b) => a - b))
  expect(await openOf(h.phone)).toBeNull()
})

// Bug: ten threads start in a minute, and Apple stops the updates of the day.
test("changes inside the gap go out as one", async () => {
  const h = await setup({ ...SOON, gapMs: 60_000 })
  await begin(h, h.phone)
  await h.ask(WORK)
  await h.ask(WORK)
  await Bun.sleep(100)
  expect(livePushes(h)).toHaveLength(1)
  h.time.ahead += 61_000
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 2, "the update")
  expect(linesOf(h).at(-1)).toBe("update 0 need, 4 work, priority 5")
})

// Bug: I restart the runner, and the Lock Screen shows two activities.
test("a restart goes on with the activity that is open", async () => {
  const h = await setup(SOON)
  const gate = Promise.withResolvers<void>()
  cleanups.push(() => gate.resolve())
  h.apple.gate = gate.promise
  // The answer of Apple about the start never comes.
  const activity = await begin(h, h.phone)
  h.apple.gate = Promise.resolve()
  await h.restart()
  expect(await openOf(h.phone)).toBe(activity)
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 2, "the update")
  expect(linesOf(h)).toEqual([
    "start 0 need, 1 work, priority 10",
    "update 0 need, 2 work, priority 5",
  ])
})

// Bug: the answer of Apple is lost after my phone got the activity, and the Lock
// Screen shows a second one.
test("a start whose answer is lost is not sent again", async () => {
  const h = await setup(SOON)
  const gate = Promise.withResolvers<void>()
  cleanups.push(() => gate.resolve())
  h.apple.gate = gate.promise
  const activity = await begin(h, h.phone)
  h.apple.gate = Promise.resolve()
  h.apple.sessions.at(-1)?.destroy()
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 2, "the next push")
  expect(linesOf(h).at(-1)).toBe("update 0 need, 2 work, priority 5")
  expect(await openOf(h.phone)).toBe(activity)
})

// Bug: the disk is full, and the runner sends one update to Apple 600 times a
// second.
test("a push that the store cannot write waits before it goes again", async () => {
  const h = await setup(SOON, [60_000])
  await begin(h, h.phone)
  const tell = spyOn(h.core.live, "tell").mockImplementation(() => {
    throw new Error("disk full")
  })
  cleanups.push(() => tell.mockRestore())
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 2, "the update")
  await Bun.sleep(100)
  expect(livePushes(h)).toHaveLength(2)
})

// Bug: the clock of the Mac was 2h ahead and is right again. The work ends, and
// the Lock Screen says "1 working" for 2h more.
test("a clock that went back does not hold the end", async () => {
  const h = await setup({ ...SOON, restMs: 300 })
  h.time.ahead = 2 * 60 * 60 * 1000
  await begin(h, h.phone)
  await h.rest()
  // It rests by the wrong clock now.
  await Bun.sleep(100)
  h.time.ahead = 0
  await waitFor(() => linesOf(h).at(-1)?.startsWith("end") === true, "the end")
  const pushes = livePushes(h)
  const [start] = pushes
  const end = pushes.at(-1)
  expect(end?.aps.timestamp).toBeGreaterThan(start?.aps.timestamp ?? Infinity)
})

// Bug: Apple answers about an old token, and the counts of my phone stand still.
test("a dead token of an activity removes itself only", async () => {
  const h = await setup(SOON)
  const activity = await begin(h, h.phone)
  const gate = Promise.withResolvers<void>()
  h.apple.gate = gate.promise
  h.apple.reply = { status: 400, body: { reason: "BadDeviceToken" } }
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 2, "the update")
  const newToken = "12".repeat(80)
  await h.phone.push("PUT", { token: newToken }, `/live/${activity}`)
  h.apple.gate = Promise.resolve()
  gate.resolve()
  await waitFor(() => livePushes(h).at(-1)?.token === newToken, "the next try")

  // Now the newest token is dead too: no more pushes, and no new activity.
  await waitFor(
    () => h.core.live.of(h.phone.id)?.token === null,
    "the token to go",
  )
  const before = livePushes(h).length
  h.apple.reply = { status: 200 }
  await h.ask(WORK)
  await Bun.sleep(100)
  expect(livePushes(h)).toHaveLength(before)
  expect(await openOf(h.phone)).toBe(activity)
})

// Bug: I delete the app, and the runner starts an activity on it for ever.
test("a dead token to start takes the phone off", async () => {
  const h = await setup(SOON)
  h.apple.reply = {
    status: 410,
    body: { reason: "Unregistered", timestamp: Date.now() + 60_000 },
  }
  await begin(h, h.phone)
  await waitFor(() => h.core.live.list().length === 0, "the row to go")
  await h.ask(WORK)
  await Bun.sleep(100)
  expect(livePushes(h)).toHaveLength(1)
})

// Bugs: I install the app again, and the Lock Screen stays empty for hours while
// a thread works. Or one phone, or an old word, ends the activity of the other.
test("an activity that the phone lost comes back, and no other one", async () => {
  const h = await setup(SOON)
  const first = await begin(h, h.phone)
  const other = await h.pairPhone()
  const kept = await begin(h, other, {
    start: "56".repeat(80),
    live: "34".repeat(80),
  })
  const say = (phone: Phone, token: string, lost: string) =>
    phone.push(
      "PUT",
      { token, environment: "sandbox", topic: TOPIC, lost },
      "/live",
    )
  const starts = () => livePushes(h).filter(({ aps }) => aps.event === "start")

  // The id of another phone changes nothing.
  await say(h.phone, START_TOKEN, kept)
  expect(await openOf(other)).toBe(kept)
  expect(await openOf(h.phone)).toBe(first)

  await say(h.phone, START_TOKEN, first)
  await waitFor(() => starts().length === 3, "the new start")
  const next = starts().at(-1)
  expect(next?.token).toBe(START_TOKEN)
  const second = next?.aps.attributes?.activity
  expect(second).not.toBe(first)

  // The same word again, as after an answer that got lost.
  await say(h.phone, START_TOKEN, first)
  await Bun.sleep(100)
  expect(starts()).toHaveLength(3)
  expect(await openOf(h.phone)).toBe(second)
  expect(await openOf(other)).toBe(kept)
})

// Bugs: I turn the alerts of a machine off, or remove a phone in Settings, and
// its counts stay on the Lock Screen. Or my other phone loses its own.
test("the end of one phone ends its activity, and no other one", async () => {
  const h = await setup(SOON)
  await begin(h, h.phone)
  const other = await h.pairPhone()
  const live = "34".repeat(80)
  await begin(h, other, { start: "56".repeat(80), live })
  const third = await h.pairPhone()
  const kept = "78".repeat(80)
  await begin(h, third, { start: "9a".repeat(80), live: kept })

  const ends = () =>
    livePushes(h)
      .filter(({ aps }) => aps.event === "end")
      .map(({ token }) => token)
  await h.phone.push("DELETE")
  await waitFor(() => ends().length === 1, "the end at the switch")
  expect((await h.phone.push("GET")).live).toBeNull()
  h.core.access.remove(other.id)
  await waitFor(() => ends().length === 2, "the end of the removed phone")
  expect(ends()).toEqual([LIVE_TOKEN, live])

  const before = livePushes(h).length
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length > before, "the update")
  await Bun.sleep(100)
  expect(
    livePushes(h)
      .slice(before)
      .map(({ token }) => token),
  ).toEqual([kept])
})

// Bugs: my agent works in short turns, and each one lights the Lock Screen with
// a new activity until Apple takes no more starts. Or it says "1 working" in the
// pause.
test("a pause between two turns keeps the activity, with counts of 0", async () => {
  const h = await setup({ ...SOON, restMs: 60_000 })
  await begin(h, h.phone)
  await h.rest()
  await waitFor(() => livePushes(h).length === 2, "the counts of 0")
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 3, "the next turn")
  expect(linesOf(h)).toEqual([
    "start 0 need, 1 work, priority 10",
    "update 0 need, 0 work, priority 5",
    "update 0 need, 1 work, priority 5",
  ])
})

// Bugs: I turn the access of the phones off while Apple has a bad moment, and
// the counts stay on the Lock Screen for hours. Or I turn it on again, and
// nothing shows for the thread that works.
test("the door off ends the activity, and the door on starts one", async () => {
  const h = await setup(SOON)
  await begin(h, h.phone)
  h.apple.reply = { status: 503, body: { reason: "ServiceUnavailable" } }
  expect((await h.door(false)).status).toBe(200)
  await waitFor(() => livePushes(h).length >= 3, "a second try")
  h.apple.reply = { status: 200 }
  await waitFor(() => h.core.live.of(h.phone.id)?.activity === null, "the end")
  expect(new Set(linesOf(h).slice(1))).toEqual(
    new Set(["end 0 need, 1 work, priority 10"]),
  )
  const before = livePushes(h).length
  await h.ask(WORK)
  await Bun.sleep(100)
  expect(livePushes(h)).toHaveLength(before)

  await h.door(true)
  await waitFor(() => livePushes(h).length > before, "the new start")
  expect(linesOf(h).at(-1)).toBe("start 0 need, 2 work, priority 10")
})

// Bugs: I remove the push key, and the counts stay on the Lock Screen, because
// no key can end them. Or Apple is dead, and the button hangs.
test("a removal of the key ends the activity first, and never hangs", async () => {
  const h = await setup({ ...SOON, leaveMs: 1_000 })
  await begin(h, h.phone)
  await h.removeKey()
  expect(linesOf(h).slice(1)).toEqual(["end 0 need, 1 work, priority 10"])
  expect(await openOf(h.phone)).toBeNull()

  // The thread still works, so a new key gives a new activity at once.
  await h.addKey("FGHIJ67890")
  await waitFor(() => livePushes(h).length === 3, "the new start")
  const activity = livePushes(h).at(-1)?.aps.attributes?.activity ?? ""
  await h.phone.push("PUT", { token: LIVE_TOKEN }, `/live/${activity}`)
  const gate = Promise.withResolvers<void>()
  cleanups.push(() => gate.resolve())
  h.apple.gate = gate.promise
  const removed = await Promise.race([h.removeKey(), Bun.sleep(8_000)])
  expect(removed?.status).toBe(200)
  expect((await h.keyState()).keyId).toBeNull()
})

// Bug: a thread works all night, and in the morning the Lock Screen shows the
// counts of 8h after the start.
test("a new activity follows before Apple ends the old one", async () => {
  const h = await setup(SOON)
  const first = await begin(h, h.phone)
  h.time.ahead += 7.9 * 60 * 60 * 1000
  await h.ask(WORK)
  await waitFor(() => livePushes(h).length === 3, "the end and the start")
  expect(linesOf(h).slice(1)).toEqual([
    "end 0 need, 2 work, priority 10",
    "start 0 need, 2 work, priority 10",
  ])
  const second = livePushes(h).at(-1)?.aps.attributes?.activity
  expect(second).not.toBe(first)
  expect(await openOf(h.phone)).toBe(second)
})

/** The key that signed the last request to Apple. */
const lastKeyId = (h: { apple: { got: Got[] } }) => {
  const token = h.apple.got.at(-1)?.headers.authorization ?? ""
  const [head = ""] = token.replace("bearer ", "").split(".")
  const { kid } = JSON.parse(Buffer.from(head, "base64url").toString()) as {
    kid: string
  }
  return kid
}

// Bugs: a person with the app from the App Store gets no alert, the relay can
// read a command, and it keeps the phone after the switch is off.
test("with no key of my own, the relay sends the alerts and the activity", async () => {
  const h = await setup(SOON, [10], true)
  expect((await h.setRelay(true)).status).toBe(200)
  expect((await h.phone.push("GET")).apple?.ready).toBe(true)
  expect(statSync(join(h.folder, RELAY_FILE)).mode & 0o777).toBe(0o600)

  const { body, box, headers } = await h.alert("git push secret-branch")
  expect(box.body).toBe("git push secret-branch")
  expect(body).not.toContain("secret-branch")
  expect(headers).toMatchObject({
    ":path": `/3/device/${TOKEN}`,
    "apns-topic": RELAY_APP,
    "apns-push-type": "alert",
  })
  await h.ask(WORK)
  await begin(h, h.phone)
  expect(livePushes(h).at(-1)?.headers["apns-topic"]).toBe(
    `${RELAY_APP}.push-type.liveactivity`,
  )

  expect((await h.setRelay(false)).status).toBe(200)
  expect(livePushes(h).at(-1)).toMatchObject({
    aps: { event: "end" },
    token: LIVE_TOKEN,
  })
  expect((await h.keyState()).relay).toEqual({
    on: false,
    leaving: false,
    fault: null,
  })
  expect(existsSync(join(h.folder, RELAY_FILE))).toBe(false)
  expect((await h.phone.push("GET")).apple?.ready).toBe(false)
  expect(h.relay?.relays.flatMap(({ log }) => log)).toEqual([])
})

// Bugs: an alert that comes while the relay is down is lost, the relay forgets
// this Mac and no alert comes again, and a turn off that the relay did not hear
// leaves my phones there for months.
test("a relay that is down gets each request later", async () => {
  const h = await setup(SOON, Array<number>(200).fill(50), true)
  const { relay } = h
  if (relay === null) throw new Error("No relay.")
  const relayState = async () => (await h.keyState()).relay
  const comes = async (state: Awaited<ReturnType<typeof relayState>>) => {
    const deadline = Date.now() + 10_000
    while (!Bun.deepEquals(await relayState(), state)) {
      if (Date.now() > deadline) expect(await relayState()).toEqual(state)
      await Bun.sleep(5)
    }
  }
  relay.isDown = true
  expect((await h.setRelay(true)).status).toBe(502)
  expect((await relayState())?.on).toBe(false)
  relay.isDown = false
  await comes({ on: false, leaving: false, fault: null })

  await h.setRelay(true)
  relay.isDown = true
  await h.ask("git push")
  await waitFor(() => h.core.push.retries().length > 0, "the first try")
  expect((await relayState())?.fault).not.toBeNull()
  expect(h.apple.got).toHaveLength(0)
  relay.isDown = false
  await waitFor(() => h.apple.got.length === 1, "the alert")
  await comes({ on: true, leaving: false, fault: null })

  await relay.fresh()
  await h.test()
  expect(h.apple.got).toHaveLength(2)

  relay.isDown = true
  expect((await h.setRelay(false)).status).toBe(200)
  expect(await relayState()).toMatchObject({ on: false, leaving: true })
  await h.restart()
  relay.isDown = false
  await comes({ on: false, leaving: false, fault: null })
})

// Bug: I add my own key, and my alerts still go through the relay.
test("my own key goes before the relay", async () => {
  const h = await setup(SOON, [10], true)
  await h.setRelay(true)
  await h.test()
  expect(lastKeyId(h)).toBe("EXAMPLEKEY")
  await h.addKey("ABCDE12345")
  await h.test()
  expect(lastKeyId(h)).toBe("ABCDE12345")
  await h.removeKey()
  await h.test()
  expect(lastKeyId(h)).toBe("EXAMPLEKEY")
  expect(h.apple.got).toHaveLength(3)
})
