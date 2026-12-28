// The tests of the attachment store (runner issue 09). Each test runs in a
// data folder of its own.
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { openStore } from "../store/store"
import { ATTACHMENTS_FOLDER, makeAttachmentStore } from "./store"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-attachments-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const HOUR = 60 * 60 * 1000

// A show that did not commit discards its bytes (runner spec 5.10). The
// same bytes can be the upload of the owner too: those must stay.
test("a discard of a show removes the file that the owner uploaded", async () => {
  const folder = tempFolder()
  const store = openStore({ folder })
  cleanups.push(() => store.close())
  const files = makeAttachmentStore({ folder, rows: store.attachments })
  const bytes = (text: string) => new TextEncoder().encode(text)
  const exists = (id: string) =>
    existsSync(join(folder, ATTACHMENTS_FOLDER, id))

  // The owner uploaded the bytes first.
  const upload = await files.put(bytes("the draft"), "draft.txt")
  const show = await files.put(bytes("the draft"), "draft.txt")
  expect(await files.discard(show)).toBe(false)
  expect(exists(upload.id)).toBe(true)

  // The owner uploaded the bytes during the show.
  const first = await files.put(bytes("the page"), "page.html")
  await files.put(bytes("the page"), "page.html")
  expect(await files.discard(first)).toBe(false)
  expect(exists(first.id)).toBe(true)

  // A thread holds the bytes of the show.
  const held = await files.put(bytes("the notes"), "notes.md")
  const lane = store.lane("a-thread")
  lane.append(undefined, {
    type: "thread.start",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "",
    permissionMode: "default",
  })
  lane.commit({
    create: { logId: "a-log", provider: "fake", place: {} },
    holds: [held.id],
  })
  expect(await files.discard(held)).toBe(false)
  expect(exists(held.id)).toBe(true)

  // Bytes that only the show put are removed, with their row.
  const own = await files.put(bytes("the chart"), "chart.svg")
  expect(await files.discard(own)).toBe(true)
  expect(exists(own.id)).toBe(false)
  expect(store.attachments.get(own.id)).toBeNull()
})

test("the sweep removes a file that a thread still names", async () => {
  const folder = tempFolder()
  let now = 1_000_000
  const runner: Runner = startRunner({
    folder,
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: () => ({ steps: [], result: stoppedResult }),
      }),
    keepAwake: { setTurns() {}, stop() {} },
    now: () => now,
  })
  cleanups.push(() => runner.stop())
  const files = runner.attachments
  const sent = await files.put(new Uint8Array([1]), "sent.txt")
  const unsent = await files.put(new Uint8Array([3]), "unsent.txt")
  const thread = crypto.randomUUID()
  expect(
    await runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner: runner.id,
      place: {},
      provider: "fake",
      model: "",
      permissionMode: "default",
      message: {
        id: crypto.randomUUID(),
        text: "See this.",
        attachments: [sent],
      },
    }),
  ).toMatchObject({ state: "accepted" })
  const stored = (id: string) =>
    existsSync(join(folder, ATTACHMENTS_FOLDER, id))

  // Under 24h, each one stays.
  now += 23 * HOUR
  await files.sweep(now)
  expect([sent, unsent].map((file) => stored(file.id))).toEqual([true, true])

  now += 2 * HOUR
  await files.sweep(now)
  expect(stored(sent.id)).toBe(true)
  expect(stored(unsent.id)).toBe(false)
  expect(await files.open(unsent.id)).toBeNull()

  // A delete of the thread lets its file go.
  expect(
    await runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.delete",
    }),
  ).toMatchObject({ state: "accepted" })
  await files.sweep(now)
  expect(stored(sent.id)).toBe(false)
})
