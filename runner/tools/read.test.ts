import { expect, test } from "bun:test"

import { threadRead } from "./read"

import type { Entry } from "@jrnxf/tiller/chat/protocol"

import type { ToolRunner } from "./tool"

test("a waiting turn with escaped text exceeds the serialized read limit and looks cut", async () => {
  const signal = new AbortController().signal
  const entries: Entry[] = [
    {
      seq: 1,
      at: 1,
      turn: "old",
      event: { type: "user.message", text: "Earlier" },
    },
    {
      seq: 2,
      at: 2,
      turn: "latest",
      event: { type: "user.message", text: '"'.repeat(4000) },
    },
    {
      seq: 3,
      at: 3,
      turn: "latest",
      event: { type: "step.end", kind: "text", text: "\\".repeat(12000) },
    },
  ]
  const result = await threadRead.handler(
    { thread: "thread", turns: 2, steps: false },
    {
      signal,
      caller: {
        thread: "caller",
        turn: "turn",
        mode: "",
        modes: null,
        signal,
        parent: null,
        asked: null,
        automation: null,
      },
      toolUseId: null,
      // The read uses only these three.
      runner: {
        threads: () => [],
        log: () => entries,
        state: () => ({
          state: "waiting",
          can: {
            send: false,
            cancel: true,
            approvals: true,
            attachments: false,
          },
          options: [],
          queued: [],
        }),
      } satisfies Pick<
        ToolRunner,
        "threads" | "log" | "state"
      > as unknown as ToolRunner,
    },
  )
  if (!result.ok) throw new Error(result.message)
  expect(JSON.stringify(result.value).length).toBeLessThanOrEqual(30000)
  expect(result.value).toMatchObject({
    before: "latest",
    turns: [{ turn: "latest", status: "running" }],
  })
})
