import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliCompressSync, brotliDecompressSync } from "node:zlib"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { json } from "./router"
import { folderLabel } from "./routes/agents"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry, type Registry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type {
  AgentSourceFileResponse,
  AgentSourceResponse,
  ApiAgent,
  ApiError,
  ApiPlaceholder,
} from "./api-types"

const origin = "https://tiller.example.com"

let postgres: TestPostgres
let root: string
let staticDir: string
let server: HttpServer
let registry: Registry
let db: Db
let executor: Executor
let base: string
// Each request goes as a signed-in browser (sign-in spec 5.9), so these tests
// reach the routes. platform/http/sign-in.test.ts holds the proof itself.
let api: ReturnType<typeof fetchAs>

const hostHeader = { host: "tiller.example.com" }
const post = {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
}

async function errorOf(response: Response): Promise<ApiError> {
  return (await response.json()) as ApiError
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "http-test-"))
  staticDir = join(root, "dist")
  await mkdir(join(staticDir, "assets"), { recursive: true })
  await writeFile(join(staticDir, "index.html"), "<!doctype html><p>app</p>")
  await writeFile(join(staticDir, "assets", "app-abc.js"), "console.log(1)")
  await writeFile(
    join(staticDir, "assets", "app-abc.js.br"),
    brotliCompressSync("console.log(1)"),
  )
  await writeFile(join(root, "secret.txt"), "secret")
  registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  // The guard reads the credential of each request from Postgres.
  postgres = await startPostgres()
  await migrate(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: origin,
  })
  db = createDb(config.databaseUrl)
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  server = startServer({
    config,
    deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
    staticDir,
    port: 0,
    routes: [
      {
        method: "POST",
        path: "/api/dummy/:id",
        handler: async ({ request, params }) =>
          json({ id: params.id, body: await request.json() }),
      },
      {
        method: "POST",
        path: "/api/empty",
        handler: () => json({ ok: true }),
      },
      {
        method: "GET",
        path: "/api/big",
        handler: () =>
          json({ items: Array.from({ length: 1000 }, (_, i) => i) }),
      },
      {
        method: "GET",
        path: "/api/stream",
        handler: () => new Response("data: hi\n\n"),
      },
      {
        // Longer than the 10 s that Bun gives a quiet request by default.
        method: "GET",
        path: "/api/slow",
        handler: async () => {
          await Bun.sleep(13_000)
          return json({ ok: true })
        },
      },
      {
        method: "GET",
        path: "/api/boom",
        handler: () => {
          throw new Error("secret detail")
        },
      },
    ],
  })
  base = `http://127.0.0.1:${server.port}`
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server.stop()
  await executor.close()
  await db.close()
  await postgres.stop()
  await rm(root, { recursive: true, force: true })
})

describe("agent routes", () => {
  // The Home screen of an empty registry names this folder, so the owner
  // must see where to add a file, never a path that climbs out with "../".
  // A folder outside it gives null, so no full server path reaches a browser.
  test("the agents folder shows relative to the working folder only when it is inside it", () => {
    expect(folderLabel("/home/user/project/agents", "/home/user/project")).toBe(
      "agents/",
    )
    expect(
      folderLabel("/home/user/project/..agents", "/home/user/project"),
    ).toBe("..agents/")
    expect(folderLabel("/home/user/project", "/home/user/project")).toBe("./")
    expect(folderLabel("/srv/tiller/agents", "/home/user/project")).toBeNull()
    expect(folderLabel(undefined)).toBeNull()
  })

  test("GET /api/agents lists agents with a kind, and /api/agents/:id returns the fields the UI reads", async () => {
    const list = await api(`${base}/api/agents`)
    expect(list.status).toBe(200)
    expect(list.headers.get("content-type")).toContain("application/json")
    const { agents } = (await list.json()) as {
      agents: (ApiAgent | ApiPlaceholder)[]
    }
    const kinds = Object.fromEntries(agents.map((a) => [a.id, a.kind]))
    expect(kinds["fixture-agent"]).toBe("agent")
    expect(kinds["fixture-early"]).toBe("placeholder")

    const response = await api(`${base}/api/agents/fixture-agent`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      kind: "agent",
      id: "fixture-agent",
      file: "agents/fixture-agent/agent.ts",
      pool: "api",
      budget: { usdPerMonth: 1, atBudget: "queue" },
      triggers: [{ kind: "manual" }],
      tools: [{ name: "fixture.echo", effect: "read" }],
    })

    // A placeholder shows its place in the build order.
    const placeholder = await api(`${base}/api/agents/fixture-early`)
    expect(await placeholder.json()).toMatchObject({
      kind: "placeholder",
      id: "fixture-early",
      order: 1,
    })
  })

  test("GET /api/agents/:id/source lists the folder, and /source/file serves only a listed file", async () => {
    const response = await api(`${base}/api/agents/fixture-agent/source`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as AgentSourceResponse
    expect(body).toMatchObject({
      folder: "agents/fixture-agent",
      entry: "agents/fixture-agent/agent.ts",
      files: [
        {
          path: "agents/fixture-agent/agent.ts",
          language: "typescript",
          viewable: true,
        },
      ],
    })

    const file = await api(
      `${base}/api/agents/fixture-agent/source/file?path=${encodeURIComponent(body.entry)}`,
    )
    expect(file.status).toBe(200)
    expect(((await file.json()) as AgentSourceFileResponse).text).toBe(
      await Bun.file(
        join(
          import.meta.dir,
          "../../tests/fixtures/agents/fixture-agent/agent.ts",
        ),
      ).text(),
    )

    // A path that the list does not hold never reaches the disk, also when
    // it names a file of another agent or of the service.
    for (const path of [
      "agents/echo/agent.ts",
      "agents/fixture-agent/../echo/agent.ts",
      "package.json",
      "",
    ]) {
      const other = await api(
        `${base}/api/agents/fixture-agent/source/file?path=${encodeURIComponent(path)}`,
      )
      expect(other.status).toBe(404)
    }
  })

  test("a path in the id cannot reach another file", async () => {
    for (const id of [
      "..%2Fpackage.json",
      "..%2F..%2F..%2Fpackage.json",
      "%2E%2E",
    ]) {
      const response = await api(`${base}/api/agents/${id}/source`)
      expect(response.status).toBe(404)
    }
  })

  test("an unknown id gives a JSON 404, also for its source", async () => {
    for (const path of ["/api/agents/nope", "/api/agents/nope/source"]) {
      const response = await api(`${base}${path}`)
      expect(response.status).toBe(404)
      expect(await errorOf(response)).toEqual({
        error: { code: "not_found", message: 'No agent with id "nope".' },
      })
    }
  })
})

describe("routing", () => {
  test("an unknown /api path gives a JSON 404, not index.html", async () => {
    const response = await api(`${base}/api/nothing/here`)
    expect(response.status).toBe(404)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect((await errorOf(response)).error.code).toBe("not_found")
  })

  test("a known path with the wrong method gives 405 and Allow", async () => {
    const response = await api(`${base}/api/agents`, post)
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET")
    expect((await errorOf(response)).error.code).toBe("method_not_allowed")
  })

  test("path params reach the handler, decoded", async () => {
    const response = await api(`${base}/api/dummy/a%20b`, {
      ...post,
      body: JSON.stringify({ n: 1 }),
    })
    expect(await response.json()).toEqual({ id: "a b", body: { n: 1 } })
  })

  test("a handler that throws gives a generic JSON 500", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {})
    const response = await api(`${base}/api/boom`)
    log.mockRestore()
    expect(response.status).toBe(500)
    const body = await errorOf(response)
    expect(body.error.code).toBe("internal")
    expect(JSON.stringify(body)).not.toContain("secret detail")
  })

  // The bug: with a hung Podman the Machine screen got a cut connection, as the
  // server closed the request before the 15 s limit of the storage read.
  test("a GET that waits longer than 10 seconds still gets its answer", async () => {
    const response = await api(`${base}/api/slow`)
    expect(response.status).toBe(200)
  }, 20_000)
})

describe("guards", () => {
  test("a Host that is not the public origin or a local address gets 403", async () => {
    const response = await api(`${base}/api/agents`, {
      headers: { host: "evil.example.net" },
    })
    expect(response.status).toBe(403)
    expect((await errorOf(response)).error.code).toBe("forbidden")
  })

  test("the Host check also covers the UI files", async () => {
    const response = await api(`${base}/`, {
      headers: { host: "evil.example.net" },
    })
    expect(response.status).toBe(403)
  })

  test("the host of the public origin and the listen address with the bound port pass, another port does not", async () => {
    const publicHost = await api(`${base}/api/agents`, {
      headers: hostHeader,
    })
    expect(publicHost.status).toBe(200)
    const good = await api(`${base}/api/agents`, {
      headers: { host: `localhost:${server.port}` },
    })
    expect(good.status).toBe(200)
    const bad = await api(`${base}/api/agents`, {
      headers: { host: `localhost:${server.port + 1}` },
    })
    expect(bad.status).toBe(403)
  })

  test("a state change without Origin gets 403, and a GET needs no Origin", async () => {
    const get = await api(`${base}/api/stream`)
    expect(get.status).toBe(200)

    const response = await api(`${base}/api/dummy/1`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    expect(response.status).toBe(403)
  })

  test("a state change from another Origin gets 403", async () => {
    for (const bad of ["https://evil.example.net", "null", `${origin}.evil`]) {
      const response = await api(`${base}/api/dummy/1`, {
        method: "POST",
        headers: { origin: bad, "content-type": "application/json" },
        body: "{}",
      })
      expect(response.status).toBe(403)
    }
  })

  test("every state-changing method is checked", async () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await api(`${base}/api/dummy/1`, {
        method,
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      // 403 and not 405: the guard runs before the method is matched.
      expect(response.status).toBe(403)
    }
  })

  test("a state change whose body is not JSON gets 415, and JSON with a charset passes", async () => {
    const charset = await api(`${base}/api/dummy/1`, {
      method: "POST",
      headers: { origin, "content-type": "application/json; charset=utf-8" },
      body: "{}",
    })
    expect(charset.status).toBe(200)

    for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
      const response = await api(`${base}/api/dummy/1`, {
        method: "POST",
        headers: { origin, "content-type": type },
        body: "a=1",
      })
      expect(response.status).toBe(415)
      expect((await errorOf(response)).error.code).toBe(
        "unsupported_media_type",
      )
    }
  })

  test("a state change with no body needs no content type", async () => {
    const response = await api(`${base}/api/empty`, {
      method: "POST",
      headers: { origin },
    })
    expect(response.status).toBe(200)
  })

  test("the server refuses a very large body before the route reads it", async () => {
    // This route reads no body, so only the guard can refuse it: the server
    // takes 26 MiB for an upload, and a route with no `acceptsBytes` gets
    // 1 MiB.
    const response = await api(`${base}/api/empty`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ input: "x".repeat(2 * 1024 * 1024) }),
    }).catch(() => null)
    // Bun may close the connection or answer 413.
    expect(response === null || response.status === 413).toBe(true)
  })

  test("the public origin passes on a state change, even with the local host", async () => {
    const response = await api(`${base}/api/dummy/1`, {
      ...post,
      body: "{}",
    })
    expect(response.status).toBe(200)
  })
})

describe("UI files", () => {
  test("a UI route falls back to index.html", async () => {
    const response = await api(`${base}/agents/fixture-agent/runs`)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("<p>app</p>")
  })

  test("an existing asset is served with a long cache", async () => {
    const response = await api(`${base}/assets/app-abc.js`)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("console.log(1)")
    expect(response.headers.get("cache-control")).toContain("immutable")
  })

  test("a script goes out compressed with its own type, and plain to a client that takes no br", async () => {
    const url = `${base}/assets/app-abc.js`
    const br = await api(url, {
      headers: { "accept-encoding": "gzip, br" },
      decompress: false,
    })
    expect(br.headers.get("content-encoding")).toBe("br")
    // With nosniff, a browser refuses a script of any other type.
    expect(br.headers.get("content-type")).toContain("javascript")
    expect(br.headers.get("cache-control")).toContain("immutable")
    expect(
      brotliDecompressSync(new Uint8Array(await br.arrayBuffer())).toString(),
    ).toBe("console.log(1)")

    const plain = await api(url, {
      headers: { "accept-encoding": "identity" },
      decompress: false,
    })
    expect(plain.headers.get("content-encoding")).toBeNull()
    expect(await plain.text()).toBe("console.log(1)")
  })

  test("a large JSON reply goes out compressed and reads back whole", async () => {
    const response = await api(`${base}/api/big`, {
      headers: { "accept-encoding": "br" },
      decompress: false,
    })
    expect(response.headers.get("content-encoding")).toBe("br")
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = brotliDecompressSync(
      new Uint8Array(await response.arrayBuffer()),
    )
    expect(JSON.parse(body.toString())).toEqual({
      items: Array.from({ length: 1000 }, (_, i) => i),
    })
  })

  test("index.html is not cached", async () => {
    const response = await api(`${base}/`)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("<p>app</p>")
    expect(response.headers.get("cache-control")).toBe("no-cache")
  })

  test("a missing file with an extension gets 404, not index.html", async () => {
    for (const path of ["/assets/missing.js", "/favicon.ico", "/x/y.css"]) {
      const response = await api(`${base}${path}`)
      expect(response.status).toBe(404)
      expect(await response.text()).not.toContain("<p>app</p>")
    }
  })

  test("a path that leaves the folder gets 404", async () => {
    const response = await api(`${base}/..%2fsecret.txt`)
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain("secret")
  })

  test("a state change on a UI path is not served as a page", async () => {
    const response = await api(`${base}/agents`, {
      ...post,
      body: "{}",
    })
    expect(response.status).toBe(404)
  })
})

describe("security headers", () => {
  test("a response carries them, a guard rejection too", async () => {
    const rejected = await api(`${base}/api/agents`, {
      headers: { host: "evil.example.net" },
    })
    expect(rejected.status).toBe(403)
    for (const response of [await api(`${base}/api/agents`), rejected]) {
      expect(response.headers.get("x-content-type-options")).toBe("nosniff")
      expect(response.headers.get("referrer-policy")).toBe("no-referrer")
      expect(response.headers.get("x-frame-options")).toBe("DENY")
      const csp = response.headers.get("content-security-policy") ?? ""
      expect(csp).toContain("default-src 'self'")
      expect(csp).toContain("frame-ancestors 'none'")
      expect(csp).toContain("object-src 'none'")
    }
  })

  test("an API response is not cached", async () => {
    const response = await api(`${base}/api/agents`)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})
