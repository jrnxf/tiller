import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"

import { copyIndex } from "../db/copy"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { approveProfile } from "../db/profiles"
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

/** The hash that a runner offers for the bytes of an icon. */
const hashOf = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

/** A runner that offers `favicon.svg` and sends it when the hub asks. */
async function sendIcon(repository: string, bytes: Uint8Array) {
  const lookup = createMarkLookup({ db })
  const wanted: string[] = []
  const line = { want: (one: string) => wanted.push(one) }
  const icon = { path: "favicon.svg", hash: hashOf(bytes) }
  await lookup.offered(line, { type: "icons", icons: [{ repository, icon }] })
  for (const one of wanted) {
    await lookup.received(line, {
      type: "icon",
      repository: one,
      path: icon.path,
      data: Buffer.from(bytes).toString("base64"),
    })
  }
  return { lookup, line, wanted }
}

async function listMarks(): Promise<RepositoryMarksResponse["marks"]> {
  const response = await api(`${base}/api/repository-marks`)
  return ((await response.json()) as RepositoryMarksResponse).marks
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
  await sendIcon("example-org/site", svg)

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
// uploads an image, a runner offers a favicon.svg, and the sidebar shows
// the file of the repository in place of the upload.
test("an icon file in the repository wins over an upload", async () => {
  const image = png()
  const put = await api(`${base}/api/repositories/example-org/shop/mark`, {
    method: "PUT",
    headers: { origin, "content-type": "image/png" },
    body: image,
  })
  expect(put.status).toBe(200)

  const { lookup, line, wanted } = await sendIcon("Example-Org/Shop", svg)
  expect(wanted).toEqual([])
  // An offer from before the upload: its bytes come after it.
  await lookup.received(line, {
    type: "icon",
    repository: "example-org/shop",
    path: "favicon.svg",
    data: Buffer.from(svg).toString("base64"),
  })

  const read = await api(`${base}/api/repositories/example-org/shop/mark`)
  expect(read.headers.get("content-type")).toBe("image/png")
  expect(new Uint8Array(await read.arrayBuffer())).toEqual(image)
  const marks = await listMarks()
  expect(
    marks.find((mark) => mark.repository === "example-org/shop")?.source,
  ).toBe("upload")

  // The removal brings the file of the repository back.
  lookup.check("example-org/shop")
  expect(wanted).toEqual(["example-org/shop"])
})

// The bug: a repository that only threads of a runner use is not in the list
// of the marks. A thread in a folder with no known repository must add no
// name.
test("a repository that only threads use is not in the list of the marks", async () => {
  await copyThread({ folder: "/home/user/notes" })
  await copyThread({ folder: "/home/user/app", repository: "Example/App" })
  await copyThread({ folder: "/home/user/app-2", repository: "example/app" })

  const names = (await listMarks()).map((mark) => mark.repository)
  expect(names.filter((name) => /app|notes/i.test(name))).toEqual([
    "Example/App",
  ])
})

// The bugs: an older runner, which offers nothing, removes the icon of each
// repository. So does one Mac with an old checkout, while another Mac has the
// icon. And an icon that the owner deleted from the repository stays.
test("a runner with no icon removes the icon that another runner sent", async () => {
  const repository = "example-org/kept"
  const version = async () =>
    (await listMarks()).find((mark) => mark.repository === repository)?.version
  const { lookup, line } = await sendIcon(repository, svg)
  const stored = hashOf(svg).slice(0, 16)
  expect(await version()).toBe(stored)

  const none = { type: "icons" as const, icons: [{ repository, icon: null }] }
  const other = { want: () => undefined }
  await lookup.offered(other, { type: "icons", icons: [] })
  await lookup.offered(other, none)
  expect(await version()).toBe(stored)

  await lookup.offered(line, none)
  expect(await version()).toBeNull()
})
