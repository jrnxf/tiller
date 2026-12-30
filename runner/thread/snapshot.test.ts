// A reader that opens a thread in the middle of a step (thread protocol spec
// 5.4). The test serves the core with the fake driver on a socket and reads
// the stream as the app does, so it proves the frames that the app gets.
import { PROTOCOL_VERSION, type Command } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeDriver } from "../drivers/fake"
import { startServer } from "../server/server"
import { trackOpen } from "./snapshot"

import type { HostFrame } from "./host"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

type Message = { name: string; data: Record<string, unknown> }

/** The SSE messages of a body, as they come. */
async function* messages(response: Response): AsyncGenerator<Message> {
  if (response.body === null) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      buffer += chunk.value
      for (let cut = buffer.indexOf("\n\n"); cut !== -1;) {
        const text = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        cut = buffer.indexOf("\n\n")
        const name = /^event: (.*)$/m.exec(text)?.[1] ?? "message"
        const data = /^data: (.*)$/m.exec(text)?.[1] ?? "{}"
        yield { name, data: JSON.parse(data) as Message["data"] }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/**
 * A reader of the stream that keeps the live text of step 1, by the rule of
 * the protocol: a snapshot replaces the text, a delta appends to it.
 */
function reader(stream: AsyncGenerator<Message>) {
  let text = ""
  return {
    /** Reads until `stop` holds for a message, and gives the text then. */
    async until(stop: (message: Message) => boolean): Promise<string> {
      for (;;) {
        const next = await stream.next()
        if (next.done === true) throw new Error("The stream ended.")
        const { name, data } = next.value
        if (name === "snapshot") {
          const open = data.open as {
            block: { step: number; text: string } | null
          }
          if (open.block?.step === 1) text = open.block.text
        } else if (name === "text.delta" && data.step === 1) {
          text += String(data.text)
        }
        if (stop(next.value)) return text
      }
    },
  }
}

test("a reader that joins in the middle of a step holds the text of a reader from the start", async () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-snapshot-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const drivers: FakeDriver[] = []
  const delta = (text: string) =>
    ({
      kind: "live",
      delta: { type: "text.delta", step: 1, text, stored: false },
    }) as const
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) => {
      const fake = makeFakeDriver({
        sink,
        script: () => ({
          steps: [
            {
              kind: "event",
              event: { type: "step.start", step: 1, kind: "text" },
            },
            delta("Hello, "),
            delta("wor"),
            { kind: "hold" },
            delta("ld."),
            {
              kind: "event",
              event: {
                type: "step.end",
                step: 1,
                kind: "text",
                status: "done",
                durationMs: 5,
                text: "Hello, world.",
              },
            },
          ],
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      })
      drivers.push(fake)
      return fake
    },
    keepAwake: { setTurns() {}, stop() {} },
  })
  cleanups.push(() => core.stop())
  const server = startServer({ folder, core, name: "test mac" })
  cleanups.push(() => server.stop())
  const read = (thread: string) =>
    fetch(`http://runner/v1/threads/${thread}/events`, {
      headers: { "Protocol-Version": String(PROTOCOL_VERSION) },
      unix: server.path,
    } as RequestInit)

  const thread = crypto.randomUUID()
  const create: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Say hello." },
  }
  expect(await core.command(create)).toMatchObject({ state: "accepted" })
  // The first reader opens the thread before the step starts.
  const first = reader(messages(await read(thread)))
  await first.until((m) => m.name === "live")
  const driver = drivers[0]
  if (driver === undefined) throw new Error("No driver.")
  await driver.held()

  // The second reader opens it while the step streams.
  const late = reader(messages(await read(thread)))
  await late.until((m) => m.name === "live")
  driver.release()

  const lastDelta = (m: Message) =>
    m.name === "text.delta" && m.data.text === "ld."
  const fromStart = await first.until(lastDelta)
  const joined = await late.until(lastDelta)
  expect(fromStart).toBe("Hello, world.")
  expect(joined).toBe(fromStart)
})

test("a delta that the host shows after the end of its step opens nothing", () => {
  // One write shows its entries before its deltas, so the last delta of a
  // step can come after its `step.end`.
  const tracker = trackOpen()
  let seq = 0
  const entry = (event: {
    type: string
    [key: string]: unknown
  }): HostFrame => {
    seq += 1
    return { type: "entry", entry: { seq, at: seq, turn: "t1", event } }
  }
  tracker.see(entry({ type: "step.start", step: 1, kind: "text" }))
  tracker.see(entry({ type: "step.start", step: 2, kind: "tool" }))
  tracker.see(
    entry({ type: "step.end", step: 1, kind: "text", status: "done" }),
  )
  tracker.see(
    entry({ type: "step.end", step: 2, kind: "tool", status: "done" }),
  )
  tracker.see({
    type: "delta",
    turn: "t1",
    delta: { type: "text.delta", step: 1, text: "late", stored: false },
  })
  tracker.see({
    type: "delta",
    turn: "t1",
    delta: {
      type: "tool.output",
      step: 2,
      toolUseId: "call-1",
      text: "late",
      stored: false,
    },
  })
  expect(tracker.open()).toBeNull()
})
