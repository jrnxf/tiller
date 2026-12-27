// The proof on each request (sign-in spec 5.9). The bugs: a route answers a
// request with no credential, from loopback too, where the reverse proxy
// connects for each browser. A runner credential reads a thread. A page of
// another site changes state with the cookie of the owner. A page with no
// cookie starts reads that each fail with 401.

import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { SESSION_COOKIE } from "./guards"
import { json } from "./router"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

import type { ApiError } from "./api-types"

const runsToken = "fedcba9876543210".repeat(4)
const ticketsToken = "0123456789abcdef".repeat(4)

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let root: string
let base: string
let origin: string
let device: SignedIn
let runner: SignedIn

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  root = await mkdtemp(join(tmpdir(), "sign-in-test-"))
  await mkdir(join(root, "assets"))
  await writeFile(join(root, "index.html"), "<!doctype html><p>app</p>")
  await writeFile(join(root, "assets", "app-abc.js"), "console.log(1)")
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
    RUNS_API_TOKEN: runsToken,
    TICKETS_API_TOKEN: ticketsToken,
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
  const whoami = ({ credentialId }: { credentialId: string | null }) =>
    json({ credentialId })
  server = startServer({
    config,
    deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
    staticDir: root,
    port: 0,
    routes: [
      { method: "GET", path: "/api/test/whoami", handler: whoami },
      { method: "POST", path: "/api/test/whoami", handler: whoami },
      // A runner path, as the line path of a later issue.
      {
        method: "GET",
        path: "/v1/test/line",
        runnerPath: true,
        handler: whoami,
      },
    ],
  })
  base = `http://127.0.0.1:${server.port}`
  origin = base
  device = await signIn(db)
  runner = await signIn(db, { runner: "mac-studio-1" })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  await rm(root, { recursive: true, force: true })
})

const id = "00000000-0000-4000-8000-000000000000"

/** Sends a request as the loopback peer, to a route of the hub. */
async function send(
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const body = method === "GET" || method === "HEAD" ? undefined : "{}"
  return fetch(new URL(path, base), {
    method,
    headers: {
      origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body,
  })
}

async function codeOf(response: Response): Promise<string | undefined> {
  const text = await response.text()
  try {
    return (JSON.parse(text) as ApiError).error.code
  } catch {
    return undefined
  }
}

/** Each route of the service, with its params filled in. */
function routeTable() {
  return server.router.list().map((route) => ({
    route,
    name: `${route.method} ${route.path}`,
    path: route.path.replaceAll(/:[A-Za-z]+/g, id),
  }))
}

test("a route with no public mark answers a request with no credential", async () => {
  const answered: string[] = []
  const publicRoutes: string[] = []
  const runnerRoutes: string[] = []
  const sharedRoutes: string[] = []
  for (const { route, name, path } of routeTable()) {
    const response = await send(route.method, path)
    const code = await codeOf(response)
    if (route.runnerPath === true) runnerRoutes.push(name)
    if (route.acceptsRunner === true) sharedRoutes.push(name)
    if (route.public === true) {
      publicRoutes.push(name)
      // The webhook route answers 401 itself, to a delivery with no
      // signature.
      expect([name, code]).not.toEqual([name, "signin_required"])
    } else if (response.status !== 401 || code !== "signin_required") {
      answered.push(`${name}: ${response.status} ${code}`)
    }
  }
  expect(answered).toEqual([])
  // The public paths of sign-in spec 5.9, and no others. A new public mark
  // fails here until the spec names it.
  expect(publicRoutes.toSorted()).toEqual([
    "GET /v1/info",
    "POST /hooks/:agent",
    "POST /v1/pair/redeem",
  ])
  // The runner paths of sign-in spec 5.9, and no others: a runner credential
  // reaches these alone. A new runner path fails here until the spec names it.
  expect(runnerRoutes.toSorted()).toEqual([
    "DELETE /v1/runners/current",
    "GET /v1/runner/files/:sha256",
    "GET /v1/runner/line",
    "GET /v1/test/line",
    "PUT /v1/runner/files/:sha256",
  ])
  // The paths that take a runner beside a device: the automations alone.
  expect(sharedRoutes.length).toBeGreaterThan(0)
  expect(
    sharedRoutes.filter((name) => !name.includes(" /v1/automations")),
  ).toEqual([])
  // The file paths of a device (hub copy issue 11) are in the walk above, so
  // each answered 401 with no credential.
  const names = routeTable().map((row) => row.name)
  expect(names).toContain("POST /v1/attachments")
  expect(names).toContain("GET /v1/attachments/:id")

  // A path or a method with no route tells nothing without a credential.
  for (const [method, path] of [
    ["GET", "/api/nope"],
    ["GET", "/v1/nope"],
    ["DELETE", "/api/agents"],
    ["POST", "/runs"],
  ] as const) {
    const response = await send(method, path)
    expect([method, path, response.status]).toEqual([method, path, 401])
  }

  // The files of the web build hold no data.
  for (const path of ["/", "/runs", "/assets/app-abc.js"]) {
    expect((await send("GET", path)).status).toBe(200)
  }
  const info = await send("GET", "/v1/info")
  expect(await info.json()).toEqual({
    kind: "hub",
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    // The host of PUBLIC_ORIGIN, never the name of the machine.
    name: "tiller.example.com",
    versions: { min: expect.any(Number), max: expect.any(Number) },
  })
  // A health monitor that sends HEAD gets the public read, and only it.
  const head = await send("HEAD", "/v1/info")
  expect([head.status, await head.text()]).toEqual([200, ""])
  expect((await send("HEAD", "/api/agents")).status).toBe(401)
})

test("a request from loopback needs no credential", async () => {
  const read = (headers: Record<string, string>) =>
    send("GET", "/api/test/whoami", headers)
  const removed = await signIn(db)
  await db.query("DELETE FROM access_credentials WHERE id = $1", [removed.id])
  // The secret with its last character changed.
  const changed = `${device.secret.slice(0, -1)}${device.secret.endsWith("A") ? "B" : "A"}`
  const refused: Record<string, string>[] = [
    {},
    { cookie: "other=1" },
    { cookie: `${SESSION_COOKIE}=` },
    { cookie: `${SESSION_COOKIE}=agd_short` },
    { cookie: `${SESSION_COOKIE}=${device.secret}x` },
    // A removed credential, as a cookie and as a bearer.
    { cookie: removed.cookie },
    { authorization: removed.authorization },
    { authorization: "Bearer" },
    { authorization: `Bearer ${changed}` },
  ]
  for (const headers of refused) {
    const response = await read(headers)
    expect([headers, response.status]).toEqual([headers, 401])
    expect(await codeOf(response)).toBe("signin_required")
  }

  // The handler gets the id of the credential, never its secret.
  const proven: Record<string, string>[] = [
    { cookie: device.cookie },
    { cookie: `a=1; ${device.cookie}; b=2` },
    { authorization: device.authorization },
  ]
  for (const headers of proven) {
    const response = await read(headers)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ credentialId: device.id })
  }

  // The tokens of today work on their marked routes only, and a handler gets
  // no credential id for them.
  const runs = await send("GET", "/api/runs", {
    authorization: `Bearer ${runsToken}`,
  })
  expect(runs.status).toBe(200)
  const lists = await send("GET", "/api/ticket-lists", {
    authorization: `Bearer ${ticketsToken}`,
  })
  expect(lists.status).toBe(200)
  for (const token of [runsToken, ticketsToken]) {
    const response = await read({ authorization: `Bearer ${token}` })
    expect(response.status).toBe(403)
  }
})

test("a runner credential reads the thread list", async () => {
  const logged: unknown[][] = []
  const spies = (["log", "info", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args)
    }),
  )
  // The thread list of the protocol and of the console of today.
  for (const path of ["/v1/threads", "/api/threads"]) {
    const threads = await send("GET", path, {
      authorization: runner.authorization,
    })
    expect([path, threads.status]).toEqual([path, 403])
    expect(await codeOf(threads)).toBe("credential_kind")
  }

  // Each /api/ route, as a bearer and as a cookie.
  const answered: string[] = []
  for (const { route, name, path } of routeTable()) {
    if (!path.startsWith("/api/")) continue
    const sent: Record<string, string>[] = [
      { authorization: runner.authorization },
      { cookie: runner.cookie },
    ]
    for (const headers of sent) {
      const response = await send(route.method, path, headers)
      const code = await codeOf(response)
      if (response.status !== 403 || code !== "credential_kind") {
        answered.push(`${name}: ${response.status} ${code}`)
      }
    }
  }
  for (const spy of spies) spy.mockRestore()
  expect(answered).toEqual([])
  // No refusal logs the credential.
  expect(JSON.stringify(logged)).not.toContain(runner.secret.slice(4))

  // A runner holds its own paths and the public ones. A device holds no
  // runner path.
  const line = await send("GET", "/v1/test/line", {
    authorization: runner.authorization,
  })
  expect(await line.json()).toEqual({ credentialId: runner.id })
  const deviceLine = await send("GET", "/v1/test/line", {
    authorization: device.authorization,
  })
  expect(deviceLine.status).toBe(403)
  expect(await codeOf(deviceLine)).toBe("credential_kind")
  const info = await send("GET", "/v1/info", {
    authorization: runner.authorization,
  })
  expect(info.status).toBe(200)
})

test("a cookie request from another origin changes state", async () => {
  const change = (headers: Record<string, string>) =>
    send("POST", "/api/test/whoami", headers)
  for (const bad of ["https://evil.example.net", "null", `${origin}.evil`]) {
    const response = await change({ cookie: device.cookie, origin: bad })
    expect(response.status).toBe(403)
    expect(await codeOf(response)).toBe("forbidden")
  }
  // A cookie request with no Origin at all.
  const bare = await fetch(new URL("/api/test/whoami", base), {
    method: "POST",
    headers: { cookie: device.cookie, "content-type": "application/json" },
    body: "{}",
  })
  expect(bare.status).toBe(403)

  expect((await change({ cookie: device.cookie })).status).toBe(200)
  // A page of another site cannot set the bearer header, so a bearer request
  // skips the check.
  const bearer = await change({
    authorization: device.authorization,
    origin: "https://evil.example.net",
  })
  expect(bearer.status).toBe(200)
})

test("a page with no cookie starts preloads that fail", async () => {
  const linkOf = async (headers: Record<string, string>) =>
    (await send("GET", "/runs", headers)).headers.get("link")
  expect(await linkOf({})).toBeNull()
  expect(await linkOf({ cookie: `${SESSION_COOKIE}=agd_short` })).toBeNull()
  expect(await linkOf({ cookie: runner.cookie })).toBeNull()
  // The Mac app adds its bearer in the main process, and loads no page of
  // the hub.
  expect(await linkOf({ authorization: device.authorization })).toBeNull()

  const link = await linkOf({ cookie: device.cookie })
  expect(link).toContain("</api/agents>; rel=preload")
})
