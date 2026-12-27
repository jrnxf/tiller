import { expect, test } from "bun:test"

import { threadList, threadRead } from "./read"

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

// The bug: a run that removes merged worktrees cannot see that one of them has
// a thread. It removes the folder, and the thread refuses the next message.
test("a run cannot see which folder belongs to a thread", async () => {
  const signal = new AbortController().signal
  const threads = [
    {
      id: "t1",
      title: "Fix the login",
      state: "idle",
      archived: false,
      lastAt: 1,
      place: { folder: "/home/user/worktrees/shop/login" },
    },
    { id: "t2", state: "idle", archived: true, lastAt: 1, place: {} },
  ]
  const context = {
    signal,
    caller: { thread: "caller" },
    toolUseId: null,
    runner: { threads: () => threads },
  } as unknown as Parameters<typeof threadList.handler>[1]
  // A run that left the scope out took the empty list for "no threads".
  expect(
    await threadList.handler({ scope: "children" }, context),
  ).toMatchObject({
    value: { threads: [], note: expect.stringContaining("scope all") },
  })
  const result = await threadList.handler({ scope: "all" }, context)
  expect(result).toMatchObject({
    ok: true,
    value: {
      threads: [
        { id: "t1", folder: "/home/user/worktrees/shop/login" },
        { id: "t2", folder: null },
      ],
    },
  })
})
