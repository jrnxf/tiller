// chat.show from the call of the model to the console of the owner: the
// executor runs a workspace agent on the fake runner and the fake sandbox,
// the tool reads a file of the sandbox, and the attachment route serves it.
// The recording is echo-read, with its call made a call of chat.show.

import { toSdkName } from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { attachmentLimits } from "../attachments/limits"
import { createAttachments, type Attachments } from "../attachments/service"
import {
  createAttachmentStore,
  type AttachmentStore,
} from "../attachments/store"
import { loadConfig } from "../config"
import { getToolCall } from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { getRun, readEventsAfter } from "../db/runs"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createFakeRunner, defaultFixtureDir } from "../runtime/fake-runner"
import { createFakeSandbox, type Sandbox } from "../sandbox"
import { chatShow } from "../tools"
import { createExecutor, type Executor } from "./executor"
import { defineAgent, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fakeMirrors } from "@/tests/support/mirrors"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { AttachmentRef, StoredEvent } from "@jrnxf/tiller/chat/protocol"

import type { Registry } from "../registry"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})
const CALL = "toolu_fixture_01"

const shower = defineAgent({
  id: "shower",
  description: "Shows files of its sandbox to the owner.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  workspace: { repository: "example/repo" },
  tools: [chatShow],
  limits: { maxTurns: 4 },
  title: () => "Show a file",
  prompt: () => "Show the file.",
})
const agents: Agent[] = [shower]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

// What the next run finds in its sandbox and asks to show. A test sets it.
let next: {
  path: string
  files: Record<string, Uint8Array>
  /** Runs when the sandbox of the run is made, before the call. */
  made?: (runId: string) => Promise<void>
} = { path: "/work/none", files: {} }

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let root: string
let store: AttachmentStore
let attachments: Attachments
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  api = fetchAs(await signIn(db))
  root = await mkdtemp(join(tmpdir(), "chat-show-"))
  store = createAttachmentStore({
    db,
    dataDir: join(root, "data"),
    minFreeDiskGb: 0,
  })
  const fake = createFakeSandbox()
  const sandbox: Sandbox = {
    ...fake,
    async create(runId, spec) {
      await fake.create(runId, spec)
      for (const [path, bytes] of Object.entries(next.files)) {
        await fake.writeFile(runId, path, bytes)
      }
      await next.made?.(runId)
    },
  }
  attachments = createAttachments({ db, store, registry, sandbox })
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    sandbox,
    egress: {
      start: async () => undefined,
      stop: async () => {},
      remove: async () => {},
      log: async () => [],
      list: async () => [],
    },
    mirrors: fakeMirrors().mirrors,
    attachments,
    runner: createFakeRunner({
      recordings: () => ({ start: "show" }),
      fixtureDir: root,
      runTools: true,
    }),
  })
  server = startServer({
    config,
    deps: {
      db,
      engine: engineRoutes({ config, registry, db, executor, attachments }),
    },
    staticDir: "/nonexistent",
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
})

/** Writes echo-read with its call made a call of chat.show of `path`. */
async function writeRecording(path: string) {
  const text = await readFile(
    join(defaultFixtureDir, "echo-read.jsonl"),
    "utf8",
  )
  const sdkName = toSdkName("chat.show")
  const lines = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    // The partial frames hold the input of the old call.
    .filter((message) => message.type !== "stream_event")
    .map((message) =>
      JSON.parse(
        JSON.stringify(message)
          .replaceAll(toSdkName("demo.read_note"), sdkName)
          .replaceAll('"name":"demo"', '"name":"chat"')
          .replaceAll('{"name":"groceries"}', JSON.stringify({ path })),
      ),
    )
  await writeFile(
    join(root, "show.jsonl"),
    `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
  )
}

/** Runs the agent once, with `files` in its sandbox, and its call of `path`. */
async function showRun(input: typeof next) {
  next = input
  await writeRecording(input.path)
  const submitted = await executor.submit({
    agentId: shower.id,
    trigger: { kind: "manual" },
  })
  await executor.idle()
  const run = await getRun(db, submitted.id)
  if (run === null) throw new Error("The run is gone.")
  const call = await getToolCall(db, run.id, CALL)
  const events = await readEventsAfter(db, run.id, 0)
  return { run, call, events }
}

function shownRefs(events: StoredEvent[]): AttachmentRef[] {
  return events.flatMap((event) =>
    event.type === "chat.show" ? [event.file] : [],
  )
}

/** A PNG that the sniff reads, with random bytes up to `size`. */
function png(
  width: number,
  height: number,
  size = 64,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size)
  crypto.getRandomValues(bytes.subarray(24))
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set(new TextEncoder().encode("IHDR"), 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

const read = (id: string) =>
  api(`${base}/api/attachments/${id}`, { headers: { origin } })

describe("chat.show", () => {
  // Bug: "A shown screenshot is gone after a reload". The page builds the
  // transcript again from the events of the run, so the event must hold the
  // reference, and the route must still serve the bytes.
  test("records a reference in the events of the run, and the route serves the bytes", async () => {
    const shot = png(640, 480, 2048)
    const { run, call, events } = await showRun({
      path: "/work/out/home.png",
      files: { "/work/out/home.png": shot },
    })

    expect(run.state).toBe("succeeded")
    const [ref] = shownRefs(events)
    expect(ref).toMatchObject({ name: "home.png", kind: "image", bytes: 2048 })
    expect(call?.isError).toBe(false)
    expect(call?.output).toBe("Shown to the owner: home.png (2 KiB)")

    const response = await read(ref?.id ?? "")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("image/png")
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(shot)
  })

  // Bug: a follow-up sends a shown screenshot to the model as an image of
  // the owner. The row of a shown file has its run and no steer, as a file
  // of the first message has.
  test("is not a file of the first message of the run", async () => {
    const { run, events } = await showRun({
      path: "/work/home.png",
      files: { "/work/home.png": png(320, 200) },
    })

    expect(shownRefs(events)).toHaveLength(1)
    const sent = await attachments.forStream(
      { id: run.id, agentId: run.agentId },
      "follow-up",
    )
    expect(sent).toBeUndefined()
  })

  // Bug: "A shown file runs as a page in the console". The bytes decide the
  // kind, so an HTML file, also one named as an image, is a download.
  test("serves an HTML file as a download", async () => {
    const page = new TextEncoder().encode("<script>alert(1)</script>")
    const { events } = await showRun({
      path: "/work/page.png",
      files: { "/work/page.png": page },
    })

    const [ref] = shownRefs(events)
    expect(ref?.kind).toBe("file")
    const response = await read(ref?.id ?? "")
    expect(response.headers.get("content-type")).toBe(
      "application/octet-stream",
    )
    expect(response.headers.get("content-disposition")).toStartWith(
      "attachment;",
    )
  })

  // Bug: "An agent shows a file from outside its workspace".
  test("fails for a path outside /work", async () => {
    const { call, events } = await showRun({
      path: "/work/../etc/passwd",
      files: {},
    })

    expect(call?.isError).toBe(true)
    expect(call?.output).toContain("is outside /work")
    expect(shownRefs(events)).toEqual([])
  })

  // Bug: "An agent fills the disk of the host". A file over its limit, and
  // a chat that showed its limit already, fail the call and store nothing.
  describe("an agent that fills the disk of the host", () => {
    test("fails for an image over the limit of an image", async () => {
      const before = await store.storedIds()
      const big = png(800, 600, attachmentLimits.imageBytes + 1)
      const { call, events } = await showRun({
        path: "/work/big.png",
        files: { "/work/big.png": big },
      })

      expect(call?.isError).toBe(true)
      expect(call?.output).toContain("5 MiB")
      expect(shownRefs(events)).toEqual([])
      expect(await store.storedIds()).toEqual(before)
    })

    test("fails when the chat showed its limit of bytes already", async () => {
      const before = await store.storedIds()
      const { call, events } = await showRun({
        path: "/work/notes.txt",
        files: { "/work/notes.txt": new TextEncoder().encode("one more") },
        // The files that the chat showed before, as rows: only their size
        // counts.
        made: async (runId) => {
          await db.query(
            `INSERT INTO attachments (run_id, name, kind, bytes, sha256, shown_by)
             VALUES ($1, 'log.txt', 'file', $2, 'x', 'toolu_before')`,
            [runId, attachmentLimits.chatFileBytes],
          )
        },
      })

      expect(call?.isError).toBe(true)
      expect(call?.output).toContain("100 MiB")
      expect(shownRefs(events)).toEqual([])
      expect(await store.storedIds()).toEqual(before)
    })
  })
})
