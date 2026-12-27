import { describe, expect, test } from "bun:test"

import { toolSandbox } from "../../tests/support/sandbox"
import { createFakeSandbox } from "../sandbox/fake"
import { runCheck } from "./check"
import { memoryStore } from "./kv"

import type { ToolContext } from "../define"

const runId = "run-1"

describe("the check gate", () => {
  // Bug: a run that is cancelled during a check step leaves the command of the
  // step running in the sandbox, because only the follow stops.
  test("a check step whose follow fails leaves its command running", async () => {
    const fake = createFakeSandbox({ script: () => ({ state: "running" }) })
    await fake.create(runId, {
      image: "tiller-sandbox:1",
      limits: { memoryMb: 2048, cpus: 2, pids: 512, diskMb: 4096 },
    })
    const sandbox = toolSandbox(fake, runId, 600)
    const commandIds: string[] = []
    const abort = new AbortController()
    const context = {
      run: { id: runId },
      agent: { id: "coder" },
      toolCall: { id: "call" },
      store: memoryStore(),
      signal: abort.signal,
      sandbox: {
        ...sandbox,
        exec: async (...call: Parameters<typeof sandbox.exec>) => {
          commandIds.push(call[0])
          await sandbox.exec(...call)
        },
      },
    } as unknown as ToolContext
    const check = {
      steps: [{ name: "test", run: ["bun", "test"] }],
      files: [],
      memory: async () => null,
      record: async () => {},
      refusals: async () => 0,
    }
    abort.abort(new Error("the run was cancelled"))

    await expect(runCheck(check, context, "check.run")).rejects.toThrow(
      "the run was cancelled",
    )

    expect(commandIds).toHaveLength(1)
    expect((await fake.status(runId, commandIds[0] ?? "")).state).toBe("ended")
  })
})
