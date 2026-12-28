import { describe, expect, test } from "bun:test"

import {
  SessionGoneError,
  type Cursor,
  type SessionFrame,
  type SessionEvent,
  type SessionInfo,
  type SessionSource,
  type StoredEvent,
} from "../protocol"
import {
  follow,
  type FollowClock,
  initialSessionView,
  parseSseFrame,
  reduceSessionView,
  segmentOf,
  type SessionAction,
  type SessionView,
} from "./session-stream"
import { writesUnseen } from "./steps"

function event(cursor: string, data: StoredEvent | SessionEvent) {
  return {
    type: "frame",
    frame: { type: "event", cursor, event: data },
  } as const
}

function frame(data: SessionFrame): SessionAction {
  return { type: "frame", frame: data }
}

function play(actions: SessionAction[], from = initialSessionView()) {
  return actions.reduce(reduceSessionView, from)
}

function textOf(view: SessionView, step: number): string | undefined {
  return segmentOf(view, "")?.view.steps.find((s) => s.step === step)?.text
}

const runStart: StoredEvent = {
  seq: 1,
  type: "run.start",
  model: "claude-haiku-5-5",
  tools: [],
  sessionId: "session-1",
  resumed: false,
}

const textStart: StoredEvent = {
  seq: 2,
  type: "step.start",
  step: 1,
  kind: "text",
}

const idle: SessionInfo = {
  state: "idle",
  can: { send: false, cancel: false, approvals: false, attachments: false },
  options: [],
  queued: [],
}

describe("reduceSessionView", () => {
  // Bug: after a reload in the middle of a reply, the reply shows its start
  // two times, or loses it.
  test("a join in the middle of a block shows the partial text once, then the live text", () => {
    const view = play([
      event("1", runStart),
      event("2", textStart),
      frame({ type: "delta", kind: "text", step: 1, text: "Hel" }),
      frame({
        type: "snapshot",
        open: {
          block: { step: 1, kind: "text", text: "Hello " },
          toolOutputs: [],
        },
      }),
      frame({ type: "live" }),
      frame({ type: "delta", kind: "text", step: 1, text: "world" }),
    ])
    expect(textOf(view, 1)).toBe("Hello world")
    expect(view.cursor).toBe("2")
    expect(segmentOf(view, "")?.replayed).toBe(true)
  })

  // Bug: a reload after the answer, while the resume waits in the queue,
  // showed "Running" while the run still waited. A live answer keeps its
  // "running", so the page changes once.
  describe("the last answer of a wait", () => {
    const asked: SessionAction[] = [
      event("1", runStart),
      event("2", {
        seq: 2,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "mcp__demo__save_note",
        toolUseId: "toolu_1",
      }),
      event("3", {
        seq: 3,
        type: "approval",
        id: "approval-1",
        step: 1,
        toolName: "demo.save_note",
        toolUseId: "toolu_1",
        input: { title: "trip" },
        reason: null,
        question: 'Save the note "trip"?',
        effect: "Writes a note.",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
      }),
    ]
    const answer = event("4", {
      seq: 4,
      type: "approval.update",
      id: "approval-1",
      state: "approved",
      note: null,
    })
    const stateOf = (view: SessionView) => segmentOf(view, "")?.view.state

    test("in the replay, the run waits until the resume starts", () => {
      const view = play([...asked, answer, frame({ type: "live" })])
      expect(stateOf(view)).toBe("waiting")
      const resumed = play(
        [event("5", { ...runStart, seq: 5, resumed: true })],
        view,
      )
      expect(stateOf(resumed)).toBe("running")
    })

    test("live, the run runs from the answer", () => {
      const view = play([...asked, frame({ type: "live" }), answer])
      expect(stateOf(view)).toBe("running")
    })

    test("a reconnect that replays the answer, the run waits", () => {
      const view = play([
        ...asked,
        frame({ type: "live" }),
        answer,
        frame({ type: "live" }),
      ])
      expect(stateOf(view)).toBe("waiting")
    })
  })

  // Bug: a Bash call showed an empty bar while the model wrote its command
  // (live run stability, rule 1). The call shows from its first characters.
  test("a Bash call shows nothing until its command streams in", () => {
    const sse = (at: number, text: string): SessionAction => {
      const data = { type: "command.delta", step: 1, toolUseId: "t1", at, text }
      const parsed = parseSseFrame(data.type, null, JSON.stringify(data))
      if (parsed === null) throw new Error("the frame did not parse")
      return frame(parsed)
    }
    const step = (view: SessionView) => segmentOf(view, "")?.view.steps[0]
    const start = play([
      event("1", runStart),
      event("2", {
        seq: 2,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "Bash",
        toolUseId: "t1",
      }),
    ])
    const open = step(start)
    expect(open !== undefined && writesUnseen(open)).toBe(true)
    // A client that connects after the start shows none of the command.
    const late = play([sse(4, "te")], start)
    expect(step(late)?.partialCommand).toBeNull()
    const streaming = play([sse(0, "bun "), sse(4, "te")], start)
    expect(step(streaming)?.partialCommand).toBe("bun te")
    const shown = step(streaming)
    expect(shown !== undefined && writesUnseen(shown)).toBe(false)
  })

  // Bug: a sent message shows two times, as sending and in the transcript.
  test("a message of the stream takes its sent draft away, by id or else by text", () => {
    const sent = play([
      { type: "sent", draft: { id: "d1", text: "same" } },
      { type: "sent", draft: { id: "d2", text: "same" } },
      { type: "sent", draft: { id: "d3", text: "other" } },
    ])
    const byId = play(
      [event("5", { type: "user.message", text: "same", draftId: "d2" })],
      sent,
    )
    expect(byId.sending.map((draft) => draft.id)).toEqual(["d1", "d3"])

    const byText = play(
      [
        frame({
          type: "session",
          ...idle,
          queued: [{ id: "q1", text: "other" }],
        }),
      ],
      sent,
    )
    expect(byText.sending.map((draft) => draft.id)).toEqual(["d1", "d2"])
  })

  // Bug: after a reset, a queued draft that already took its sent draft
  // takes a second sent draft of the same text, which then never shows as
  // sending.
  test("one queued draft across a reset takes only one sent draft", () => {
    const queued = frame({
      type: "session",
      ...idle,
      queued: [{ id: "q1", text: "hi" }],
    })
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      { type: "sent", draft: { id: "d2", text: "hi" } },
      queued,
      frame({ type: "reset" }),
      queued,
    ])
    expect(view.sending.map((draft) => draft.id)).toEqual(["d2"])
  })

  // Bug: a queued draft that leaves the queue with no message (the owner
  // removed it) keeps a later sent draft of the same text in "sending" for
  // ever.
  test("a queued draft that left the queue with no message does not hold a later draft of its text", () => {
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      frame({ type: "session", ...idle, queued: [{ id: "q1", text: "hi" }] }),
      frame({ type: "session", ...idle, queued: [] }),
      { type: "sent", draft: { id: "d2", text: "hi" } },
      event("5", { type: "user.message", text: "hi" }),
    ])
    expect(view.sending).toEqual([])
  })

  // Bug: a queued draft that comes back as a message after the queue
  // emptied takes a second sent draft of its text, which then never shows
  // as sending.
  test("a queued draft that comes back as a message after it left the queue takes no second draft", () => {
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      frame({ type: "session", ...idle, queued: [{ id: "q1", text: "hi" }] }),
      { type: "sent", draft: { id: "d2", text: "hi" } },
      frame({ type: "session", ...idle, state: "running", queued: [] }),
      event("5", { type: "user.message", text: "hi" }),
    ])
    expect(view.sending.map((draft) => draft.id)).toEqual(["d2"])
  })

  // Bug: a draft removed from the queue while no turn runs stays as sending
  // for good when no frame or message follows.
  test("a draft that leaves the queue while no turn runs does not stay as sending", () => {
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      frame({ type: "session", ...idle, queued: [{ id: "q1", text: "hi" }] }),
      frame({ type: "session", ...idle, queued: [] }),
    ])
    expect(view.sending).toEqual([])
  })

  // Bug: a queued message that a turn took shows nowhere, neither in the
  // queue nor in the transcript, until the host writes it. A host can write
  // two queued messages as one.
  test("a draft that left the queue for a turn shows as sending until its message comes", () => {
    const queued = play([
      { type: "sent", draft: { id: "d1", text: "one" } },
      { type: "sent", draft: { id: "d2", text: "two" } },
      frame({
        type: "session",
        ...idle,
        state: "running",
        queued: [
          { id: "q1", text: "one" },
          { id: "q2", text: "two" },
        ],
      }),
    ])
    expect(queued.sending).toEqual([])
    const drained = play(
      [frame({ type: "session", ...idle, state: "running", queued: [] })],
      queued,
    )
    expect(drained.sending.map((draft) => draft.text)).toEqual(["one", "two"])
    const written = play(
      [event("5", { type: "user.message", text: "one\n\ntwo" })],
      drained,
    )
    expect(written.sending).toEqual([])
  })

  // Bug: a queued draft that was removed on another device shows as sending
  // for ever, because the page takes a later message for its message.
  test("a drained draft waits only for the message that names it", () => {
    const running: SessionInfo = { ...idle, state: "running" }
    const drained: SessionAction[] = [
      { type: "sent", draft: { id: "d1", text: "hi" } },
      frame({
        type: "session",
        ...running,
        queued: [{ id: "q1", text: "hi" }],
      }),
      frame({ type: "session", ...running, queued: [] }),
    ]
    const noId = play([
      ...drained,
      { type: "sent", draft: { id: "d2", text: "yo" } },
      event("5", { type: "user.message", text: "yo" }),
    ])
    expect(noId.sending).toEqual([])

    const other = play([
      ...drained,
      frame({ type: "session", ...running, queued: [] }),
      event("5", { type: "user.message", text: "other", queuedId: "q9" }),
    ])
    expect(other.sending.map((draft) => draft.id)).toEqual(["d1"])
    const own = play(
      [event("6", { type: "user.message", text: "hi", queuedId: "q1" })],
      other,
    )
    expect(own.sending).toEqual([])
  })

  // Bug: a host that sends the queue off and on around the end of a run
  // shows a queued message two times, in the queue and as sending.
  test("a drained draft that comes back to the queue shows only in the queue", () => {
    const queued = frame({
      type: "session",
      ...idle,
      queued: [{ id: "q1", text: "hi" }],
    })
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      queued,
      frame({ type: "session", ...idle, queued: [] }),
      queued,
    ])
    expect(view.sending).toEqual([])
    expect(view.session?.queued.map((draft) => draft.id)).toEqual(["q1"])
  })

  // Bug: after the host rewrites the history, the page shows the old steps
  // under the new ones.
  test("a reset clears the history and keeps the drafts that wait", () => {
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      event("1", runStart),
      event("2", textStart),
      frame({ type: "reset" }),
    ])
    expect(view.segments).toEqual([])
    expect(view.cursor).toBeNull()
    expect(view.sending.map((draft) => draft.id)).toEqual(["d1"])
  })
})

describe("follow", () => {
  // Bug: after a dropped connection, the page gets events two times or
  // misses some, because a delta moved its place.
  test("subscribes again from the cursor of the last event, not of a delta", async () => {
    const calls: (Cursor | null)[] = []
    const controller = new AbortController()
    const source: SessionSource = {
      async *subscribe(from) {
        calls.push(from)
        if (calls.length === 1) {
          yield { type: "event", cursor: "1", event: runStart }
          yield { type: "delta", kind: "text", step: 1, text: "Hi" }
          return
        }
        throw new SessionGoneError()
      },
    }
    const frames: SessionFrame[] = []
    const connections: string[] = []
    await follow(source, controller.signal, {
      frame: (item) => frames.push(item),
      connection: (state) => connections.push(state),
    })
    expect(calls).toEqual([null, "1"])
    expect(frames).toHaveLength(2)
    expect(connections.at(-1)).toBe("not_found")
  })

  // Bug: after the host rewrites the history of a chat that ended, the page
  // keeps the old history and never shows the new one.
  test("a reset after the state ended subscribes again and shows the new history", async () => {
    const calls: (Cursor | null)[] = []
    const ended: SessionInfo = { ...idle, state: "ended" }
    const source: SessionSource = {
      async *subscribe(from) {
        calls.push(from)
        if (calls.length === 1) {
          yield { type: "session", ...ended }
          yield { type: "event", cursor: "1", event: runStart }
          yield { type: "live" }
          yield { type: "reset" }
          return
        }
        yield { type: "session", ...ended }
        yield {
          type: "event",
          cursor: "1",
          event: { ...runStart, model: "claude-opus-5-5" },
        }
        yield { type: "live" }
        yield { type: "end", state: "succeeded" }
      },
    }
    let view = initialSessionView()
    const connections: string[] = []
    await follow(source, new AbortController().signal, {
      frame: (item) => {
        view = reduceSessionView(view, { type: "frame", frame: item })
      },
      connection: (state) => connections.push(state),
    })
    expect(calls).toEqual([null, null])
    expect(segmentOf(view, "")?.view.model).toBe("claude-opus-5-5")
    expect(connections.at(-1)).toBe("closed")
  })

  // Bug: a connection that drops during the replay of a chat that ended
  // leaves the history half shown for good.
  test("a close in the middle of the replay of an ended session subscribes again", async () => {
    const calls: (Cursor | null)[] = []
    const ended: SessionInfo = { ...idle, state: "ended" }
    const source: SessionSource = {
      async *subscribe(from) {
        calls.push(from)
        yield { type: "session", ...ended }
        if (calls.length === 1) {
          yield { type: "event", cursor: "1", event: runStart }
          return
        }
        yield { type: "event", cursor: "2", event: textStart }
        yield { type: "live" }
      },
    }
    const connections: string[] = []
    await follow(source, new AbortController().signal, {
      frame: () => undefined,
      connection: (state) => connections.push(state),
    })
    expect(calls).toEqual([null, "1"])
    expect(connections.at(-1)).toBe("closed")
  })

  // Bug: the thread view shows "Reconnecting" each 10 to 12 minutes, when
  // the source ends a quiet stream at its age.
  test("a stream that ends after live subscribes again with no reconnect notice", async () => {
    const clock = testClock()
    const calls: (Cursor | null)[] = []
    const source: SessionSource = {
      async *subscribe(from) {
        calls.push(from)
        if (calls.length === 1) {
          yield { type: "event", cursor: "1", event: runStart }
          yield { type: "live" }
          clock.at += 15_000
          return
        }
        throw new SessionGoneError()
      },
    }
    const connections: string[] = []
    await follow(
      source,
      new AbortController().signal,
      {
        frame: () => undefined,
        connection: (state) => connections.push(state),
      },
      clock,
    )
    expect(calls).toEqual([null, "1"])
    expect(connections).toEqual(["open", "not_found"])
  })

  // Bug: a source that closes each stream at once after live gets one request a
  // second for good, and the page shows nothing. A stream that lasts a
  // keepalive gap then starts the wait again from 1s.
  test("a stream that ends at once after live shows the reconnect notice and backs off", async () => {
    const clock = testClock()
    let calls = 0
    const source: SessionSource = {
      async *subscribe() {
        calls += 1
        if (calls > 3) throw new SessionGoneError()
        yield { type: "live" }
        if (calls === 3) clock.at += 15_000
      },
    }
    const connections: string[] = []
    await follow(
      source,
      new AbortController().signal,
      {
        frame: () => undefined,
        connection: (state) => connections.push(state),
      },
      clock,
    )
    expect(connections).toEqual([
      "open",
      "connecting",
      "open",
      "connecting",
      "open",
      "not_found",
    ])
    expect(clock.sleeps).toEqual([1_000, 2_000, 1_000])
  })

  // Bug: a host that sends a reset at the start of each stream gets
  // requests from the page at network speed for good.
  test("a host that resets each stream gets a wait before every second try", async () => {
    const clock = testClock()
    let calls = 0
    const source: SessionSource = {
      async *subscribe() {
        calls += 1
        if (calls > 5) throw new SessionGoneError()
        yield { type: "reset" }
        yield { type: "event", cursor: "1", event: runStart }
        yield { type: "end", state: "succeeded" }
      },
    }
    await follow(
      source,
      new AbortController().signal,
      { frame: () => undefined, connection: () => undefined },
      clock,
    )
    // The first try is from the start, so it waits. Then a try from the
    // cursor skips the wait one time, and the next one waits again. Each
    // event sets the wait back to the first delay.
    expect(calls).toBe(6)
    expect(clock.sleeps).toEqual([1_000, 1_000, 1_000])
  })
})

/** A clock that moves only when the test moves it, and never waits. */
function testClock(): FollowClock & { at: number; sleeps: number[] } {
  const clock = {
    at: 0,
    sleeps: [] as number[],
    now: () => clock.at,
    sleep: async (ms: number) => {
      clock.sleeps.push(ms)
    },
  }
  return clock
}
