// Send now on the real `claude` (interactive session spec 5.3). A sandbox
// run of the real executor, Podman and model proxy, with the proxy upstream
// on a fake Messages API (fake-model-api.ts), so the check costs nothing
// and needs no token. It needs Podman and the image tiller-sandbox:2.
//
// The run calls Bash for 15 s. During the call the owner queues two steers
// and sends the first now. The check shows that:
// - the turn ends at once, and the steers run next, in the same session
// - the aborted result of the cut turn is not the outcome of the run
// - the event log names the cut: a tool call, and no steer to push again
//
// Run: bun run test:live send-now

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  startFakeModelApi,
  type FakeModelApi,
  type FakeRequest,
} from "./fake-model-api"
import {
  makeBareRepository,
  MODEL,
  REPOSITORY,
  startHarness,
  type Harness,
} from "./sandbox-harness"
import { createSteerer, type Steerer } from "@/platform/controls/steer"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter, type RunRecord } from "@/platform/db/runs"
import { defineAgent, manual } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { testInstance } from "@/tests/support/sandbox"
import { until } from "@/tests/support/service-process"

import type { StoredEvent } from "@jrnxf/tiller/chat/protocol"

const agent = defineAgent({
  id: "live-send-now",
  description: "Calls a slow Bash command, so the owner can cut the turn.",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  workspace: { repository: REPOSITORY },
  title: () => "Send now",
  limits: { maxTurns: 6, maxMinutes: 5, maxUsd: 0.5 },
  prompt: () => "TOOLSLOW: run the slow command.",
})

let api: FakeModelApi
let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness
let steerer: Steerer

beforeAll(async () => {
  api = startFakeModelApi()
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-send-now-")))
  const bare = makeBareRepository(dataDir, { "README.md": "# Live\n" })
  harness = startHarness({
    db,
    agents: [agent],
    dataDir,
    bare,
    instance: testInstance(),
    modelUpstream: api.url,
  })
  steerer = createSteerer({ db, executor: harness.executor })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await harness?.executor.close()
  // The sandboxes of this instance only: no real run is in it.
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    await harness.sandbox.remove(entry.runId)
  }
  await harness?.github.stop()
  await api?.stop()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

const events = (runId: string): Promise<StoredEvent[]> =>
  readEventsAfter(db, runId, 0)

const settled = (runId: string): Promise<RunRecord> =>
  until(
    `the run ${runId} ends`,
    async () => {
      const run = await getRun(db, runId)
      return run !== null &&
        ["succeeded", "failed", "cancelled"].includes(run.state)
        ? run
        : null
    },
    180_000,
  )

/** The whole request body as text, to find a word in any block. */
const bodyText = (request: FakeRequest): string => JSON.stringify(request.body)

/** The tool_result blocks of the user messages of a request. */
function toolResults(request: FakeRequest): Record<string, unknown>[] {
  const messages = request.body.messages as { content: unknown }[]
  return messages.flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content as Record<string, unknown>[]).filter(
          (block) => block.type === "tool_result",
        )
      : [],
  )
}

test("Send now during a tool call ends the turn, and the queued steers run next", async () => {
  const submitted = await harness.executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
  })
  const runId = submitted.id

  await until(
    "the Bash call starts",
    async () =>
      (await events(runId)).some(
        (event) => event.type === "tool.input" && event.toolName === "Bash",
      ) || null,
    120_000,
  )
  const one = await steerer.steer(runId, "STEER-ONE: say one.")
  const two = await steerer.steer(runId, "STEER-TWO: say two.")
  expect([one.kind, two.kind]).toEqual(["steer", "steer"])
  const sentAt = Date.now()
  await steerer.sendNow(runId, one.id)

  const run = await settled(runId)
  const log = await events(runId)
  const types = log.map((event) => event.type)
  console.log("events", JSON.stringify(types))
  const calls = api.messages()
  console.log(
    "requests",
    JSON.stringify(
      calls.map((call) => ({
        n: call.n,
        afterSendNow: call.at - sentAt,
        steers: ["STEER-ONE", "STEER-TWO"].filter((word) =>
          bodyText(call).includes(word),
        ),
      })),
    ),
  )

  expect(run.state).toBe("succeeded")
  // The cut ended the turn long before the 15 s sleep of the tool.
  const next = calls.find((call) => bodyText(call).includes("STEER-ONE"))
  if (next === undefined) throw new Error("No call holds the first steer.")
  expect(next.at - sentAt).toBeLessThan(10_000)
  // The steers run in the session of the cut turn, in order, and the tool
  // never gave its output.
  const last = calls.at(-1)
  if (last === undefined) throw new Error("The model got no call.")
  const text = bodyText(last)
  expect(text).toContain("TOOLSLOW")
  expect(text.indexOf("STEER-ONE")).toBeLessThan(text.indexOf("STEER-TWO"))
  expect(toolResults(last)).toEqual([
    expect.objectContaining({ is_error: true }),
  ])
  expect(JSON.stringify(toolResults(last))).not.toContain("slept")

  const now = log.find((event) => event.type === "steer.now")
  expect(now).toMatchObject({
    type: "steer.now",
    id: one.id,
    cut: "tool",
    resent: [],
    held: [],
  })
  const read = log.flatMap((event) =>
    event.type === "steer.read" ? [event.id] : [],
  )
  expect(read).toEqual([one.id, two.id])
  expect(types.filter((type) => type === "run.start")).toHaveLength(1)
  // The outcome is the answer to the steers, not the aborted result.
  const result = log.findLast((event) => event.type === "result")
  expect(result?.type === "result" && result.text).toContain("ECHO")
}, 300_000)
