// Each test name is the bug that it guards, as docs/testing.md asks.
import { expect, test } from "bun:test"

import { createThreadItemsCache, itemIds, threadItems } from "./child-chats"
import { initialThreadLog, reduceThreadLog } from "./thread-log"
import { threadTurns, type ThreadTurn } from "./thread-turns"

const CHILD = "3b8e2c61-4f07-4d9a-a5e1-9d2c7b4f0a56"
const OTHER = "7d1f5a92-8c3e-4b60-9f27-1a6e4d8b3c05"

type Body = { type: string } & Record<string, unknown>

const end = (text: string, thread = CHILD): Body => ({
  type: "user.message",
  text: `Child thread "Fix it" finished: ${text}`,
  from: { kind: "thread", thread, toolUseId: "" },
})

const owner = (text: string): Body => ({ type: "user.message", text })

function call(toolName: string, input: object, isError = false): Body[] {
  const own = { step: 1, toolUseId: "toolu_1" }
  return [
    { type: "step.start", kind: "tool", toolName, ...own },
    { type: "tool.input", toolName, input, ...own },
    { type: "tool.result", isError, output: "{}", ...own },
    { type: "step.end", kind: "tool", status: "done", durationMs: 1, ...own },
  ]
}

const send = (text: string, isError = false) =>
  call("mcp__thread__send", { thread: CHILD, text }, isError)

/** The turns of a log where each turn is the given entries, then its end. */
function turnsOf(log: Record<string, Body[]>): ThreadTurn[] {
  const entries = Object.entries(log).flatMap(([turn, bodies]) =>
    [
      ...bodies,
      {
        type: "result",
        status: "success",
        subtype: "success",
        stopReason: null,
        terminalReason: null,
        totalCostUsd: null,
        costIsEstimate: true,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          thinkingTokens: 0,
        },
        text: null,
        structuredOutput: null,
        errors: [],
      },
    ].map((body: Body) => ({ turn, body })),
  )
  const state = entries.reduce((all, { turn, body }, index) => {
    const event: Body = {
      ...body,
      seq: index + 1,
      loggedAt: index,
      turnId: turn,
    }
    const cursor = `log:${index + 1}`
    const frame = { type: "event", cursor, event } as const
    return reduceThreadLog(all, { type: "frame", frame })
  }, initialThreadLog())
  return threadTurns({ log: state, now: 1000 })
}

/** The turn ids of each item. */
const shape = (turns: ThreadTurn[], children: string[] = []) =>
  threadItems(turns, new Set(children)).map((item) =>
    [...(item.child?.earlier ?? []), item.turn].map((turn) => turn.id),
  )

test("the chat leaves out what the parent sent, or shows a send that failed", () => {
  const [item] = threadItems(
    turnsOf({
      a: [end("It hangs."), ...send("Run it on main.")],
      b: [end("Main hangs too."), ...send("Skip it.", true)],
    }),
    new Set(),
  )
  expect(
    item?.child?.chats[0]?.messages.map(({ by, text }) => [by, text]),
  ).toEqual([
    ["child", "It hangs."],
    ["parent", "Run it on main."],
    ["child", "Main hangs too."],
  ])
})

test("an update after work or an owner message shows above it, out of time order", () => {
  expect(
    shape(
      turnsOf({
        a: [end("One.")],
        b: [end("Two."), ...call("Bash", { command: "ls" })],
        c: [end("Three.")],
        d: [owner("Stop here.")],
        e: [end("Four.", OTHER)],
        f: [end("Five.")],
      }),
    ),
  ).toEqual([["a", "b"], ["c"], ["d"], ["e", "f"]])
})

test("a message of a thread that is not a child reads as a child update", () => {
  const from = { kind: "thread", thread: OTHER, toolUseId: "toolu_9" }
  const turns = turnsOf({
    a: [{ type: "user.message", text: "Rebase first.", from }],
  })
  expect(threadItems(turns, new Set())[0]?.child).toBeNull()
  expect(threadItems(turns, new Set([OTHER]))[0]?.child).not.toBeNull()
})

test("an open chat closes when a turn joins it or an earlier page lands", () => {
  const turns = turnsOf({
    a: [end("One.")],
    b: [end("Two.")],
    c: [end("Three.")],
  })
  const cache = createThreadItemsCache()
  const ids = (list: ThreadTurn[]) =>
    threadItems(list, new Set(), cache).map((item) => item.id)
  expect(ids(turns.slice(1, 2))).toEqual(["b"])
  expect(ids(turns.slice(1))).toEqual(["b"])
  expect(ids(turns)).toEqual(["b"])
  // A jump to any turn of the chat finds the item.
  expect(itemIds(threadItems(turns, new Set(), cache)).get("a")).toBe("b")
})
