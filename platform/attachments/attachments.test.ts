// The store, the claim, the delivery to the sandbox and the sweep of the
// attachments (interactive session spec 5.5, 8, 9), on a real Postgres and a
// real data folder.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { getAttachment, toRef, unsentBytes } from "../db/attachments"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  createRun,
  moveRun,
  readEventsAfter,
  setRunSession,
} from "../db/runs"
import { insertWorkspace, markWorkspaceRemoved } from "../db/workspaces"
import { recoverRun } from "../runs/recovery"
import { createFakeSandbox } from "../sandbox"
import { AttachmentError, createAttachments } from "./service"
import {
  createAttachmentStore,
  UploadError,
  type AttachmentStore,
} from "./store"
import { sweepAttachments } from "./sweep"
import { defineAgent, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { wrappedDb } from "@/tests/support/faulty-db"

import type { Registry } from "../registry"

const base = {
  description: "An agent for the attachment tests.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 2 },
  title: () => "Attachments",
  prompt: () => "Go.",
} as const
const imager = defineAgent({ ...base, id: "imager" })
const coder = defineAgent({
  ...base,
  id: "coder",
  workspace: { repository: "example/repo" },
})
const agents: Agent[] = [imager, coder]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
let dataDir: string
let store: AttachmentStore

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  dataDir = await mkdtemp(join(tmpdir(), "attachments-test-"))
  store = createAttachmentStore({ db, dataDir, minFreeDiskGb: 0 })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
  if (dataDir !== undefined) await rm(dataDir, { recursive: true, force: true })
})

/** A PNG head that the sniff reads, padded to `size` bytes. */
function png(width: number, height: number, size = 64): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set(new TextEncoder().encode("IHDR"), 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

const utf8 = (text: string) => new TextEncoder().encode(text)
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

/** A body that sends its bytes only after `gate`. */
function gated(bytes: Uint8Array, gate: Promise<void>) {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await gate
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function upload(bytes: Uint8Array, name = "file.bin", into = store) {
  return into.upload({
    name,
    length: bytes.byteLength,
    body: gated(bytes, Promise.resolve()),
  })
}

function newRun(agentId: string) {
  return createRun(db, {
    agentId,
    trigger: { kind: "manual" },
    title: "Attachments",
    pool: "api",
  })
}

async function refusal(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => null,
    (error: unknown) => error,
  )
}

describe("the store", () => {
  test("two uploads at one time cannot both pass the pending limit or the free disk", async () => {
    // Bug: an upload in flight has no row yet, so a check of the rows alone
    // lets uploads at one time fill the disk of the host.
    const unsent = await unsentBytes(db)
    const stores = [
      createAttachmentStore({
        db,
        dataDir,
        minFreeDiskGb: 0,
        pendingBytes: unsent + 150,
      }),
      createAttachmentStore({
        db,
        dataDir,
        minFreeDiskGb: 0,
        readDisk: async () => ({ totalBytes: 10_000, freeBytes: 150 }),
      }),
    ]
    for (const one of stores) {
      const { promise: gate, resolve: open } = Promise.withResolvers<void>()
      const first = one.upload({
        name: "first.txt",
        length: 100,
        body: gated(new Uint8Array(100), gate),
      })
      const second = await refusal(
        upload(new Uint8Array(100), "second.txt", one),
      )
      expect(second).toBeInstanceOf(UploadError)
      expect((second as UploadError).status).toBe(507)
      open()
      expect((await first).bytes).toBe(100)
    }
  })

  test("a check that read the unsent total before an upload landed still counts that upload", async () => {
    // Bug: the check reads the total before the row of the first upload,
    // and its reservation after the first upload freed it, so it counts
    // the first upload nowhere.
    const unsent = await unsentBytes(db)
    const { promise: held, resolve: hold } = Promise.withResolvers<void>()
    const { promise: release, resolve: letGo } = Promise.withResolvers<void>()
    const { promise: inserted, resolve: landed } = Promise.withResolvers<void>()
    let totals = 0
    const slow = wrappedDb(db, async (text, _values, send) => {
      const result = await send()
      if (/^insert into "attachments"/i.test(text)) landed()
      if (
        /^select sum\("bytes"\) from "attachments"/i.test(text) &&
        ++totals === 2
      ) {
        hold()
        await release
      }
      return result
    })
    const one = createAttachmentStore({
      db: slow,
      dataDir,
      minFreeDiskGb: 0,
      pendingBytes: unsent + 150,
    })
    const { promise: gate, resolve: open } = Promise.withResolvers<void>()
    const first = one.upload({
      name: "first.txt",
      length: 100,
      body: gated(new Uint8Array(100), gate),
    })
    const second = refusal(upload(new Uint8Array(100), "second.txt", one))
    await held
    open()
    await inserted
    letGo()

    expect((await second) as UploadError).toBeInstanceOf(UploadError)
    expect((await first).bytes).toBe(100)
  })
})

describe("the claim", () => {
  test("two sends that name one upload at one time: one gets it, and the other leaves its other upload unsent", async () => {
    // Bug: one file goes with two messages, or a refused send loses its
    // other files.
    const service = createAttachments({ db, store, registry })
    const [a, b, c] = await Promise.all([
      upload(png(4, 4), "a.png"),
      upload(png(4, 4), "b.png"),
      upload(png(4, 4), "c.png"),
    ])
    const [one, two] = await Promise.all([newRun("imager"), newRun("imager")])

    const results = await Promise.allSettled([
      service.claim([a.id, b.id], { run: one, steerId: null }),
      service.claim([b.id, c.id], { run: two, steerId: null }),
    ])

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1)
    const lost = results.find((result) => result.status === "rejected")
    expect(lost?.reason).toBeInstanceOf(AttachmentError)
    expect((lost?.reason as AttachmentError | undefined)?.reason).toBe(
      "attachment_taken",
    )
    const winner = results[0]?.status === "fulfilled" ? one : two
    const leftOver = winner === one ? c : a
    expect((await getAttachment(db, b.id))?.runId).toBe(winner.id)
    expect((await getAttachment(db, leftOver.id))?.runId).toBeNull()
  })
})

describe("the chat limit", () => {
  test("counts the runs that a follow-up continues, and only the first message that a retry from the start holds", async () => {
    // Bug: a follow-up passes the image limit of its chat, and a retry from
    // the start is refused for steers that its new session never holds.
    const service = createAttachments({ db, store, registry })
    const images = (count: number) =>
      Promise.all(
        Array.from({ length: count }, (_, i) => upload(png(4, 4), `${i}.png`)),
      )
    const ids = async (count: number) =>
      (await images(count)).map((one) => one.id)
    const full = await newRun("imager")
    await service.claim(await ids(5), { run: full, steerId: null })
    await service.claim(await ids(5), { run: full, steerId: randomUUID() })
    const followUp = await createRun(db, {
      agentId: "imager",
      trigger: { kind: "followup" },
      title: "Attachments",
      pool: "api",
      continues: full.id,
      chain: full.id,
    })
    const over = await refusal(
      service.claim(await ids(1), { run: followUp, steerId: null }),
    )
    expect((over as AttachmentError).reason).toBe("attachment_limit")

    const steered = await newRun("imager")
    await service.claim(await ids(1), { run: steered, steerId: null })
    await service.claim(await ids(5), { run: steered, steerId: randomUUID() })
    await service.claim(await ids(4), { run: steered, steerId: randomUUID() })
    const retry = await createRun(db, {
      agentId: "imager",
      trigger: { kind: "retry", detail: { from: "start" } },
      title: "Attachments",
      pool: "api",
      retryOf: steered.id,
      chain: steered.chain,
    })
    const claimed = await service.claim(await ids(5), {
      run: retry,
      steerId: randomUUID(),
    })
    expect(claimed).toHaveLength(5)
  })
})

describe("the delivery", () => {
  test("an image goes as a block, and a file goes to /work/attachments under a free name", async () => {
    // Bug: an attached file replaces a file that the agent wrote in its
    // workspace.
    const sandbox = createFakeSandbox()
    const service = createAttachments({ db, store, registry, sandbox })
    const run = await newRun("coder")
    await sandbox.create(run.id, {
      image: "tiller-sandbox:test",
      limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
    })
    const mine = utf8("The notes of the agent.")
    await sandbox.writeFile(run.id, "/work/attachments/notes.txt", mine)
    const picture = png(4, 3)
    const notes = utf8("The notes of the owner.")
    const image = await upload(picture, "shot.png")
    const file = await upload(notes, "../notes.txt")
    await service.claim([image.id, file.id], { run, steerId: null })

    const message = await service.forStream(run, "start")

    expect(message?.images).toEqual([
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: base64(picture),
        },
      },
    ])
    expect(message?.lines).toEqual([
      "Attached: /work/attachments/notes-2.txt (23 B)",
    ])
    expect(
      await sandbox.readFile(run.id, "/work/attachments/notes-2.txt"),
    ).toEqual(notes)
    expect(
      await sandbox.readFile(run.id, "/work/attachments/notes.txt"),
    ).toEqual(mine)
    // A retry from the step has the message in its copied session.
    expect(await service.forStream(run, "fork")).toBeUndefined()
  })

  test("a follow-up that two restarts cut before its first step still gets the image of its read steer once", async () => {
    // Bug: the new fork of the follow-up lost the image of a steer that the
    // cut stream read, as only unread notes carried attachments.
    const service = createAttachments({ db, store, registry })
    const source = await newRun("imager")
    await setRunSession(db, source.id, {
      sessionId: randomUUID(),
      mapperState: null,
    })
    const followUp = await createRun(db, {
      agentId: "imager",
      trigger: { kind: "followup" },
      title: "Attachments",
      pool: "api",
      continues: source.id,
      chain: source.id,
    })
    await moveRun(db, followUp.id, "running")
    const picture = png(4, 4)
    const steerId = randomUUID()
    const [image] = await service.claim(
      [(await upload(picture, "map.png")).id],
      { run: followUp, steerId },
    )
    const runStart = (seq: number) => ({
      type: "run.start" as const,
      model: "claude-haiku-5-5",
      tools: [],
      sessionId: randomUUID(),
      resumed: false,
      seq,
    })
    await appendEvents(db, followUp.id, [
      runStart(1),
      {
        type: "steer",
        id: steerId,
        text: "Read the map.",
        attachments: [toRef(image!)],
        seq: 2,
      },
      { type: "steer.read", id: steerId, seq: 3 },
    ])

    const first = await recoverRun(db, followUp)
    const last = (await readEventsAfter(db, followUp.id, 0)).at(-1)?.seq ?? 0
    await appendEvents(db, followUp.id, [runStart(last + 1)])
    const second = await recoverRun(db, followUp)
    const message = await service.forStream(followUp, "follow-up")

    expect([first.kind, second.kind]).toEqual(["refork", "refork"])
    expect(message?.images.map((block) => block.source.data)).toEqual([
      base64(picture),
    ])
  })
})

describe("a shown file", () => {
  test("a file that the agent shows cannot put a line break, a bidi control, a hidden character or a stack of marks in its name", async () => {
    // Bug: the name of a shown file kept U+2028 and U+202E, so the chat
    // showed a second line, or `txt.exe` as `exe.txt`. It kept a zero-width
    // space, a tag character, a braille blank and a lone surrogate, which
    // show nothing, and a stack of marks, which draws over the text next to
    // it. It cut the name at a `\`, which Linux keeps in a name, so
    // `a\..` showed as `..`.
    const service = createAttachments({ db, store, registry })
    const run = await newRun("imager")

    const shown = await service.show(run, {
      name: "/home/user/a\\no\u200Btes\u{E0041}\u2028second line\u202Etxt\u2800\uD800.e\u0301\u0301\u0301\u0301xe",
      bytes: utf8("The notes."),
      toolUseId: "toolu_show",
      caption: null,
    })

    const plain = "a_no_tes__second line_txt__.e\u0301\u0301\u0301_xe"
    expect(shown.name).toBe(plain)
    expect((await getAttachment(db, shown.id))?.name).toBe(plain)
  })
})

describe("the sweep", () => {
  test("removes old unsent uploads, the uploads of ended chats and lost files, and keeps the rest", async () => {
    // Bug: uploads fill the data folder for ever.
    const service = createAttachments({ db, store, registry })
    const old = await upload(utf8("old"))
    await db.query(
      "UPDATE attachments SET unsent_since = now() - interval '25 hours' WHERE id = $1",
      [old.id],
    )
    const fresh = await upload(utf8("fresh"))
    const ended = await newRun("coder")
    const ofEnded = await upload(utf8("of an ended run"))
    await service.claim([ofEnded.id], { run: ended, steerId: null })
    await moveRun(db, ended.id, "running")
    await moveRun(db, ended.id, "succeeded")
    await insertWorkspace(db, { runId: ended.id, volume: "v", branch: "b" })
    await markWorkspaceRemoved(db, ended.id)
    const queued = await newRun("coder")
    const ofQueued = await upload(utf8("of a queued run"))
    await service.claim([ofQueued.id], { run: queued, steerId: null })
    const lost = randomUUID()
    await Bun.write(join(dataDir, "attachments", lost), "lost")
    const temp = randomUUID()
    await Bun.write(join(dataDir, "attachments", "tmp", temp), "cut")

    await sweepAttachments({ db, store, keepDays: 7 })

    for (const gone of [old, ofEnded]) {
      expect((await getAttachment(db, gone.id))?.removedAt).not.toBeNull()
      expect(await store.read(gone.id)).toBeNull()
    }
    for (const kept of [fresh, ofQueued]) {
      expect((await getAttachment(db, kept.id))?.removedAt).toBeNull()
      expect(await store.read(kept.id)).not.toBeNull()
    }
    expect(await store.read(lost)).toBeNull()
    expect(
      await Bun.file(join(dataDir, "attachments", "tmp", temp)).exists(),
    ).toBe(false)
  })

  test("keeps the uploads of a chat while its follow-up runs", async () => {
    // Bug: the follow-up removes the workspace of the run that it continues
    // at its checkpoint, and the sweep then removes the uploads of a live
    // chat.
    const service = createAttachments({ db, store, registry })
    const first = await newRun("coder")
    const notes = await upload(utf8("The notes of the owner."))
    await service.claim([notes.id], { run: first, steerId: null })
    await moveRun(db, first.id, "running")
    await moveRun(db, first.id, "succeeded")
    await insertWorkspace(db, { runId: first.id, volume: "v", branch: "b" })
    const followUp = await createRun(db, {
      agentId: "coder",
      trigger: { kind: "followup" },
      title: "Attachments",
      pool: "api",
      continues: first.id,
      chain: first.chain,
    })
    await moveRun(db, followUp.id, "running")
    await insertWorkspace(db, { runId: followUp.id, volume: "w", branch: "b" })
    await markWorkspaceRemoved(db, first.id)

    await sweepAttachments({ db, store, keepDays: 7 })

    expect((await getAttachment(db, notes.id))?.removedAt).toBeNull()
    expect(await store.read(notes.id)).not.toBeNull()
  })
})
