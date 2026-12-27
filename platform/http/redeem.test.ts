// The redeem of a pairing and the sign out of a browser (sign-in spec 5.3 and
// 5.5, issue 05). The bugs: the session cookie loses an attribute that keeps
// it from a script or from another host. A GET, as a link preview bot sends,
// uses the code. A guess passes the limit. A page of another site signs the
// owner out.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createPairing } from "../access/pairing"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { SESSION_COOKIE } from "./guards"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { ApiError } from "./api-types"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let root: string
let base: string
let startAnother: () => HttpServer

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  root = await mkdtemp(join(tmpdir(), "redeem-test-"))
  await writeFile(join(root, "index.html"), "<!doctype html><p>app</p>")
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  const registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  startAnother = () =>
    startServer({
      config,
      deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
      staticDir: root,
      port: 0,
    })
  server = startAnother()
  base = `http://127.0.0.1:${server.port}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  await rm(root, { recursive: true, force: true })
})

function send(
  method: string,
  path: string,
  options: {
    body?: unknown
    headers?: Record<string, string>
    to?: string
  } = {},
): Promise<Response> {
  return fetch(new URL(path, options.to ?? base), {
    method,
    headers: {
      origin: base,
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

async function codeOf(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as Partial<ApiError>
  return body.error?.code
}

const browser = (code: string) => ({
  code,
  kind: "device",
  client: "browser",
  name: "Safari on iPhone",
})

async function newCode(kind: "device" | "runner" = "device") {
  return (await createPairing(db, { kind, createdBy: null })).code
}

/** The `name=value` and the attributes of one `Set-Cookie` header. */
function cookieParts(header: string | null) {
  const [pair = "", ...attributes] = (header ?? "").split(/;\s*/)
  const at = pair.indexOf("=")
  return {
    name: pair.slice(0, at),
    value: pair.slice(at + 1),
    attributes: attributes.toSorted(),
  }
}

// Issue 05, test 3, and the cookie of spec 5.5 attribute by attribute.
test("the session cookie is set without HttpOnly or with a Domain", async () => {
  const logged: unknown[][] = []
  const spies = (["log", "info", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args)
    }),
  )
  const code = await newCode()
  // A typed code: lowercase, with dashes and spaces.
  const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4, 8)} ${code.slice(8)}`
  const response = await send("POST", "/v1/pair/redeem", {
    body: browser(typed),
  })
  for (const spy of spies) spy.mockRestore()
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  const header = response.headers.get("set-cookie")
  const cookie = cookieParts(header)
  expect(cookie.name).toBe(SESSION_COOKIE)
  expect(cookie.value).toMatch(/^agd_[A-Za-z0-9_-]{43}$/)
  // Exactly these, so a missing, a changed and an extra attribute each fail.
  expect(cookie.attributes).toEqual(
    [
      "Path=/",
      "Secure",
      "HttpOnly",
      "SameSite=Strict",
      "Max-Age=34560000",
    ].toSorted(),
  )
  // A browser gets no credential in the body: a script could read it there.
  const body = (await response.json()) as Record<string, unknown>
  expect(body).toEqual({ id: expect.any(String), kind: "device" })
  expect(JSON.stringify(logged)).not.toContain(cookie.value.slice(4))
  expect(JSON.stringify(logged)).not.toContain(code)

  // The cookie works, and the same code fails the second time.
  const read = await send("GET", "/api/agents", {
    headers: { cookie: `${cookie.name}=${cookie.value}` },
  })
  expect(read.status).toBe(200)
  const again = await send("POST", "/v1/pair/redeem", { body: browser(code) })
  expect([again.status, await codeOf(again)]).toEqual([400, "pairing_invalid"])

  // A page of a browser that asks for the credential in the body gets 400,
  // and the code still works (issue 07, item 8).
  const macCode = await newCode()
  const asMac = { ...browser(macCode), client: "mac-app", name: "Mac app" }
  const fromPage = await send("POST", "/v1/pair/redeem", {
    body: asMac,
    headers: { "sec-fetch-site": "same-origin" },
  })
  expect([fromPage.status, await codeOf(fromPage)]).toEqual([
    400,
    "bad_request",
  ])

  // The Mac app and a runner get the credential in the body, and no cookie.
  // The `net.fetch` of Electron sends `Sec-Fetch-Site: none`.
  const mac = await send("POST", "/v1/pair/redeem", {
    body: asMac,
    headers: { "sec-fetch-site": "none" },
  })
  expect(mac.headers.get("set-cookie")).toBeNull()
  expect(await mac.json()).toEqual({
    id: expect.any(String),
    kind: "device",
    credential: expect.stringMatching(/^agd_/),
  })
  const runner = await send("POST", "/v1/pair/redeem", {
    body: {
      code: await newCode("runner"),
      kind: "runner",
      runner: { id: "mac-studio-1", name: "Mac Studio" },
    },
  })
  expect(runner.headers.get("set-cookie")).toBeNull()
  expect(await runner.json()).toMatchObject({
    kind: "runner",
    credential: expect.stringMatching(/^agr_/),
  })
})

// Issue 05, test 4. Spec 5.3: a GET that redeems lets a link preview bot use
// the code before the owner opens the link.
test("a redeem with GET uses the code", async () => {
  const code = await newCode()
  for (const method of ["GET", "HEAD"]) {
    const response = await send(
      method,
      `/v1/pair/redeem?code=${code}&kind=device&client=browser&name=Bot`,
    )
    expect([method, response.status]).toEqual([method, 401])
    expect(response.headers.get("set-cookie")).toBeNull()
  }
  const redeem = await send("POST", "/v1/pair/redeem", { body: browser(code) })
  expect(redeem.status).toBe(200)
})

test("a sign out from another origin removes the device", async () => {
  const redeem = await send("POST", "/v1/pair/redeem", {
    body: browser(await newCode()),
  })
  const { name, value } = cookieParts(redeem.headers.get("set-cookie"))
  const cookie = `${name}=${value}`
  const signOut = (origin: string) =>
    send("DELETE", "/v1/devices/current", { headers: { cookie, origin } })

  // The Origin check of each state change that carries the cookie.
  const evil = await signOut("https://evil.example.net")
  expect([evil.status, await codeOf(evil)]).toEqual([403, "forbidden"])
  expect(
    (await send("GET", "/api/agents", { headers: { cookie } })).status,
  ).toBe(200)

  const out = await signOut(base)
  expect(out.status).toBe(204)
  expect(cookieParts(out.headers.get("set-cookie"))).toEqual({
    name: SESSION_COOKIE,
    value: "",
    attributes: [
      "HttpOnly",
      "Max-Age=0",
      "Path=/",
      "SameSite=Strict",
      "Secure",
    ],
  })
  const after = await send("GET", "/api/agents", { headers: { cookie } })
  expect([after.status, await codeOf(after)]).toEqual([401, "signin_required"])
})

// Spec 5.3, item 6. A service of its own, so the failures of the other tests
// do not count, and its limit does not refuse them.
test("a guess of the code passes the limit of failed redeems", async () => {
  const own = startAnother()
  try {
    const to = `http://127.0.0.1:${own.port}`
    const redeem = (code: string) =>
      send("POST", "/v1/pair/redeem", {
        body: browser(code),
        to,
        headers: { origin: to },
      })
    const code = await newCode()
    for (let index = 0; index < 10; index += 1) {
      expect(await codeOf(await redeem("0000-0000-0000"))).toBe(
        "pairing_invalid",
      )
    }
    // A right code too fails while the limit holds.
    const limited = await redeem(code)
    expect([limited.status, await codeOf(limited)]).toEqual([
      429,
      "pairing_limit",
    ])
    expect(limited.headers.get("set-cookie")).toBeNull()
  } finally {
    await own.stop()
  }
})
