import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createAgentStore } from "../db/store"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  definePlaceholder,
  manual,
  type Agent,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Registry } from "../registry"
import type {
  ApiError,
  StoreResponse,
  StoreSetRequest,
  StoreSetResponse,
} from "./api-types"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

const digest: Agent = defineAgent({
  id: "digest",
  description: "An agent with a store.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 2 },
  title: () => "Digest",
  prompt: () => "Go.",
})
const placeholder = definePlaceholder({
  id: "later",
  description: "A placeholder.",
  order: 1,
})
const agents = [digest]
const registry: Registry = {
  list: () => [...agents, placeholder],
  agents: () => agents,
  get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: { db },
    routes: engineRoutes({ config, registry, db, executor }),
    staticDir: "/nonexistent",
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

describe("GET /api/agents/:id/store", () => {
  test("lists nothing for an agent with no keys, then the keys of that agent only", async () => {
    const emptyList = await api(`${base}/api/agents/digest/store`)
    expect(emptyList.status).toBe(200)
    expect(await emptyList.json()).toEqual({ entries: [] })
    const store = createAgentStore(db, "digest")
    await store.set("seen", ["a"])
    await store.set("last-mail", "2026-01-02")
    await createAgentStore(db, "other").set("secret", "no")
    const response = await api(`${base}/api/agents/digest/store`)
    const body = (await response.json()) as StoreResponse
    expect(body.entries.map((entry) => entry.key)).toEqual([
      "last-mail",
      "seen",
    ])
    expect(body.entries[1]?.value).toEqual(["a"])
    expect(body.entries[0]?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  test("answers 404 for an unknown agent", async () => {
    const response = await api(`${base}/api/agents/nope/store`)
    expect(response.status).toBe(404)
    expect(((await response.json()) as ApiError).error.code).toBe("not_found")
    const del = await write("DELETE", "nope", {
      key: "k",
      expectedUpdatedAt: "2026-01-02T03:04:05.678Z",
    })
    expect(del.status).toBe(404)
  })
})

function write(
  method: "POST" | "DELETE",
  agentId: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return api(`${base}/api/agents/${agentId}/store`, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

const set = (agentId: string, body: StoreSetRequest) =>
  write("POST", agentId, body)

async function errorOf(response: Response): Promise<ApiError["error"]> {
  return ((await response.json()) as ApiError).error
}

async function current(key: string) {
  const response = await api(`${base}/api/agents/digest/store`)
  const body = (await response.json()) as StoreResponse
  return body.entries.find((entry) => entry.key === key) ?? null
}

describe("POST /api/agents/:id/store", () => {
  test("adds a new key as the owner, and the list shows it", async () => {
    const response = await set("digest", {
      key: "feeds",
      value: ["https://example.com/feed.xml"],
      expectedUpdatedAt: null,
    })
    expect(response.status).toBe(200)
    const { entry } = (await response.json()) as StoreSetResponse
    expect(entry).toMatchObject({
      key: "feeds",
      value: ["https://example.com/feed.xml"],
      writtenBy: "owner",
    })
    expect(await current("feeds")).toEqual(entry)
  })

  test("replaces a value when the update time is the one the owner read", async () => {
    await createAgentStore(db, "digest").set("count", 1)
    const before = await current("count")
    expect(before?.writtenBy).toBe("agent")
    const response = await set("digest", {
      key: "count",
      value: 2,
      expectedUpdatedAt: before?.updatedAt ?? null,
    })
    expect(response.status).toBe(200)
    const { entry } = (await response.json()) as StoreSetResponse
    expect(entry.value).toBe(2)
    expect(entry.writtenBy).toBe("owner")
    expect(entry.updatedAt > (before?.updatedAt ?? "")).toBe(true)
  })

  test("a stale write gets 409 and keeps the newer value, for a save, a new key, a deleted key and a delete", async () => {
    await createAgentStore(db, "digest").set("seen", ["a"])
    const read = await current("seen")
    await createAgentStore(db, "digest").set("seen", ["a", "b"])
    const response = await set("digest", {
      key: "seen",
      value: [],
      expectedUpdatedAt: read?.updatedAt ?? null,
    })
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toEqual({
      code: "conflict",
      message:
        'The key "seen" changed after you opened it. Your value is not saved.',
    })
    expect((await current("seen"))?.value).toEqual(["a", "b"])

    await createAgentStore(db, "digest").set("raced", 1)
    const raced = await set("digest", {
      key: "raced",
      value: 2,
      expectedUpdatedAt: null,
    })
    expect(raced.status).toBe(409)
    expect((await current("raced"))?.value).toBe(1)
    const gone = await set("digest", {
      key: "gone",
      value: 1,
      expectedUpdatedAt: "2026-01-02T03:04:05.678Z",
    })
    expect(gone.status).toBe(409)
    expect(await current("gone")).toBeNull()
    await createAgentStore(db, "digest").set("kept", 1)
    const readKept = await current("kept")
    await createAgentStore(db, "digest").set("kept", 2)
    const staleDelete = await write("DELETE", "digest", {
      key: "kept",
      expectedUpdatedAt: readKept?.updatedAt,
    })
    expect(staleDelete.status).toBe(409)
    expect((await current("kept"))?.value).toBe(2)
  })

  test("applies the same checks as the store command", async () => {
    const unknown = await set("nope", {
      key: "k",
      value: 1,
      expectedUpdatedAt: null,
    })
    expect(unknown.status).toBe(404)
    // The agent is checked before the body, as in the other store routes.
    const unknownBadBody = await write("POST", "nope", { key: "k" })
    expect(unknownBadBody.status).toBe(404)

    const longKey = await set("digest", {
      key: "k".repeat(201),
      value: 1,
      expectedUpdatedAt: null,
    })
    expect(longKey.status).toBe(400)

    const empty = await set("digest", {
      key: "",
      value: 1,
      expectedUpdatedAt: null,
    })
    expect(empty.status).toBe(400)

    const big = await set("digest", {
      key: "big",
      value: "x".repeat(64 * 1024),
      expectedUpdatedAt: null,
    })
    expect(big.status).toBe(413)
    expect(await current("big")).toBeNull()
    const full = await set("digest", {
      key: "full",
      value: "x".repeat(64 * 1024 - 2),
      expectedUpdatedAt: null,
    })
    expect(full.status).toBe(200)
  })

  test("a body with no value or an extra field gets 400", async () => {
    const missing = await write("POST", "digest", {
      key: "k",
      expectedUpdatedAt: null,
    })
    expect(missing.status).toBe(400)
    const extra = await write("POST", "digest", {
      key: "k",
      value: 1,
      expectedUpdatedAt: null,
      agentId: "other",
    })
    expect(extra.status).toBe(400)
  })

  test("a write from another origin gets 403 and stores nothing", async () => {
    const response = await write(
      "POST",
      "digest",
      { key: "evil", value: 1, expectedUpdatedAt: null },
      { origin: "https://evil.example.net" },
    )
    expect(response.status).toBe(403)
    expect(await current("evil")).toBeNull()
    const noOrigin = await api(`${base}/api/agents/digest/store`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "k", expectedUpdatedAt: null }),
    })
    expect(noOrigin.status).toBe(403)
  })
})

describe("DELETE /api/agents/:id/store", () => {
  test("deletes a key when the update time is the one the owner read", async () => {
    await createAgentStore(db, "digest").set("old", 1)
    const read = await current("old")
    const response = await write("DELETE", "digest", {
      key: "old",
      expectedUpdatedAt: read?.updatedAt,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ key: "old" })
    expect(await current("old")).toBeNull()
  })

  test("a key that is gone already counts as deleted", async () => {
    const response = await write("DELETE", "digest", {
      key: "never",
      expectedUpdatedAt: "2026-01-02T03:04:05.678Z",
    })
    expect(response.status).toBe(200)
  })
})
