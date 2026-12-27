// The upload and read routes of the attachments, and the way of an image
// from the upload to the model (interactive session spec 4.3, 5.5, 6.1, 8,
// 9). The runs play recordings on the fake runner, which records what each
// stream and each steer carries.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { createAttachments } from "../attachments/service"
import { createAttachmentStore } from "../attachments/store"
import { createApprovals } from "../controls/approvals"
import { listApprovals } from "../db/approvals"
import { getAttachment } from "../db/attachments"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  createRun,
  getRun,
  moveRun,
  readEventsAfter,
  setRunSession,
} from "../db/runs"
import { TOO_LARGE_MESSAGE } from "../model-proxy"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { createFakeSandbox } from "../sandbox/fake"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { defineAgent, defineTool, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { PlatformEvent } from "@jrnxf/tiller/chat/protocol"
import type { ImageBlock } from "@jrnxf/tiller/chat/server"

import type { Registry } from "../registry"
import type { RunState } from "../runs/lifecycle"
import type {
  ResumeRunInput,
  RunHandle,
  Runner,
  StartRunInput,
  SteerMessage,
} from "../runtime/runner"
import type {
  AllRunsResponse,
  ApiAttachment,
  ApiError,
  FollowUpResponse,
  RunResponse,
  SteerRunResponse,
  UploadAttachmentResponse,
} from "./api-types"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})
const MIB = 1024 * 1024

// defer-allow.start asks for an approval of demo.save_note and lists these
// four tools.
const demoTool = (name: string) =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect: "write",
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })
const waiter = defineAgent({
  id: "waiter",
  description: "An agent that waits for an approval.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [manual()],
  tools: [
    demoTool("demo.add_event"),
    demoTool("demo.read_note"),
    demoTool("demo.save_note"),
    demoTool("demo.send_mail"),
  ],
  limits: { maxTurns: 6 },
  title: () => "Waiter",
  prompt: () => "Do the work.",
})
// The service sees `filer` with a workspace, so it writes the files of its
// steers into the fake sandbox. The executor sees it with none, so its run
// starts with no workspace.
const filer: Agent = { ...echo, id: "filer" }
const agents: Agent[] = [echo, waiter, filer]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}
const { workspace } = defineAgent({
  ...echo,
  id: "with-workspace",
  workspace: { repository: "example/repo" },
})
const sandbox = createFakeSandbox()

// What each run got from the executor, by run id.
const starts = new Map<string, StartRunInput>()
const resumes = new Map<string, ResumeRunInput>()
const steers = new Map<string, (SteerMessage | undefined)[]>()
// The model calls after the first wait for these, by agent id.
const holds = new Map<string, Promise<void>>()
// The last result of a run waits for this, by run id, and tells `reached`.
const endHolds = new Map<string, { hold: Promise<void>; reached: () => void }>()
const events: { runId: string; event: PlatformEvent }[] = []

function recording(inner: Runner): Runner {
  const watch = (runId: string, handle: RunHandle): RunHandle => {
    const steer = handle.steer.bind(handle)
    handle.steer = (text, message) => {
      steers.set(runId, [...(steers.get(runId) ?? []), message])
      return steer(text, message)
    }
    return handle
  }
  return {
    start(input) {
      starts.set(input.run.id, input)
      return watch(input.run.id, inner.start(input))
    },
    resume(input) {
      resumes.set(input.run.id, input)
      return watch(input.run.id, inner.resume(input))
    },
  }
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let cookie: string
let dataDir: string
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  dataDir = await mkdtemp(join(tmpdir(), "attachments-http-"))
  const attachments = createAttachments({
    db,
    registry: {
      getAgent: (id) =>
        id === filer.id ? { ...filer, workspace } : registry.getAgent(id),
    },
    sandbox,
    store: createAttachmentStore({ db, dataDir, minFreeDiskGb: 0 }),
  })
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    attachments,
    runner: recording(
      createFakeRunner({
        recordings: (agent) =>
          agent.id === waiter.id
            ? { start: "defer-allow.start", resumes: ["defer-allow.resume"] }
            : { start: "echo-read" },
        delayMs: 40,
        deltaDelayMs: 20,
        beforeModelCall: async ({ agentId, number }) => {
          if (number > 1) await holds.get(agentId)
        },
        beforeLastResult: async ({ runId }) => {
          const end = endHolds.get(runId)
          end?.reached()
          await end?.hold
        },
      }),
    ),
  })
  executor.subscribeAll((notice) => {
    if (notice.type === "event") {
      events.push({ runId: notice.runId, event: notice.event })
    }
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
  const device = await signIn(db)
  cookie = device.cookie
  api = fetchAs(device)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  if (dataDir !== undefined) await rm(dataDir, { recursive: true, force: true })
})

/** A PNG that the sniff reads, with random bytes up to `size`. */
function png(width: number, height: number, size = 64): Uint8Array {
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

const block = (bytes: Uint8Array): ImageBlock => ({
  type: "image",
  source: {
    type: "base64",
    media_type: "image/png",
    data: Buffer.from(bytes).toString("base64"),
  },
})

function post(
  path: string,
  body: RequestInit["body"],
  headers: Record<string, string> = {},
): Promise<Response> {
  return api(`${base}${path}`, {
    method: "POST",
    headers: { origin, ...headers },
    body,
  })
}

const postJson = (path: string, body: unknown) =>
  post(path, JSON.stringify(body), { "content-type": "application/json" })

const uploadPath = (name: string) =>
  `/api/attachments?name=${encodeURIComponent(name)}`

async function upload(
  bytes: Uint8Array,
  name = "shot.png",
): Promise<ApiAttachment> {
  const response = await post(uploadPath(name), bytes)
  expect(response.status).toBe(201)
  return ((await response.json()) as UploadAttachmentResponse).attachment
}

async function errorOf(response: Response): Promise<[number, string]> {
  return [response.status, ((await response.json()) as ApiError).error.code]
}

/**
 * An upload of `length` bytes that sends only `head`, on a raw socket, so
 * the test never builds the large body. Returns the status of the answer.
 */
async function headOnly(name: string, length: number, head: Uint8Array) {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  let answer = ""
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port: server.port,
    socket: {
      data(_socket, data) {
        answer += new TextDecoder().decode(data)
        if (answer.includes("\r\n")) resolve(answer)
      },
      close: () => resolve(answer),
      error: (_socket, error) => reject(error),
    },
  })
  socket.write(
    `POST ${uploadPath(name)} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: ${origin}\r\nCookie: ${cookie}\r\nContent-Length: ${length}\r\n\r\n`,
  )
  socket.write(head)
  const status = Number((await promise).split(" ")[1])
  socket.end()
  return status
}

// A waiting run has no process, so a message to it becomes a note.
async function waitingRun() {
  const run = await createRun(db, {
    agentId: "echo",
    trigger: { kind: "manual" },
    title: "Waiting",
    pool: "api",
  })
  await moveRun(db, run.id, "running")
  await moveRun(db, run.id, "waiting")
  await setRunSession(db, run.id, {
    sessionId: "00000000-0000-4000-8000-000000000001",
    mapperState: {
      nextSeq: 1,
      nextStep: 1,
      costBaselineUsd: 0,
      waitingTools: [],
    },
  })
  return run
}

const steer = (runId: string, text: string, attachments: string[]) =>
  postJson(`/api/runs/${runId}/steer`, { text, attachments })

async function waitFor(check: () => boolean | Promise<boolean>, what: string) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > 10_000) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const reachState = (runId: string, state: RunState) =>
  waitFor(async () => (await getRun(db, runId))?.state === state, state)

async function unsent(ids: readonly string[]): Promise<boolean> {
  for (const id of ids) {
    if ((await getAttachment(db, id))?.runId !== null) return false
  }
  return true
}

describe("POST /api/attachments", () => {
  test("refuses an upload past a limit of one file", async () => {
    // Bug: an upload past a limit fills the disk of the host.
    expect(
      await errorOf(await post(uploadPath("empty.txt"), new Uint8Array(0))),
    ).toEqual([400, "bad_request"])
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("no length"))
        controller.close()
      },
    })
    expect(await errorOf(await post(uploadPath("stream.txt"), stream))).toEqual(
      [411, "length_required"],
    )
    // The first bytes show an image, so the image limit holds.
    expect(await headOnly("big.png", 5 * MIB + 1, png(4, 4, 24))).toBe(413)
    expect(
      await headOnly(
        "big.bin",
        25 * MIB + 1,
        new TextEncoder().encode("plain"),
      ),
    ).toBe(413)
    expect(
      await errorOf(await post(uploadPath("wide.png"), png(8001, 10))),
    ).toEqual([422, "unprocessable_entity"])
  }, 20_000)

  test("refuses a sixth attachment of a message, an eleventh image and more than 16 MiB of images in a chat, and claims none", async () => {
    // Bug: a chat grows past the 32 MiB cap of the model proxy, so its next
    // model request fails.
    const six = await Promise.all(
      Array.from({ length: 6 }, () => upload(png(4, 4))),
    )
    const sixIds = six.map((attachment) => attachment.id)
    expect(
      await errorOf(
        await postJson("/api/runs", {
          agentId: "echo",
          input: "plan",
          attachments: sixIds,
        }),
      ),
    ).toEqual([409, "attachment_limit"])
    expect(await unsent(sixIds)).toBe(true)

    // Ten images over two messages, then one more.
    const chat = await waitingRun()
    for (const message of [sixIds.slice(0, 5), [sixIds[5] ?? ""]]) {
      expect((await steer(chat.id, "Look.", message)).status).toBe(200)
    }
    const four = await Promise.all(
      Array.from({ length: 4 }, () => upload(png(4, 4))),
    )
    const fourIds = four.map((attachment) => attachment.id)
    expect((await steer(chat.id, "Look.", fourIds)).status).toBe(200)
    const eleventh = await upload(png(4, 4))
    expect(await errorOf(await steer(chat.id, "Look.", [eleventh.id]))).toEqual(
      [409, "attachment_limit"],
    )
    expect(await unsent([eleventh.id])).toBe(true)

    // Four images of 4.1 MiB in one message of a new chat.
    const big = await Promise.all(
      Array.from({ length: 4 }, () => upload(png(4, 4, Math.ceil(4.1 * MIB)))),
    )
    const bigIds = big.map((attachment) => attachment.id)
    const other = await waitingRun()
    expect(await errorOf(await steer(other.id, "Look.", bigIds))).toEqual([
      409,
      "attachment_limit",
    ])
    expect(await unsent(bigIds)).toBe(true)
  }, 30_000)

  test("refuses a name with a path separator or a bidi mark", async () => {
    // Bug: a file of the hub with a / in its name could not go to the
    // runner, which refuses that name. And U+200F and U+061C, which reorder
    // the text around them, passed the check of the bidi controls.
    for (const name of [
      "notes/plan.txt",
      "notes\\plan.txt",
      "notes\u200Ftxt.exe",
      "notes\u061Ctxt.exe",
    ]) {
      expect(
        await errorOf(
          await post(uploadPath(name), new TextEncoder().encode("The notes.")),
        ),
        name,
      ).toEqual([400, "bad_request"])
    }
  })
})

describe("GET /api/attachments/:id", () => {
  test("sends a file as a download that cannot run, and an image inline", async () => {
    // Bug: an uploaded HTML file runs a script on the origin of the app.
    const page = "<html><script>alert(1)</script></html>"
    const file = await upload(new TextEncoder().encode(page), "page.png")
    expect(file).toMatchObject({ kind: "file", mediaType: null })
    const read = await api(`${base}/api/attachments/${file.id}`)
    expect(read.status).toBe(200)
    expect(read.headers.get("content-type")).toBe("application/octet-stream")
    expect(read.headers.get("content-disposition")).toStartWith("attachment;")
    expect(read.headers.get("x-content-type-options")).toBe("nosniff")
    expect(read.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    )
    expect(await read.text()).toBe(page)

    const image = await upload(png(4, 4))
    const shown = await api(`${base}/api/attachments/${image.id}`)
    expect(shown.headers.get("content-type")).toBe("image/png")
    expect(shown.headers.get("content-disposition")).toStartWith("inline;")
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff")
  })
})

describe("the image of a message", () => {
  test("the first message and a steer carry their images to the model, and the event log keeps only references", async () => {
    // Bug: the image never reaches the model, or each image adds megabytes
    // to the event log.
    const first = png(10, 10, 4096)
    const second = png(10, 10, 4096)
    const [one, two] = await Promise.all([upload(first), upload(second)])
    const started = await postJson("/api/runs", {
      agentId: "echo",
      input: "plan",
      attachments: [one.id],
    })
    expect(started.status).toBe(201)
    const { run } = (await started.json()) as RunResponse
    expect(run.attachments.map((attachment) => attachment.id)).toEqual([one.id])
    await waitFor(
      () =>
        events.some((e) => e.runId === run.id && e.event.type === "tool.input"),
      "the tool call",
    )
    const steered = await steer(run.id, "Also this one.", [two.id])
    const accepted = (await steered.json()) as SteerRunResponse
    expect(accepted.kind).toBe("steer")
    await reachState(run.id, "succeeded")

    expect(starts.get(run.id)?.attachments).toEqual({
      images: [block(first)],
      lines: [],
    })
    const [message] = steers.get(run.id) ?? []
    expect(message).toMatchObject({ id: accepted.id, images: [block(second)] })
    const stored = await readEventsAfter(db, run.id, 0)
    const steerEvent = stored.find((event) => event.type === "steer")
    expect(steerEvent).toMatchObject({
      id: accepted.id,
      attachments: [{ id: two.id }],
    })
    expect(stored.some((event) => event.type === "steer.read")).toBe(true)
    const log = JSON.stringify(stored)
    expect(log).not.toContain(block(first).source.data)
    expect(log).not.toContain(block(second).source.data)
  }, 20_000)

  test("the first message keeps the order of the request, not of the uploads", async () => {
    // Bug: the owner uploads b.png and then a.png and starts with [a, b],
    // and the model and the run list get b then a.
    const bBytes = png(10, 10, 256)
    const aBytes = png(10, 10, 256)
    const b = await upload(bBytes, "b.png")
    const a = await upload(aBytes, "a.png")
    const started = await postJson("/api/runs", {
      agentId: "echo",
      input: "plan",
      attachments: [a.id, b.id],
    })
    expect(started.status).toBe(201)
    const { run } = (await started.json()) as RunResponse
    await reachState(run.id, "succeeded")

    expect(starts.get(run.id)?.attachments?.images).toEqual([
      block(aBytes),
      block(bBytes),
    ])
    const list = (await (
      await api(`${base}/api/runs?agent=echo`)
    ).json()) as AllRunsResponse
    const listed = list.runs.find((entry) => entry.id === run.id)
    expect(listed?.attachments.map((attachment) => attachment.id)).toEqual([
      a.id,
      b.id,
    ])
  }, 20_000)

  test("a message to a run that waits for an approval keeps its image for the resume", async () => {
    // Bug: a message of the owner loses its image when the run waits for an
    // approval.
    const started = await postJson("/api/runs", { agentId: "waiter" })
    expect(started.status).toBe(201)
    const { run } = (await started.json()) as RunResponse
    await reachState(run.id, "waiting")
    const picture = png(10, 10, 4096)
    const attachment = await upload(picture)
    const noted = await steer(run.id, "See this.", [attachment.id])
    expect(((await noted.json()) as SteerRunResponse).kind).toBe("note")
    const stored = await readEventsAfter(db, run.id, 0)
    expect(stored.find((event) => event.type === "note")).toMatchObject({
      text: "See this.",
      attachments: [{ id: attachment.id }],
    })

    const [approval] = await listApprovals(db, run.id)
    await createApprovals({ db, executor }).answer(approval?.id ?? "", {
      decision: "approve",
    })
    await reachState(run.id, "succeeded")

    expect(resumes.get(run.id)?.attachments?.images).toEqual([block(picture)])
  }, 20_000)
})

describe("the file of a steer", () => {
  test("leaves the sandbox when the owner removes the steer", async () => {
    // Bug: the owner removes a steer to take back a wrong or private file,
    // and the agent can still read the file in /work/attachments.
    // The next model call reads the steer, so it waits for the remove.
    const { promise: hold, resolve: letGo } = Promise.withResolvers<void>()
    holds.set(filer.id, hold)
    const started = await postJson("/api/runs", {
      agentId: filer.id,
      input: "plan",
    })
    expect(started.status).toBe(201)
    const { run } = (await started.json()) as RunResponse
    await sandbox.create(run.id, {
      image: "tiller-sandbox:test",
      limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
    })
    await waitFor(
      () =>
        events.some((e) => e.runId === run.id && e.event.type === "tool.input"),
      "the tool call",
    )
    const file = await upload(new TextEncoder().encode("private\n"), "a.txt")
    const steered = await steer(run.id, "Read this.", [file.id])
    const { id } = (await steered.json()) as SteerRunResponse
    const path = "/work/attachments/a.txt"
    try {
      expect(await sandbox.readFile(run.id, path)).toBeDefined()

      const removed = await api(`${base}/api/runs/${run.id}/steer/${id}`, {
        method: "DELETE",
        headers: { origin },
      })
      expect(removed.status).toBe(200)
      expect(await sandbox.readFile(run.id, path)).toBeUndefined()
      expect((await getAttachment(db, file.id))?.runId).toBeNull()
    } finally {
      letGo()
    }
    await reachState(run.id, "succeeded")
  }, 20_000)

  test("leaves the sandbox when the steer drops, and the upload can go again", async () => {
    // Bug: the run ends before the model reads a steer, and its file stays in
    // /work/attachments, where a follow-up on a copy of the volume reads it.
    const started = await postJson("/api/runs", {
      agentId: filer.id,
      input: "plan",
    })
    expect(started.status).toBe(201)
    const { run } = (await started.json()) as RunResponse
    // The run waits after its last model call, so no model call reads the
    // steer.
    const end = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    endHolds.set(run.id, { hold: end.promise, reached: reached.resolve })
    await sandbox.create(run.id, {
      image: "tiller-sandbox:test",
      limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
    })
    await reached.promise
    const file = await upload(new TextEncoder().encode("private\n"), "b.txt")
    const path = "/work/attachments/b.txt"
    let id: string
    try {
      const steered = await steer(run.id, "Read this.", [file.id])
      expect(steered.status).toBe(200)
      id = ((await steered.json()) as SteerRunResponse).id
      expect(await sandbox.readFile(run.id, path)).toBeDefined()
    } finally {
      end.resolve()
    }

    await reachState(run.id, "succeeded")
    const stored = await readEventsAfter(db, run.id, 0)
    expect(stored.at(-1)).toMatchObject({ type: "steer.drop", id })
    expect(await sandbox.readFile(run.id, path)).toBeUndefined()
    expect((await getAttachment(db, file.id))?.runId).toBeNull()

    // The upload is unsent again, so a steer of another run writes it again.
    const other = await postJson("/api/runs", {
      agentId: filer.id,
      input: "plan",
    })
    const next = ((await other.json()) as RunResponse).run
    const nextEnd = Promise.withResolvers<void>()
    const nextReached = Promise.withResolvers<void>()
    endHolds.set(next.id, {
      hold: nextEnd.promise,
      reached: nextReached.resolve,
    })
    await sandbox.create(next.id, {
      image: "tiller-sandbox:test",
      limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
    })
    await nextReached.promise
    try {
      expect((await steer(next.id, "Read this.", [file.id])).status).toBe(200)
      expect((await getAttachment(db, file.id))?.runId).toBe(next.id)
      expect(await sandbox.readFile(next.id, path)).toEqual(
        new TextEncoder().encode("private\n"),
      )
    } finally {
      nextEnd.resolve()
    }
    await reachState(next.id, "succeeded")
  }, 20_000)
})

describe("a follow-up", () => {
  async function endedEcho(): Promise<string> {
    const started = await postJson("/api/runs", {
      agentId: "echo",
      input: "plan",
    })
    const { run } = (await started.json()) as RunResponse
    await reachState(run.id, "succeeded")
    return run.id
  }

  test("sends its image in the first message of its fork", async () => {
    // Bug: the follow-up route refuses attachments, and the fork of a
    // follow-up starts with no image.
    const source = await endedEcho()
    const picture = png(10, 10, 256)
    const uploaded = await upload(picture, "chart.png")
    const response = await postJson(`/api/runs/${source}/follow-up`, {
      text: "",
      attachments: [uploaded.id],
    })
    expect(response.status).toBe(201)
    const { run } = (await response.json()) as FollowUpResponse
    expect((await getAttachment(db, uploaded.id))?.runId).toBe(run.id)
    await waitFor(() => resumes.has(run.id), "the fork of the follow-up")
    expect(resumes.get(run.id)?.attachments?.images).toEqual([block(picture)])
  }, 20_000)

  test("of a run that failed for size is refused with too_large", async () => {
    // Bug: a follow-up of a chat over the cap of the model proxy queues, and
    // fails again with the same history.
    const source = await endedEcho()
    await db.query(
      "UPDATE runs SET state = 'failed', failure_message = $2 WHERE id = $1",
      [source, TOO_LARGE_MESSAGE],
    )
    expect(
      await errorOf(
        await postJson(`/api/runs/${source}/follow-up`, { text: "Go on." }),
      ),
    ).toEqual([409, "too_large"])
  }, 20_000)
})
