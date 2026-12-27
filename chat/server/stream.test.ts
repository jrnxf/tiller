// The stream of one session, on a log in memory. The app gives the log, so
// these tests need no app.

import { describe, expect, test } from "bun:test"

import { sseResponse } from "./sse"
import {
  lastEventId,
  openSession,
  type EventLog,
  type LogNotice,
  type OpenState,
  type Replay,
} from "./stream"

import type { SessionInfo, StoredEvent } from "../protocol"

function ended(seq: number, step: number): StoredEvent {
  return {
    type: "step.end",
    step,
    kind: "text",
    status: "done",
    durationMs: 1,
    text: `Step ${step}.`,
    seq,
  }
}

/** A log that calls `during` between the subscribe and the end of the read. */
function logOf(options: {
  events?: StoredEvent[]
  open?: OpenState
  replay?: Partial<Replay>
  during?: (notify: (notice: LogNotice) => void) => void
}) {
  const listeners = new Set<(notice: LogNotice) => void>()
  const notify = (notice: LogNotice) => {
    for (const listener of listeners) listener(notice)
  }
  const log: EventLog = {
    follow(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open: () => options.open ?? { block: null, toolOutputs: [] },
    replay: async (after) => ({
      end: null,
      events: (async function* () {
        for (const event of options.events ?? []) {
          if (event.seq > after) yield { event, at: new Date(event.seq * 1000) }
        }
        options.during?.(notify)
      })(),
      ...options.replay,
    }),
  }
  return { log, notify, listeners }
}

/** The frames of the stream, as `name` and the data that the client reads. */
async function framesOf(log: EventLog, after = 0, then?: () => void) {
  const write = await openSession(log, { after })
  if (write === null) throw new Error("The log has no session.")
  const request = new Request("http://service.test/events")
  const response = sseResponse(
    request,
    { server: null, keepaliveMs: 60_000, onError: console.error },
    async (stream) => {
      await write(stream)
      then?.()
    },
  )
  const text = await response.text()
  return text.split("\n\n").flatMap((frame) => {
    const name = /^event: (.*)$/m.exec(frame)?.[1]
    const data = /^data: (.*)$/m.exec(frame)?.[1]
    return name === undefined || name === "clock" || data === undefined
      ? []
      : [{ name, data: JSON.parse(data) as Record<string, unknown> }]
  })
}

describe("the stream of a session", () => {
  test("an event that comes during the replay is lost, or comes two times", async () => {
    const { log, notify, listeners } = logOf({
      events: [ended(1, 1), ended(2, 2)],
      // The read has event 2 already, and misses event 3.
      during: (send) => {
        send({ type: "event", event: ended(2, 2) })
        send({ type: "event", event: ended(3, 3) })
      },
    })
    const frames = await framesOf(log, 1, () => {
      notify({ type: "event", event: ended(4, 4) })
      notify({ type: "end", state: "succeeded" })
    })
    expect(frames.map(({ name, data }) => data.seq ?? name)).toEqual([
      2,
      "live",
      3,
      4,
      "end",
    ])
    // The time is the one of the log, not the one of the send.
    expect(frames[0]?.data.loggedAt).toBe(2_000)
    expect(listeners.size).toBe(0)
  })

  test("a client that joins in the middle of a block misses its start, or gets the text of an ended block two times", async () => {
    const { log, notify } = logOf({
      events: [ended(1, 1)],
      open: {
        block: { step: 2, kind: "text", text: "Half of" },
        toolOutputs: [{ step: 1, toolUseId: "t1", text: "done", cut: false }],
      },
    })
    const frames = await framesOf(log, 0, () => {
      notify({
        type: "event",
        event: { type: "text.delta", step: 2, text: " it.", stored: false },
      })
      notify({
        type: "event",
        event: { type: "text.delta", step: 1, text: "late", stored: false },
      })
      notify({
        type: "event",
        event: {
          type: "tool.output",
          step: 3,
          toolUseId: "t3",
          text: "line",
          stored: false,
        },
      })
      notify({ type: "end", state: "succeeded" })
    })
    expect(frames.slice(1)).toEqual([
      {
        name: "snapshot",
        data: {
          type: "snapshot",
          open: {
            block: { step: 2, kind: "text", text: "Half of" },
            toolOutputs: [],
          },
        },
      },
      { name: "live", data: { type: "live" } },
      {
        name: "text.delta",
        data: { type: "text.delta", step: 2, text: " it." },
      },
      {
        name: "tool.output",
        data: { type: "tool.output", step: 3, toolUseId: "t3", text: "line" },
      },
      { name: "end", data: { type: "end", state: "succeeded" } },
    ])
  })

  test("a client that joins shows an old state of the session", async () => {
    const at = (state: "running" | "waiting"): SessionInfo => ({
      state,
      can: { send: false, cancel: true, approvals: true, attachments: false },
      options: [],
      queued: [],
    })
    const { log, notify } = logOf({
      replay: { session: at("running") },
    })
    const frames = await framesOf(log, 0, () => {
      notify({ type: "session", session: at("waiting") })
      notify({ type: "end", state: "succeeded" })
    })
    expect(frames.map(({ name, data }) => data.state ?? name)).toEqual([
      "running",
      "live",
      "waiting",
      "succeeded",
    ])
  })

  test("a client whose cursor the log no longer holds waits for ever", async () => {
    const { log } = logOf({ replay: { reset: true } })
    expect(await framesOf(log, 9)).toEqual([
      { name: "reset", data: { type: "reset" } },
    ])
  })

  test("a session that does not exist leaves a listener", async () => {
    const { log, listeners } = logOf({})
    expect(
      await openSession({ ...log, replay: async () => null }, { after: 0 }),
    ).toBeNull()
    const down = () => Promise.reject(new Error("The database is down."))
    await expect(
      openSession({ ...log, replay: down }, { after: 0 }),
    ).rejects.toThrow("down")
    expect(listeners.size).toBe(0)
  })

  test("a client that connects again reads the whole session", () => {
    const cursor = (query: string, header?: string) =>
      lastEventId(
        new Request(`http://service.test/events${query}`, {
          headers: header === undefined ? {} : { "Last-Event-ID": header },
        }),
      )
    expect(cursor("")).toBe(0)
    expect(cursor("", "7")).toBe(7)
    expect(cursor("?lastEventId=5")).toBe(5)
    expect(cursor("?lastEventId=5", "7")).toBe(7)
    for (const wrong of ["-1", "1.5", "x", "99999999999999999999"]) {
      expect(cursor("", wrong)).toBeNull()
    }
  })
})
