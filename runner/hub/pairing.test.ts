// The hub pairing on the socket of the runner (sign-in issue 09, spec 5.8).
// The bugs: `hub.json` holds the runner credential, and a wide file mode or
// a wide folder lets another user of the Mac read it. `GET /v1/hub` hands
// the credential to whatever reads the socket, such as the window of the
// app. A failed pairing writes over the pairing of before.
//
// The hub here is a small fake on loopback: the hub side of the redeem has
// its own tests. The fetch of the runner reaches it at `https://` URLs.
import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner } from "../core/core"
import { startServer } from "../server/server"
import { HUB_FILE, openHubPairing, type Fetch } from "./pairing"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

type Redeem = {
  code: string
  kind: string
  runner: { id: string; name: string }
}

/** A hub that knows the codes in `codes`, and a server that is a runner. */
function fakeHubs() {
  const codes = new Set<string>()
  const redeems: Redeem[] = []
  const removals: (string | null)[] = []
  const hub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === "/v1/info") {
        return Response.json({
          kind: "hub",
          id: "hub-1",
          name: "tiller-hub",
          versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        })
      }
      if (pathname === "/v1/pair/redeem" && request.method === "POST") {
        const body = (await request.json()) as Redeem
        if (!codes.delete(body.code)) {
          return Response.json(
            { error: { code: "pairing_invalid", message: "No." } },
            { status: 400 },
          )
        }
        redeems.push(body)
        return Response.json({
          id: crypto.randomUUID(),
          kind: "runner",
          credential: `agr_${crypto.randomUUID()}`,
        })
      }
      if (pathname === "/v1/runners/current" && request.method === "DELETE") {
        removals.push(request.headers.get("authorization"))
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    },
  })
  const runner = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      Response.json({
        kind: "runner",
        id: "other-runner",
        name: "Another Mac",
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      }),
  })
  // A hub whose /v1/info answer pads the JSON past 64 KB, with no size in
  // its header (a stream). It sends any other request on to the hub.
  const huge = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname !== "/v1/info") {
        return fetch(`http://127.0.0.1:${hub.port}${url.pathname}`, request)
      }
      const info = await (
        await fetch(`http://127.0.0.1:${hub.port}/v1/info`)
      ).text()
      const body = new TextEncoder().encode(info + " ".repeat(65 * 1024))
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(body)
            controller.close()
          },
        }),
        { headers: { "content-type": "application/json" } },
      )
    },
  })
  cleanups.push(
    () => hub.stop(true),
    () => runner.stop(true),
    () => huge.stop(true),
  )
  const hosts: Record<string, string> = {
    "hub.example.com": `http://127.0.0.1:${hub.port}`,
    "runner.example.com": `http://127.0.0.1:${runner.port}`,
    "huge.example.com": `http://127.0.0.1:${huge.port}`,
  }
  const state = { down: false }
  const send: Fetch = (input, init) => {
    const url = new URL(input)
    const base = hosts[url.host]
    if (state.down || base === undefined || url.protocol !== "https:") {
      return Promise.reject(new TypeError(`Unable to connect to ${url.host}`))
    }
    return fetch(`${base}${url.pathname}`, init)
  }
  return { codes, redeems, removals, send, state }
}

/** A runner on a socket in a folder of its own, paired through `send`. */
function runnerWith(send: Fetch) {
  const folder = mkdtempSync(join(tmpdir(), "runner-hub-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const core = startRunner({
    folder,
    makeDriver: () => {
      throw new Error("These tests start no thread.")
    },
    keepAwake: { setTurns() {}, stop() {} },
  })
  cleanups.push(() => core.stop())
  const logs: string[] = []
  const hub = openHubPairing({
    file: join(folder, HUB_FILE),
    runner: { id: core.id, name: "test mac" },
    fetch: send,
    log: (message) => logs.push(message),
  })
  const server = startServer({ folder, core, name: "test mac", hub })
  cleanups.push(() => server.stop())
  const call = (method: string, body?: unknown) =>
    fetch("http://runner/v1/hub", {
      method,
      headers: {
        "Protocol-Version": String(PROTOCOL_VERSION),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      unix: server.path,
    } as RequestInit)
  return { folder, file: join(folder, HUB_FILE), core, logs, call }
}

const modeOf = (path: string) => statSync(path).mode & 0o777

test("the runner reads a /v1/info answer of any size", async () => {
  // The owner types the URL, so it can name any server.
  const hubs = fakeHubs()
  const runner = runnerWith(hubs.send)
  hubs.codes.add("K7M29QXAP4TB")
  const refused = await runner.call("PUT", {
    url: "https://huge.example.com",
    code: "K7M29QXAP4TB",
  })
  const answer = (await refused.json()) as { code: string }
  expect([refused.status, answer.code]).toEqual([400, "not_a_hub"])
  expect(hubs.redeems).toHaveLength(0)
})

test("hub.json is readable by other users", async () => {
  const hubs = fakeHubs()
  const runner = runnerWith(hubs.send)
  hubs.codes.add("K7M29QXAP4TB")
  // The runner made the folder 0700 at its start. Another program opened it
  // up since.
  chmodSync(runner.folder, 0o755)

  const paired = await runner.call("PUT", {
    url: "https://hub.example.com/pair",
    code: "K7M29QXAP4TB",
  })
  expect(paired.status).toBe(200)
  expect(modeOf(runner.file)).toBe(0o600)
  expect(modeOf(runner.folder)).toBe(0o700)
  const first = readFileSync(runner.file, "utf8")

  // A pairing that fails writes nothing: a URL that is not a hub, a wrong
  // code, an `http:` URL and a hub that cannot be reached.
  for (const [body, status, code] of [
    [{ url: "https://runner.example.com", code: "K7M2" }, 400, "not_a_hub"],
    [{ url: "https://hub.example.com", code: "WRONG" }, 400, "pairing_invalid"],
    [{ url: "http://hub.example.com", code: "K7M2" }, 400, "body_invalid"],
    [{ url: "https://gone.example.com", code: "K7M2" }, 502, "hub_unreachable"],
  ] as const) {
    const refused = await runner.call("PUT", body)
    const answer = (await refused.json()) as { code: string }
    expect([body.url, refused.status, answer.code]).toEqual([
      body.url,
      status,
      code,
    ])
    expect(readFileSync(runner.file, "utf8")).toBe(first)
  }
  // Only the good code reached the redeem.
  expect(hubs.redeems).toHaveLength(1)

  // A second pairing replaces the credential, and keeps the mode.
  hubs.codes.add("P4TB9QXAK7M2")
  const again = await runner.call("PUT", {
    url: "https://hub.example.com",
    code: "P4TB9QXAK7M2",
  })
  expect(again.status).toBe(200)
  const second = readFileSync(runner.file, "utf8")
  expect(JSON.parse(second).credential).not.toBe(JSON.parse(first).credential)
  expect(modeOf(runner.file)).toBe(0o600)
  // The write leaves no temp file with the credential in the folder.
  expect(
    readdirSync(runner.folder).filter((name) => name.includes(HUB_FILE)),
  ).toEqual([HUB_FILE])

  // A file that another program opened up gets its mode back at the next read.
  chmodSync(runner.file, 0o644)
  expect((await runner.call("GET")).status).toBe(200)
  expect(modeOf(runner.file)).toBe(0o600)
})

test("GET /v1/hub answers the runner credential", async () => {
  const hubs = fakeHubs()
  const runner = runnerWith(hubs.send)
  expect(await (await runner.call("GET")).json()).toEqual({ state: "none" })

  hubs.codes.add("K7M29QXAP4TB")
  const put = await (
    await runner.call("PUT", {
      url: "https://hub.example.com",
      code: "K7M29QXAP4TB",
    })
  ).text()
  const got = await (await runner.call("GET")).text()
  const paired = {
    state: "paired",
    url: "https://hub.example.com",
    hub: { id: "hub-1", name: "tiller-hub" },
    line: false,
  }
  expect(JSON.parse(put)).toEqual(paired)
  expect(JSON.parse(got)).toEqual(paired)
  const { credential } = JSON.parse(readFileSync(runner.file, "utf8")) as {
    credential: string
  }
  expect(credential).toStartWith("agr_")
  // The redeem names this runner by the id of its store.
  expect(hubs.redeems).toEqual([
    {
      code: "K7M29QXAP4TB",
      kind: "runner",
      runner: { id: runner.core.id, name: "test mac" },
    },
  ])

  // A removal tells the hub with the credential, and the file goes.
  expect(await (await runner.call("DELETE")).json()).toEqual({ state: "none" })
  expect(hubs.removals).toEqual([`Bearer ${credential}`])
  expect(readdirSync(runner.folder)).not.toContain(HUB_FILE)

  // A hub that cannot be reached keeps no pairing on the runner.
  hubs.codes.add("P4TB9QXAK7M2")
  await runner.call("PUT", {
    url: "https://hub.example.com",
    code: "P4TB9QXAK7M2",
  })
  const { credential: next } = JSON.parse(
    readFileSync(runner.file, "utf8"),
  ) as {
    credential: string
  }
  hubs.state.down = true
  const left = await runner.call("DELETE")
  expect([left.status, await left.json()]).toEqual([200, { state: "none" }])
  expect(readdirSync(runner.folder)).not.toContain(HUB_FILE)

  // No log line holds a credential or a code.
  const logs = runner.logs.join("\n")
  expect(logs).toContain("paired with the hub tiller-hub")
  for (const secret of [
    credential,
    next,
    "agr_",
    "K7M29QXAP4TB",
    "P4TB9QXAK7M2",
  ]) {
    expect(logs).not.toContain(secret)
  }
})
