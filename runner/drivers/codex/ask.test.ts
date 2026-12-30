import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NoReader } from "../ask"
import { makeCodexAsk } from "./ask"
import {
  makeFakeCodex,
  receivedBy,
  type FakeCodexStep,
} from "./fake-app-server"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

const start = (isolated: boolean): FakeCodexStep[] => [
  { method: "initialize", result: { userAgent: "codex/0.180.0" } },
  { method: "initialized" },
  {
    method: "account/read",
    result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true },
  },
  {
    method: "thread/start",
    result: {
      thread: { id: "t" },
      ...(isolated ? { isolatedDynamicTools: true } : {}),
    },
  },
]
const turn = { id: "u", status: "inProgress" }

function ask(steps: FakeCodexStep[], signal: AbortSignal) {
  const folder = mkdtempSync(join(tmpdir(), "codex-ask-"))
  folders.push(folder)
  const path = makeFakeCodex(folder, steps)
  const answer = makeCodexAsk({ path: () => path, log: () => {} })({
    prompt: "Read this",
    schema: { type: "object" },
    signal,
  })
  return { folder, answer }
}

test("the answer of the turn comes back as JSON", async () => {
  const item = { type: "agentMessage", id: "i", text: '{"kind":"run"}' }
  const { answer } = ask(
    [
      ...start(true),
      {
        method: "turn/start",
        result: { turn },
        after: [
          {
            method: "item/completed",
            params: { threadId: "t", turnId: "u", item },
          },
          {
            method: "turn/completed",
            params: { threadId: "t", turn: { id: "u", status: "completed" } },
          },
        ],
      },
    ],
    AbortSignal.timeout(10_000),
  )
  expect(await answer).toEqual({ kind: "run" })
})

// The bug: a Codex that is too old drops the field of the isolated thread in
// silence. The text of the owner then goes to a model that can run commands.
test("a Codex whose thread keeps its tools gets no text", async () => {
  const { folder, answer } = ask(start(false), AbortSignal.timeout(10_000))
  await expect(answer).rejects.toBeInstanceOf(NoReader)
  expect(receivedBy(folder).map(({ method }) => method)).not.toContain(
    "turn/start",
  )
})

// The bug: the limit ends only the wait, and Codex works on with the plan of
// the owner.
test("a stop ends the Codex process", async () => {
  const stop = new AbortController()
  // The turn starts, and never completes.
  const { folder, answer } = ask(
    [...start(true), { method: "turn/start", result: { turn } }],
    stop.signal,
  )
  const settled = answer.then(
    () => "answered",
    () => "stopped",
  )
  while (!receivedBy(folder).some(({ method }) => method === "turn/start")) {
    await Bun.sleep(10)
  }
  const running = () =>
    Bun.spawnSync(["pgrep", "-f", join(folder, "script.jsonl")]).exitCode === 0
  expect(running()).toBe(true)
  stop.abort()
  // The call ends only after the process closed.
  expect(await settled).toBe("stopped")
  expect(running()).toBe(false)
})
