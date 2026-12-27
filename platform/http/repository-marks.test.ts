import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"

import { copyIndex } from "../db/copy"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { approveProfile } from "../db/profiles"
import { repositoriesToCheck } from "../db/repository-marks"
import { defaultImage } from "../define/agent"
import {
  createProfileImages,
  profileBuildKey,
  profileImageTag,
} from "../profile/image"
import { profileHash } from "../profile/load"
import { createMarkLookup } from "../repo/marks"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { ThreadPlace } from "@jrnxf/tiller/chat/protocol"

import type {
  RepositoryImagesResponse,
  RepositoryMarksResponse,
} from "./api-types"
import type { GitHubClient } from "@/platform/github/app"
import type { Registry } from "@/platform/registry"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

const registry: Registry = {
  list: () => [],
  agents: () => [],
  get: () => undefined,
  getAgent: () => undefined,
  source: () => undefined,
}

// An icon file with a script in it, as a repository can hold.
const svg = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><script>parent.alert(document.cookie)</script><rect width="16" height="16"/></svg>',
)

// The tree and contents APIs of GitHub: each repository has a favicon.svg
// only.
const github: Pick<GitHubClient, "request"> = {
  request: async (_repo, path) =>
    path === "git/trees/HEAD?recursive=1"
      ? Response.json({
          tree: [{ type: "blob", path: "favicon.svg", size: svg.byteLength }],
        })
      : path === "contents/favicon.svg"
        ? Response.json({
            type: "file",
            encoding: "base64",
            size: svg.byteLength,
            content: Buffer.from(svg).toString("base64"),
          })
        : new Response("{}", { status: 404 }),
}

const dates = new Map<string, Date>()
const release = Promise.withResolvers<void>()
const profileImages = createProfileImages({
  instance: "test",
  baseImageId: async () => "base",
  readLabels: async (tag) =>
    tag === defaultImage || dates.has(tag)
      ? { claude: "1", liveOutput: true, build: "1" }
      : undefined,
  expected: () => ({ claude: "1", build: "1" }),
  imageDates: async () => dates,
  async build({ tag }) {
    await release.promise
    dates.set(tag, new Date("2026-12-01T10:00:00Z"))
    return { exitCode: 0, output: "" }
  },
  listTags: async () => [],
  removeTag: async () => true,
})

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
  await db.query(
    "INSERT INTO hub_runners (id, name, version) VALUES ('mac', 'Mac', $1)",
    [PROTOCOL_VERSION],
  )
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: {
      db,
      engine: engineRoutes({ config, registry, db, executor, profileImages }),
    },
    staticDir: "/nonexistent",
    port: 0,
    hostname: "127.0.0.1",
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

// An old base must not make an image look ready while its replacement builds.
test("repository images distinguish none, building and ready on the current base", async () => {
  const repository = "example-org/custom"
  const containerfile = "ARG TILLER_BASE\nFROM ${TILLER_BASE}\nRUN echo ok\n"
  const files = {
    fileName: "profile.json",
    profile: "{}",
    containerfile,
  } as const
  const hash = profileHash(files)
  await approveProfile(db, { repository, hash, files, approvedBy: "owner" })
  const images = async () => {
    const response = await api(`${base}/api/repository-marks?images=1`)
    return ((await response.json()) as RepositoryImagesResponse).images[
      repository
    ]
  }
  dates.set(profileImageTag(profileBuildKey(hash, "old", "test")), new Date(0))
  expect(await images()).toEqual({ state: "none" })
  const started = Promise.withResolvers<void>()
  const build = profileImages.ensure(
    { repository, hash, containerfile },
    { onBuild: started.resolve },
  )
  try {
    await Promise.race([started.promise, build])
    expect(await images()).toEqual({ state: "building" })
  } finally {
    release.resolve()
    await build
  }
  expect(await images()).toEqual({
    state: "ready",
    createdAt: "2026-12-01T10:00:00.000Z",
  })
})

/** Opens the hub copy of a new thread that works in this place. */
async function copyThread(place: ThreadPlace): Promise<void> {
  const thread = crypto.randomUUID()
  await copyIndex(db, "mac", {
    thread,
    log: "log-1",
    seq: 0,
    summary: {
      id: thread,
      runner: "mac",
      state: "idle",
      needsYou: false,
      place,
      provider: "claude",
      model: "model",
      firstAt: null,
      lastAt: null,
      seq: 0,
      archived: false,
    },
  })
}

/** A PNG that the sniff reads. */
function png(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(64)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set(new TextEncoder().encode("IHDR"), 12)
  view.setUint32(16, 16)
  view.setUint32(20, 16)
  return bytes
}

// The bug: an SVG from a repository runs a script in the app. A page that
// opens the image URL must get a document that runs no script and is never
// read as HTML.
test("an SVG from a repository runs a script in the app", async () => {
  await createMarkLookup({ db, github }).check("example-org/site")

  const response = await api(`${base}/api/repositories/example-org/site/mark`)
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe("image/svg+xml")
  expect(response.headers.get("x-content-type-options")).toBe("nosniff")
  const policy = (response.headers.get("content-security-policy") ?? "")
    .split(";")
    .map((part) => part.trim())
  expect(policy).toContain("sandbox")
  expect(policy).toContain("default-src 'none'")
  expect(policy.some((part) => part.startsWith("script-src"))).toBe(false)
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(svg)
})

// The bug: an icon file in the repository wins over an upload. The owner
// uploads an image, the daily lookup finds a favicon.svg, and the sidebar
// shows the file of the repository in place of the upload.
test("an icon file in the repository wins over an upload", async () => {
  const image = png()
  const put = await api(`${base}/api/repositories/example-org/shop/mark`, {
    method: "PUT",
    headers: { origin, "content-type": "image/png" },
    body: image,
  })
  expect(put.status).toBe(200)

  await createMarkLookup({ db, github }).check("Example-Org/Shop")

  const read = await api(`${base}/api/repositories/example-org/shop/mark`)
  expect(read.headers.get("content-type")).toBe("image/png")
  expect(new Uint8Array(await read.arrayBuffer())).toEqual(image)
  const list = (await (
    await api(`${base}/api/repository-marks`)
  ).json()) as RepositoryMarksResponse
  expect(
    list.marks.find((mark) => mark.repository === "example-org/shop")?.source,
  ).toBe("upload")
})

// The bug: a repository that only threads of a runner use never gets its
// icon, because the lookup reads the names of the runs. A thread in a folder
// with no known repository must add no name.
test("a repository that only threads use never gets its icon", async () => {
  await copyThread({ folder: "/home/user/notes" })
  await copyThread({ folder: "/home/user/app", repository: "Example/App" })
  await copyThread({ folder: "/home/user/app-2", repository: "example/app" })

  const now = new Date()
  expect(
    await repositoriesToCheck(db, { staleBefore: now, retryBefore: now }, 20),
  ).toEqual(["Example/App"])
})

// The bug: twenty repositories that the GitHub App does not reach hold the
// sweep window, so no other repository ever gets its mark.
test("twenty unreachable repositories keep every other mark from loading", async () => {
  // Twenty names that sort before the one that works.
  const names = [
    ...Array.from({ length: 20 }, (_, i) => `example-org/gone-${i}`),
    "example-org/later",
  ]
  for (const name of names) await copyThread({ repository: name })
  const reaches: Pick<GitHubClient, "request"> = {
    request: async (repo, path) =>
      repo.includes("/gone-")
        ? new Response("{}", { status: 502 })
        : github.request(repo, path),
  }
  const lookup = createMarkLookup({ db, github: reaches })
  const warn = spyOn(console, "warn").mockImplementation(() => undefined)
  try {
    await lookup.sweep()
    await lookup.sweep()
  } finally {
    warn.mockRestore()
  }

  const list = (await (
    await api(`${base}/api/repository-marks`)
  ).json()) as RepositoryMarksResponse
  const later = list.marks.find(
    (mark) => mark.repository === "example-org/later",
  )
  expect(later?.version ?? null).not.toBeNull()
})
