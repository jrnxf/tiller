// The door of the runner (no server spec 5.1 and 5.3). Each test starts a
// runner with the fake driver in a folder of its own, turns its door on over
// the socket, and calls it on 127.0.0.1 as the HTTPS front does.
import {
  doorSchema,
  machineNumbersSchema,
  newThreadAnswerSchema,
  PROTOCOL_VERSION,
  pushKeysSchema,
  repositoryListSchema,
  runnerPairingSchema,
  doorServeSchema,
  type Command,
  type Door,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, spyOn, test } from "bun:test"
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { connect } from "node:net"
import { homedir, networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"

import { SESSION_COOKIE } from "../../shared/access/session"
import { runPhone } from "../access/cli"
import { startRunner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { markableTempdir } from "../repositories/markable-temp"
import { DOOR_REDEEMS } from "./door"
import { DOOR_STREAM } from "./door-stream"
import { startServer } from "./server"

import type { FindTailscale } from "./tailscale"

const ORIGIN = "https://tiller.example.com"

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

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

const version = { "Protocol-Version": String(PROTOCOL_VERSION) }

/** With no `tailscale`, the machine has none: a test never runs the real one. */
function setup(tailscale: FindTailscale = () => null) {
  const folder = mkdtempSync(join(tmpdir(), "runner-door-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: () => ({
          steps: [],
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      }),
    keepAwake: { setTurns() {}, stop() {} },
  })
  cleanups.push(() => core.stop())
  // A small web build, so no test needs a real one.
  const web = join(folder, "web")
  mkdirSync(join(web, "assets"), { recursive: true })
  writeFileSync(join(web, "index.html"), "<html><head></head></html>")
  writeFileSync(join(web, "assets/app-1a2b.js"), "app()")
  const serve = () =>
    startServer({ folder, core, name: "test mac", web, tailscale })
  let server = serve()
  cleanups.push(() => server.stop())
  const port = freePort()

  const socket = (method: string, path: string, body?: unknown) =>
    fetch(`http://runner${path}`, {
      method,
      headers: { ...version, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      unix: server.path,
    } as RequestInit)
  const door = async (patch: unknown): Promise<Door> =>
    doorSchema.parse(await (await socket("PATCH", "/v1/door", patch)).json())
  const call = (
    path: string,
    init: Omit<RequestInit, "headers"> & {
      headers?: Record<string, string>
    } = {},
  ) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      headers: { ...version, host: "tiller.example.com", ...init.headers },
    })
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string>,
    method = "POST",
  ) =>
    call(path, {
      method,
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...headers },
    })

  return {
    core,
    port,
    path: () => server.path,
    socket,
    door,
    call,
    post,
    on: () => door({ on: true, port, origin: ORIGIN }),
    async restart() {
      await server.stop()
      server = serve()
    },
    /** Pairs a browser, and gives its id and its cookie. */
    async phone() {
      const made = await socket("POST", "/v1/pairings", {})
      const { code, link } = runnerPairingSchema.parse(await made.json())
      expect(link).toBe(`${ORIGIN}/pair#${code}`)
      const answer = await post(
        "/v1/pair/redeem",
        { code, kind: "device", client: "browser", name: "Safari on iPhone" },
        { origin: ORIGIN, "sec-fetch-site": "same-origin" },
      )
      expect(answer.status).toBe(200)
      const text = await answer.text()
      expect(text).not.toContain("agd_")
      const cookie = answer.headers.get("set-cookie")?.split(";")[0] ?? ""
      expect(cookie).toStartWith(`${SESSION_COOKIE}=agd_`)
      return { id: (JSON.parse(text) as { id: string }).id, cookie }
    },
  }
}

function create(thread: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "a" },
  }
}

/** A body that stops half way until `finish`. */
function halfBody(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let finish = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 20))
      finish = () => {
        try {
          controller.enqueue(bytes.slice(20))
          controller.close()
        } catch {
          // The door ended the request, so fetch cancelled the body.
        }
      }
    },
  })
  return { body, finish: () => finish() }
}

/** Reads a stream of the door until it ends. A reset ends it too. */
async function ended(response: Response): Promise<void> {
  await response.text().catch(() => "")
}

test("the door answers before I turned it on", async () => {
  const h = setup()
  expect(await (await h.socket("GET", "/v1/door")).json()).toMatchObject({
    on: false,
    state: "off",
  })
  await expect(h.call("/v1/info")).rejects.toThrow()
  // It cannot be on with no origin: no Host and no Origin would be right.
  expect(
    (await h.socket("PATCH", "/v1/door", { on: true, port: h.port })).status,
  ).toBe(400)
  await expect(h.call("/v1/info")).rejects.toThrow()

  expect(await h.on()).toMatchObject({ on: true, state: "on" })
  expect((await h.call("/v1/info")).status).toBe(401)
  // Under a name that a page of an attacker points at 127.0.0.1.
  expect(
    (await h.call("/v1/info", { headers: { host: "evil.example" } })).status,
  ).toBe(403)
  // No other address of this machine answers.
  const other = Object.values(networkInterfaces())
    .flatMap((all) => all ?? [])
    .find((one) => !one.internal && one.family === "IPv4")
  if (other !== undefined) {
    // Some machines drop the connection and do not refuse it.
    await expect(
      fetch(`http://${other.address}:${h.port}/`, {
        signal: AbortSignal.timeout(1_000),
      }),
    ).rejects.toThrow()
  }

  await h.restart()
  expect((await h.call("/v1/info")).status).toBe(401)
  expect(await h.door({ on: false })).toMatchObject({ on: false, state: "off" })
  await expect(h.call("/v1/info")).rejects.toThrow()
})

// "The log of my runner shows the path and the query of a stranger."
test("a request with a broken host writes its URL in the log", async () => {
  const h = setup()
  await h.on()
  const error = spyOn(console, "error").mockImplementation(() => undefined)
  cleanups.push(() => error.mockRestore())
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = connect(h.port, "127.0.0.1", () => {
      socket.write(
        "GET /v1/info?q=secret HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n",
      )
    })
    let text = ""
    socket.on("data", (part) => (text += String(part)))
    socket.on("end", () => resolve(text))
    socket.on("error", reject)
  })
  expect(answer).toMatch(/^HTTP\/1\.1 4\d\d /)
  expect(answer).toContain('"code"')
  expect(error.mock.calls).toEqual([])
})

test("a phone opens a terminal on my Mac", async () => {
  const h = setup()
  await h.on()
  const phone = await h.phone()
  const other = await h.phone()
  const thread = crypto.randomUUID()
  const headers = { cookie: phone.cookie, origin: ORIGIN }
  expect(
    (await h.post(`/v1/threads/${thread}/commands`, create(thread), headers))
      .status,
  ).toBe(200)

  const closed: [string, string][] = [
    ["GET", `/v1/terminals/${thread}`],
    ["POST", `/v1/terminals/${thread}`],
    ["POST", `/v1/threads/../terminals/${thread}`],
    ["POST", `/v1/threads/%2e%2e/terminals/${thread}`],
    ["POST", `//v1/terminals/${thread}`],
    ["PATCH", "/v1/settings"],
    ["PATCH", "/v1/door"],
    ["GET", "/v1/door"],
    ["POST", "/v1/door/check"],
    ["GET", "/v1/door/tailscale"],
    ["POST", "/v1/door/tailscale"],
    ["GET", `/v1/door-check/${crypto.randomUUID()}`],
    ["POST", "/v1/pairings"],
    ["DELETE", `/v1/pairings/${other.id}`],
    ["GET", "/v1/devices/events"],
    ["DELETE", `/v1/devices/${other.id}`],
    ["POST", "/v1/repository-commands"],
    ["GET", "/v1/folder-files?folder=/"],
    ["POST", "/v1/commands"],
    ["GET", "/v1/threads/a%2fb/history"],
  ]
  for (const [method, path] of closed) {
    const answer = await h.call(path, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: "{}" }),
    })
    expect([path, answer.status]).toEqual([path, 404])
  }
  const reminder = await h.post(
    `/v1/threads/${thread}/commands`,
    { id: crypto.randomUUID(), thread, type: "reminder.post" },
    headers,
  )
  expect(reminder.status).toBe(403)

  // It reads its own row, and no other.
  const list = await h.call("/v1/devices", { headers })
  expect(await list.json()).toEqual({
    devices: [expect.objectContaining({ id: phone.id, current: true })],
  })
})

/** Folders that can hold a mark, and what a paired phone can do with them. */
async function folderSetup() {
  const h = setup()
  await h.on()
  const phone = await h.phone()
  const temp = realpathSync(mkdtempSync(join(markableTempdir(), "door-repo-")))
  cleanups.push(() => rmSync(temp, { recursive: true, force: true }))
  const make = (name: string) => {
    mkdirSync(join(temp, name))
    return join(temp, name)
  }
  const headers = { cookie: phone.cookie, origin: ORIGIN }
  return {
    ...h,
    phone,
    temp,
    make,
    headers,
    allow: (on: boolean) =>
      h.socket("PATCH", "/v1/settings", { pairedDevicesAddFolders: on }),
    add: (folder: string, more: Record<string, string> = {}) =>
      h.post(
        "/v1/repositories",
        { folder, trust: true },
        { ...headers, ...more },
      ),
    list: async () =>
      repositoryListSchema.parse(
        await (await h.socket("GET", "/v1/repositories")).json(),
      ).repositories,
  }
}

test("a phone trusts a folder before I let it, or takes one away", async () => {
  const h = await folderSetup()
  const [trusted, wanted] = [h.make("trusted"), h.make("wanted")]
  const body = { folder: trusted, trust: true }
  expect((await h.socket("POST", "/v1/repositories", body)).status).toBe(200)
  const before = await h.list()

  // One answer for each folder and each body, so it tells no name.
  const texts = new Set<string>()
  for (const sent of [
    { folder: wanted, trust: true },
    { folder: trusted, trust: true },
    { folder: join(h.temp, "missing"), trust: true },
    { folder: "/", trust: true },
    { nothing: 1 },
  ]) {
    const answer = await h.post("/v1/repositories", sent, h.headers)
    expect(answer.status).toBe(403)
    texts.add(await answer.text())
  }
  expect(texts.size).toBe(1)
  expect([...texts][0]).toContain("folders_off")

  // No path of the door turns the switch on, and none has more of the list.
  // The id is a real one: an unknown id gets 404 on the socket too.
  const row = `/v1/repositories/${before[0]?.id}`
  const closed: [string, string, unknown?][] = [
    ["PATCH", "/v1/settings", { pairedDevicesAddFolders: true }],
    ["PATCH", "/v1/door", { pairedDevicesAddFolders: true }],
    ["GET", "/v1/repositories"],
    ["PATCH", row, { trust: false }],
    ["DELETE", row],
  ]
  for (const on of [false, true]) {
    await h.allow(on)
    for (const [method, path, sent] of closed) {
      const answer = await h.call(path, {
        method,
        headers: { ...h.headers, "content-type": "application/json" },
        ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
      })
      expect([method, path, answer.status]).toEqual([method, path, 404])
    }
    const facts = await (
      await h.call("/v1/new-thread", { headers: h.headers })
    ).json()
    expect(facts).toMatchObject({ facts: { addFolders: on } })
  }
  // A patch of the automations is the one patch of settings at the door.
  await h.allow(false)
  await h.post(
    "/v1/automations/settings",
    { pairedDevicesAddFolders: true },
    h.headers,
    "PATCH",
  )
  expect((await h.add(wanted)).status).toBe(403)
  expect(await h.list()).toEqual(before)
})

test("the refusal of a folder tells a phone more than the path it sent", async () => {
  const h = await folderSetup()
  await h.allow(true)
  const real = h.make("real folder")
  writeFileSync(join(h.temp, "file"), "")
  symlinkSync(real, join(h.temp, "link"))
  const open = h.make("open")
  chmodSync(open, 0o777)
  const closed = h.make("closed")
  chmodSync(closed, 0o000)
  cleanups.push(() => chmodSync(closed, 0o700))
  const refused = async (folder: string) => {
    const answer = await h.add(folder)
    const { code, message } = (await answer.json()) as Record<string, string>
    expect([folder, answer.status]).toEqual([folder, 400])
    return { code, words: message?.replaceAll(folder, "PATH") ?? "" }
  }
  const missing = await refused(join(h.temp, "nothing"))
  expect(missing.code).toBe("folder_missing")
  expect(await refused(join(h.temp, "file"))).toEqual(missing)
  expect((await refused(join(h.temp, "link"))).words).not.toContain(real)
  const check = await refused(open)
  expect(check.words).not.toContain(h.temp)
  // Only root reads a folder with no read bit.
  if (process.getuid?.() !== 0) expect(await refused(closed)).toEqual(missing)
  for (const folder of ["/", "~", "~/", homedir(), "~other", "real folder"]) {
    await refused(folder)
  }
  // Over the limit of a path, and over the one of the body.
  for (const size of [4097, 9000]) {
    expect((await refused("/".padEnd(size, "a"))).words).toContain("too long")
  }
  // The keys of the owner, a folder that holds some, and the store.
  const home = await refused(join(homedir(), ".config"))
  expect(["folder_private", "folder_missing"]).toContain(home.code ?? "")
  expect(await h.list()).toEqual([])

  // A space, a slash at the end and a second add of the same folder.
  for (const folder of [real, `${real}/`, `~${real.slice(homedir().length)}`]) {
    const answer = await h.add(folder)
    expect([folder, answer.status]).toEqual([folder, 200])
  }
  expect(await h.list()).toMatchObject([{ folder: real, trusted: true }])
  // A body that takes a mark back is not an add.
  const back = { folder: real, trust: false }
  expect((await h.post("/v1/repositories", back, h.headers)).status).toBe(400)
  expect(await h.list()).toMatchObject([{ folder: real, trusted: true }])
})

test("a page of another origin adds a folder from my browser", async () => {
  const h = await folderSetup()
  await h.allow(true)
  const folder = h.make("wanted")
  const HOME = "https://home.example.com"
  await h.socket("PUT", "/v1/home", { home: HOME })
  const bearer = h.phone.cookie.slice(h.phone.cookie.indexOf("=") + 1)
  for (const origin of ["https://evil.example", "null", HOME]) {
    expect((await h.add(folder, { origin })).status).toBe(403)
    const own = { origin, authorization: `Bearer ${bearer}` }
    expect((await h.add(folder, own)).status).toBe(403)
    const asked = await h.call("/v1/repositories", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST" },
    })
    expect(asked.headers.get("access-control-allow-methods")).toBeNull()
  }
  // A form of another site: no JSON type. Then a cookie with no origin.
  expect((await h.add(folder, { "content-type": "text/plain" })).status).toBe(
    415,
  )
  const nameless = await h.post(
    "/v1/repositories",
    { folder, trust: true },
    { cookie: h.phone.cookie },
  )
  expect(nameless.status).toBe(403)
  const stranger = await h.post(
    "/v1/repositories",
    { folder, trust: true },
    { origin: ORIGIN },
  )
  expect(stranger.status).toBe(401)
  expect(await h.list()).toEqual([])
})

test("a phone adds a folder after I turned the switch off or removed it", async () => {
  const h = await folderSetup()
  const folder = h.make("wanted")
  const late = (stop: () => Promise<unknown>) => async () => {
    await h.allow(true)
    const { body, finish } = halfBody({ folder, trust: true })
    const answer = h.call("/v1/repositories", {
      method: "POST",
      headers: { ...h.headers, "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit & { headers: Record<string, string> })
    // The door holds the first half now.
    await Bun.sleep(50)
    await stop()
    finish()
    return (await answer).status
  }
  expect(await late(() => h.allow(false))()).toBe(403)
  expect(
    await late(() => h.socket("DELETE", `/v1/devices/${h.phone.id}`))(),
  ).toBe(401)
  expect(await h.list()).toEqual([])
})

test("a phone with no session gets data with the page, or gets no page to pair on", async () => {
  const h = setup()
  await h.on()
  // The path of a pairing link, and a thread that the phone had open.
  for (const path of ["/pair", `/threads/${crypto.randomUUID()}`]) {
    const page = await h.call(path)
    expect([path, page.status]).toEqual([path, 200])
    expect(page.headers.get("cache-control")).toBe("no-cache")
    expect(page.headers.get("content-security-policy")).toContain(
      "connect-src 'self'",
    )
    const html = await page.text()
    expect(html).toContain(`name="tiller-source" content="runner"`)
    expect(html).not.toContain("test mac")
  }
  const script = await h.call("/assets/app-1a2b.js")
  expect(await script.text()).toBe("app()")
  expect(script.headers.get("cache-control")).toContain("immutable")

  // The page never answers in place of data or of a file, and only the files
  // of the build answer: `runner.db` sits beside the folder of the build.
  for (const [path, status] of [
    ["/v1/new-thread", 401],
    ["/v1/threads", 401],
    ["/v1/terminals/a", 404],
    ["/api/events", 404],
    ["/assets/old-9z.js", 404],
    ["/assets/%2e%2e/%2e%2e/runner.db", 404],
    ["/..%2frunner.db", 404],
  ] as const) {
    const answer = await h.call(path)
    expect([path, answer.status]).toEqual([path, status])
    expect(await answer.json()).toHaveProperty("code")
  }
})

// "The mark of my repository is two letters on my phone." And: "an SVG in a
// repository that an agent works in runs its script as a page of my door."
test("a phone gets no icon of my repository, or one that runs as a page", async () => {
  const h = setup()
  await h.on()
  const { cookie } = await h.phone()
  const repository = (name: string) => {
    const folder = mkdtempSync(join(markableTempdir(), "runner-door-repo-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    writeFileSync(
      join(folder, "favicon.svg"),
      `<svg><title>${name}</title></svg>`,
    )
    for (const args of [
      ["init", "-q"],
      ["remote", "add", "origin", `https://github.com/acme/${name}.git`],
      ["add", "favicon.svg"],
    ]) {
      expect(Bun.spawnSync(["git", "-C", folder, ...args]).exitCode).toBe(0)
    }
    return folder
  }
  repository("unknown")
  const added = await h.socket("POST", "/v1/repositories", {
    folder: repository("widgets"),
    trust: true,
  })
  expect(added.status).toBe(200)

  const path = "/v1/repository-icon?repository="
  const icon = await h.call(`${path}Acme/Widgets`, { headers: { cookie } })
  expect(icon.status).toBe(200)
  expect(await icon.text()).toBe("<svg><title>widgets</title></svg>")
  expect(icon.headers.get("content-type")).toBe("image/svg+xml")
  expect(icon.headers.get("content-disposition")).toStartWith("attachment")
  expect(icon.headers.get("x-content-type-options")).toBe("nosniff")
  expect(icon.headers.get("content-security-policy")).toContain("sandbox")

  const answer = async (query: string, headers = { cookie }) =>
    (await h.call(`${path}${query}`, { headers })).status
  expect(await answer("acme/unknown")).toBe(404)
  expect(await answer("")).toBe(400)
  expect((await h.call(`${path}acme/widgets`)).status).toBe(401)
})

// The door serves only the paths of its list, so a new path is a 404 there.
test("the phone cannot open a diff", async () => {
  const h = setup()
  await h.on()
  const { cookie } = await h.phone()
  const folder = mkdtempSync(join(markableTempdir(), "runner-door-repo-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0)
  writeFileSync(join(folder, "notes.md"), "n\n")
  await h.core.repositories.add(folder, true)
  const thread = crypto.randomUUID()
  const made = await h.socket("POST", `/v1/threads/${thread}/commands`, {
    ...create(thread),
    place: { folder },
  })
  expect(await made.json()).toMatchObject({ state: "accepted" })

  const path = `/v1/threads/${thread}/diff?view=uncommitted&path=notes.md`
  const answer = await h.call(path, { headers: { cookie } })
  expect(answer.status).toBe(200)
  expect(await answer.json()).toMatchObject({ diff: "@@ -0,0 +1 @@\n+n\n" })
  expect((await h.call(path)).status).toBe(401)
})

// The bug: a phone gets the command line of an agent, which can hold a key, or
// the setup steps that only this computer approves.
test("a phone gets the arguments of an agent or the setup steps with the facts of a new thread", async () => {
  const h = setup()
  await h.on()
  const { cookie } = await h.phone()
  const agent = await h.socket("POST", "/v1/commands", {
    id: crypto.randomUUID(),
    type: "acp_agent.add",
    name: "Helper",
    command: "helper-that-is-not-here",
    args: ["--key", "k-invented"],
    env: { HELPER_TOKEN: "t-invented" },
  })
  expect(await agent.json()).toMatchObject({ state: "accepted" })
  const folder = mkdtempSync(join(markableTempdir(), "runner-door-setup-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0)
  mkdirSync(join(folder, ".tiller"))
  writeFileSync(
    join(folder, ".tiller/worktree.jsonc"),
    JSON.stringify({
      version: 1,
      setup: [{ name: "install", run: ["step-invented"] }],
    }),
  )
  const added = await h.socket("POST", "/v1/repositories", {
    folder,
    trust: true,
  })
  expect(added.status).toBe(200)

  // This computer gets both, so the phone could.
  const own = await Promise.all(
    ["/v1/providers", "/v1/repositories"].map(async (path) =>
      (await h.socket("GET", path)).text(),
    ),
  )
  expect(own.join()).toContain("k-invented")
  expect(own.join()).toContain("step-invented")

  const answer = await h.call("/v1/new-thread", { headers: { cookie } })
  expect(answer.status).toBe(200)
  const text = await answer.text()
  expect(text).not.toContain("invented")
  expect(text).not.toContain("HELPER_TOKEN")
  const { facts } = newThreadAnswerSchema.parse(JSON.parse(text))
  const helper = facts?.providers.find(({ label }) => label === "Helper")
  expect(helper).toBeDefined()
  expect(helper).not.toHaveProperty("agent")
  expect(facts?.repositories).toMatchObject([
    { trusted: true, setup: { steps: [] } },
  ])
})

// The bug: the numbers of a machine work in the Mac app and answer 404 on a
// phone, because the door has no line for them.
test("a phone cannot see how busy my machine is", async () => {
  const h = setup()
  await h.on()
  const { cookie } = await h.phone()
  const answer = await h.call("/v1/machine", { headers: { cookie } })
  expect(answer.status).toBe(200)
  const { runs, disk } = machineNumbersSchema.parse(await answer.json())
  expect(runs).toBe(0)
  expect(disk?.total).toBeGreaterThan(disk?.free ?? Infinity)
  expect((await h.call("/v1/machine")).status).toBe(401)
})

test("a page on another site sends a message to my agent through my browser", async () => {
  const h = setup()
  await h.on()
  const { cookie } = await h.phone()
  const thread = crypto.randomUUID()
  const path = `/v1/threads/${thread}/commands`
  const evil = "https://evil.example"
  const refused: Record<string, string>[] = [
    { cookie, origin: evil },
    { cookie, origin: "null" },
    { cookie },
    // A front or a client says that the origin is right.
    { cookie, origin: evil, "x-forwarded-host": "tiller.example.com" },
    { authorization: `Bearer ${cookie.split("=")[1]}`, origin: evil },
  ]
  for (const headers of refused) {
    expect((await h.post(path, create(thread), headers)).status).toBe(403)
  }
  // The type that a form can send.
  const form = await h.call(path, {
    method: "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "text/plain" },
    body: JSON.stringify(create(thread)),
  })
  expect(form.status).toBe(415)
  expect(h.core.thread(thread)).toBeNull()

  // A client that is no browser names no origin.
  const bearer = { authorization: `Bearer ${cookie.split("=")[1]}` }
  expect((await h.post(path, create(thread), bearer)).status).toBe(200)
})

const HOME = "https://home.example.com"

// "I opened a web page, and it read the threads of my second machine."
test("any site reads my second machine", async () => {
  const h = setup()
  await h.on()
  const phone = await h.phone()
  expect((await h.socket("PUT", "/v1/home", { home: HOME })).status).toBe(200)
  const shown = (answer: Response) => [
    answer.status,
    answer.headers.get("access-control-allow-origin"),
  ]
  const preflight = (path: string, origin: string, method = "GET") =>
    h.call(path, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": method,
        "access-control-request-headers": "authorization,protocol-version",
      },
    })

  // The page of the home pairs. Its credential is in the body, not in a cookie.
  const made = await h.socket("POST", "/v1/pairings", {})
  const { code } = runnerPairingSchema.parse(await made.json())
  const redeem = { code, kind: "device", client: "browser", name: "iPhone" }
  expect((await preflight("/v1/pair/redeem", HOME, "POST")).status).toBe(204)
  const evil = "https://evil.example"
  expect(
    shown(await h.post("/v1/pair/redeem", redeem, { origin: evil })),
  ).toEqual([403, null])
  const paired = await h.post("/v1/pair/redeem", redeem, { origin: HOME })
  expect(shown(paired)).toEqual([200, HOME])
  expect(paired.headers.get("set-cookie")).toBeNull()
  const { credential } = (await paired.json()) as { credential: string }
  const authorization = `Bearer ${credential}`

  const allowed = await preflight("/v1/threads/events", HOME)
  expect(shown(allowed)).toEqual([204, HOME])
  expect(allowed.headers.get("access-control-allow-headers")).toContain(
    "authorization",
  )
  const read = await h.call("/v1/automations", {
    headers: { authorization, origin: HOME },
  })
  expect(shown(read)).toEqual([200, HOME])
  expect(read.headers.get("access-control-expose-headers")).toContain(
    "Automations-Version",
  )
  expect(read.headers.get("access-control-allow-credentials")).toBeNull()
  const stream = await h.call("/v1/threads/events", {
    headers: { authorization, origin: HOME },
  })
  expect(shown(stream)).toEqual([200, HOME])

  // A cookie of this machine is no credential for the page of another one.
  expect(
    shown(
      await h.call("/v1/info", {
        headers: { cookie: phone.cookie, origin: HOME },
      }),
    ),
  ).toEqual([401, HOME])
  // The page of the home gets no path that the door does not serve.
  const closed = await preflight("/v1/home", HOME, "PUT")
  expect(closed.headers.get("access-control-allow-methods")).toBeNull()
  // A third site, also with a credential that works.
  for (const origin of [evil, "null", `${HOME}.evil.example`]) {
    expect(shown(await preflight("/v1/info", origin))).toEqual([404, null])
    const held: Record<string, string>[] = [
      { authorization },
      { cookie: phone.cookie },
    ]
    for (const headers of held) {
      expect(
        shown(await h.call("/v1/info", { headers: { ...headers, origin } })),
      ).toEqual([403, null])
    }
  }

  // Before a pairing, only the versions. No name and no id of the machine.
  const versions = await h.call("/v1/pair/versions", {
    headers: { origin: HOME },
  })
  expect(shown(versions)).toEqual([200, HOME])
  expect(await versions.json()).toEqual({
    versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
  })
  expect(
    shown(await h.call("/v1/pair/versions", { headers: { origin: evil } })),
  ).toEqual([403, null])

  // With no home, the stream that it holds ends too.
  expect((await h.socket("PUT", "/v1/home", { home: null })).status).toBe(200)
  await ended(stream)
  expect(
    shown(
      await h.call("/v1/info", { headers: { authorization, origin: HOME } }),
    ),
  ).toEqual([403, null])
})

// "I removed the machine on my phone, and its credential still worked there."
test("a device that leaves keeps its access, or takes another one with it", async () => {
  const h = setup()
  await h.on()
  const leaves = await h.phone()
  const stays = await h.phone()
  const leave = (headers: Record<string, string>, path = "current") =>
    h.call(`/v1/devices/${path}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", ...headers },
    })
  const read = async (cookie: string) =>
    (await h.call("/v1/info", { headers: { cookie } })).status
  // No page of another site signs it out, and it cannot remove another one.
  expect((await leave({ cookie: leaves.cookie })).status).toBe(403)
  const own = { cookie: leaves.cookie, origin: ORIGIN }
  expect((await leave(own, stays.id)).status).toBe(404)
  const stream = await h.call("/v1/threads/events", {
    headers: { cookie: leaves.cookie },
  })
  expect((await leave(own)).status).toBe(204)
  await ended(stream)
  expect(await read(leaves.cookie)).toBe(401)
  expect(await read(stays.cookie)).toBe(200)
})

// "A stolen phone signs pushes in my name, and opens my page to its own site."
test("the door gives the private push key to a device", async () => {
  const log = spyOn(console, "log")
  cleanups.push(() => log.mockRestore())
  const h = setup()
  await h.on()
  await h.socket("PUT", "/v1/home", { home: HOME })
  const { cookie } = await h.phone()
  const keys = pushKeysSchema.parse(
    await (await h.socket("GET", "/v1/push/keys")).json(),
  )

  const site = { key: "x", origin: "https://evil.example" }
  const paths: [string, string, unknown?][] = [
    ["GET", "/v1/push/keys"],
    ["GET", "/v1/home"],
    ["PUT", "/v1/home", { home: "https://evil.example", push: keys }],
    ["PUT", "/v1/door/machines", site],
    ["GET", "/v1/push/apple-key"],
    ["PUT", "/v1/push/apple-key", { key: "x", keyId: "x", teamId: "x" }],
    ["DELETE", "/v1/push/apple-key"],
    ["POST", "/v1/push/apple-key/test"],
    ["PUT", "/v1/push/relay", { on: true }],
  ]
  for (const origin of [ORIGIN, HOME]) {
    const headers = {
      authorization: `Bearer ${cookie.split("=")[1]}`,
      origin,
      "content-type": "application/json",
    }
    for (const [method, path, body] of paths) {
      const answer = await h.call(path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      expect([path, answer.status]).toEqual([path, 404])
    }
    const state = await (await h.call("/v1/push", { headers })).text()
    expect(state).toContain(keys.publicKey)
    expect(state).not.toContain(keys.privateKey)
  }
  const again = await h.socket("PUT", "/v1/home", { push: keys })
  expect(await again.text()).not.toContain(keys.privateKey)
  expect(JSON.stringify(log.mock.calls)).not.toContain(keys.privateKey)
})

// "A script in the page sent my threads to a site that I never added."
test("the page may send data to a site that I did not add", async () => {
  const h = setup()
  await h.on()
  const allowed = async () => {
    const policy = (await h.call("/")).headers.get("content-security-policy")
    return policy?.split("; ").find((part) => part.startsWith("connect-src"))
  }
  const put = (origin: string | null, key = "ssh:m1") =>
    h.socket("PUT", "/v1/door/machines", { key, origin })
  expect(await allowed()).toBe("connect-src 'self'")
  expect((await put("https://build.example.com:8443")).status).toBe(200)
  for (const origin of [
    "https://*",
    "https://*.example.com",
    "https://a.example;script-src",
    "https://a.example, https://b.example",
    "https:",
    "*",
  ]) {
    expect([origin, (await put(origin, "x")).status]).toEqual([origin, 400])
  }
  await h.restart()
  expect(await allowed()).toBe(
    "connect-src 'self' https://build.example.com:8443",
  )
  // A machine that moved has one address, and a removed one has none.
  await put("https://moved.example.com")
  expect(await allowed()).toBe("connect-src 'self' https://moved.example.com")
  await put(null)
  expect(await allowed()).toBe("connect-src 'self'")
})

test("the phone cannot pause an automation, and it can widen what one may do", async () => {
  const h = setup()
  await h.on()
  await h.core.ready
  const { cookie } = await h.phone()
  const headers = { cookie, origin: ORIGIN }
  const json = { ...headers, "content-type": "application/json" }
  const path = "/v1/automations"
  const daily = {
    kind: "run",
    name: "Morning report",
    prompt: "Report.",
    madeBy: { kind: "page" },
    runner: h.core.id,
    provider: "claude",
    model: "claude-haiku-5-5",
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 * * *", timeZone: "UTC" },
    },
  }
  const made = await h.post(path, daily, headers)
  expect(made.status).toBe(201)
  const { id } = (await made.json()) as { id: string }

  // The page sends an act with no body.
  const act = (method: string, part: string, more = json) =>
    h.call(`${path}/${id}${part}`, { method, headers: more })
  const evil = { ...json, origin: "https://evil.example" }
  expect((await act("POST", "/pause", evil)).status).toBe(403)
  for (const [method, part] of [
    ["POST", "/pause"],
    ["POST", "/resume"],
    ["POST", "/run"],
    ["GET", "/runs"],
    ["DELETE", "/note"],
    ["DELETE", ""],
    ["POST", "/restore"],
    ["GET", ""],
  ] as const) {
    expect([part, (await act(method, part)).status]).toEqual([part, 200])
  }

  const settings = (body: unknown) =>
    h.post(`${path}/settings`, body, headers, "PATCH")
  expect((await settings({ limits: { active: 5 } })).status).toBe(200)
  const wide = { modes: { claude: "bypassPermissions" } }
  expect((await settings(wide)).status).toBe(403)
  const place = { worktree: { main: "/etc", base: "abc" } }
  const forged = await h.post(path, { ...daily, name: "b", place }, headers)
  expect(forged.status).toBe(400)
})

test("a removed phone keeps its open thread stream", async () => {
  const h = setup()
  await h.on()
  const lost = await h.phone()
  const kept = await h.phone()
  const thread = crypto.randomUUID()
  await h.post(`/v1/threads/${thread}/commands`, create(thread), {
    cookie: lost.cookie,
    origin: ORIGIN,
  })
  const open = (cookie: string) =>
    h.call(`/v1/threads/${thread}/events`, { headers: { cookie } })
  // One phone cannot take more than its share of the connections.
  const streams = await Promise.all(
    Array.from({ length: DOOR_STREAM.max }, () => open(lost.cookie)),
  )
  expect(new Set(streams.map((one) => one.status))).toEqual(new Set([200]))
  expect((await open(lost.cookie)).status).toBe(429)
  const other = await open(kept.cookie)
  let otherEnded = false
  const otherEnd = ended(other).then(() => (otherEnded = true))

  const ends = streams.map(ended)
  await h.socket("DELETE", `/v1/devices/${lost.id}`)
  await Promise.all(ends)
  expect((await open(lost.cookie)).status).toBe(401)
  expect(otherEnded).toBe(false)

  // The owner turns the door off.
  await h.door({ on: false })
  await otherEnd
})

test("a phone that I removed starts an agent with a command that it half sent", async () => {
  const h = setup()
  await h.on()
  /** Sends half of a create, acts, then sends the rest. */
  const cut = async (cookie: string, act: () => Promise<unknown>) => {
    const thread = crypto.randomUUID()
    const half = halfBody(create(thread))
    const answer = h
      .call(`/v1/threads/${thread}/commands`, {
        method: "POST",
        body: half.body,
        headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      })
      .then(
        ({ status }) => status,
        () => "reset",
      )
    // The door checks the credential, then waits for the body.
    await Bun.sleep(200)
    await act()
    half.finish()
    return { status: await answer, thread }
  }

  const kept = await h.phone()
  const whole = await cut(kept.cookie, async () => {})
  expect(whole.status).toBe(200)

  const lost = await h.phone()
  const removed = await cut(lost.cookie, () =>
    h.socket("DELETE", `/v1/devices/${lost.id}`),
  )
  expect(removed.status).toBe(401)
  expect(h.core.thread(removed.thread)).toBeNull()

  const moved = await cut(kept.cookie, () =>
    h.door({ origin: "https://other.example.com" }),
  )
  expect(moved.status).not.toBe(200)
  expect(h.core.thread(moved.thread)).toBeNull()
})

test("a stranger who holds redeems open keeps my phone from pairing", async () => {
  const h = setup()
  await h.on()
  const statuses: string[] = []
  // Plain sockets, because `fetch` of Bun has at most 256 requests open.
  const halves = Array.from({ length: DOOR_REDEEMS + 2 }, () => {
    const socket = connect(h.port, "127.0.0.1")
    cleanups.push(() => {
      socket.destroy()
    })
    socket.on("error", () => undefined)
    socket.once("data", (bytes) => {
      statuses.push(String(bytes).split(" ")[1] ?? "")
    })
    socket.write(
      [
        "POST /v1/pair/redeem HTTP/1.1",
        "Host: tiller.example.com",
        `Protocol-Version: ${PROTOCOL_VERSION}`,
        "Content-Type: application/json",
        "Content-Length: 40",
        "",
        '{ "code": "ZZZZ',
      ].join("\r\n"),
    )
    return socket
  })
  // Those over the cap end now, long before the limit of a slow body.
  while (statuses.length < 2) await Bun.sleep(10)
  expect(statuses).toEqual(["429", "429"])
  await h.phone()
  for (const socket of halves) socket.destroy()
})

test("another program holds the port, and the door says that it is on", async () => {
  const h = setup()
  const blocker = Bun.serve({
    hostname: "127.0.0.1",
    port: h.port,
    fetch: () => new Response(),
  })
  cleanups.push(() => blocker.stop(true))
  expect(await h.on()).toMatchObject({ on: true, state: "port_taken" })
  await blocker.stop(true)
  expect(await h.door({})).toMatchObject({ on: true, state: "on" })
})

// The bug: Settings showed the address of Tailscale as the public address, and
// Tailscale forwarded nothing there.
test("Tailscale made no rule, and the phone access is on at its address", async () => {
  // No DNS server knows this name, so nothing answers there.
  const name = "mac.tail1234.invalid"
  const origin = `https://${name}`
  const bin = mkdtempSync(join(tmpdir(), "runner-tailscale-"))
  cleanups.push(() => rmSync(bin, { recursive: true, force: true }))
  const command = join(bin, "tailscale")
  const h = setup(() => ({ file: command, typed: "tailscale" }))
  const write = (file: string, value: unknown) =>
    writeFileSync(join(bin, file), JSON.stringify(value))
  write("status", {
    BackendState: "Running",
    Self: { DNSName: `${name}.` },
    CertDomains: [name],
  })
  write("none", {})
  write("rule", {
    TCP: { 443: { HTTPS: true } },
    Web: {
      [`${name}:443`]: {
        Handlers: { "/": { Proxy: `http://127.0.0.1:${h.port}` } },
      },
    },
  })
  /** The command ends with 0 each time. With `works`, it also does its work. */
  const install = (works: boolean) =>
    writeFileSync(
      command,
      `#!/bin/sh
cd "${bin}"
case "$*" in
"status --json --peers=false") cat status ;;
"serve status --json") cat now 2>/dev/null || cat none ;;
"serve --bg ${h.port}") ${works ? "cp rule now" : ":"} ;;
"serve --https=443 --set-path=/ off") ${works ? "cp none now" : ":"} ;;
*) exit 1 ;;
esac
`,
      { mode: 0o755 },
    )
  const serve = async (on: boolean) => {
    const answer = await h.socket("POST", "/v1/door/tailscale", { on })
    expect(answer.status).toBe(200)
    return doorServeSchema.parse(await answer.json())
  }

  await h.door({ port: h.port })
  install(false)
  const refused = await serve(true)
  expect(refused.problem).not.toBeNull()
  expect(refused.door).toMatchObject({ on: false, origin: null })

  install(true)
  const served = await serve(true)
  expect(served.problem).toBeNull()
  expect(served.door).toMatchObject({ on: true, origin, state: "on" })

  // The rule went away outside of tiller, and the stored address is dead.
  copyFileSync(join(bin, "none"), join(bin, "now"))
  const print = () => undefined
  await runPhone(["off"], { socket: h.path(), print })
  await runPhone(["on"], { socket: h.path(), print })
  expect(readFileSync(join(bin, "now"), "utf8")).toContain(name)

  // The rule stays, so the address does too.
  install(false)
  expect((await serve(false)).door).toMatchObject({ on: true, origin })
  install(true)
  expect((await serve(false)).door).toMatchObject({ on: false, origin: null })

  // The address of my own proxy is never replaced.
  await h.on()
  expect((await serve(true)).door).toMatchObject({ on: true, origin: ORIGIN })
  expect((await serve(false)).door).toMatchObject({ on: true, origin: ORIGIN })
})
