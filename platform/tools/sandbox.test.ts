import { describe, expect, test } from "bun:test"

import { toolSandbox } from "../../tests/support/sandbox"
import { createFakeSandbox } from "../sandbox/fake"
import { follow } from "./sandbox"

const runId = "run-1"
const callId = "call-1"

// The sandbox of a run in which each command stays running.
async function running() {
  const fake = createFakeSandbox({ script: () => ({ state: "running" }) })
  await fake.create(runId, {
    image: "tiller-sandbox:1",
    limits: { memoryMb: 2048, cpus: 2, pids: 512, diskMb: 4096 },
  })
  return toolSandbox(fake, runId, 600)
}

// The clone and the bundle of pr.open wait for their command with follow.
describe("follow", () => {
  // Bug: a wrapper that does not kill at the limit holds the run forever.
  test("fails when the command still runs well past its time limit", async () => {
    const sandbox = await running()
    await sandbox.exec(callId, "sleep 999", { timeoutSeconds: 5 })
    let clock = 0
    const ended = follow(sandbox, callId, 5, { now: () => clock })
    clock = 5_000 + 30_000 + 1
    await expect(ended).rejects.toThrow("still runs")
  })

  // Bug: a command whose record is gone counts as one that still runs.
  test("fails at once for a command with no record", async () => {
    const sandbox = await running()
    await expect(follow(sandbox, callId, 5)).rejects.toThrow("no record")
  })
})
