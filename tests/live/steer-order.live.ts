// The order of a `/` steer and a plain steer on the real `claude`
// (interactive session spec 5.3). A sandbox run of the real executor, Podman
// and model proxy, with the proxy upstream on a fake Messages API
// (fake-model-api.ts), so the check costs nothing and needs no token. It
// needs Podman and the image tiller-sandbox:2.
//
// What `claude` 2.1.332 does (2026-12-05): it takes a plain message into the
// next model call of the turn in flight, but it starts a message whose text
// starts with `/`, after white space, only after the result of that turn.
// That result counts no queued turn. So with no hold in the runner, a plain
// steer after a `/skill` steer reaches the model first. An escaped `/clear`
// (one space before it) is deferred the same way.
//
// The run calls Bash for 15 s. During the call the owner sends a `/skill`
// steer, then a plain steer. The check shows that the model reads the skill
// before the plain steer, and reads both.
//
// Run: bun run test:live steer-order

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startFakeModelApi, type FakeModelApi } from "./fake-model-api"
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

const skill = "live-marker"
const marker = "SKILLBODY-7781"

const agent = defineAgent({
  id: "live-steer-order",
  description: "Calls a slow Bash command, so the owner can steer.",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  workspace: { repository: REPOSITORY },
  title: () => "Steer order",
  limits: { maxTurns: 8, maxMinutes: 5, maxUsd: 0.5 },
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
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-steer-order-")))
  const bare = makeBareRepository(dataDir, {
    "README.md": "# Live\n",
    [`.claude/skills/${skill}/SKILL.md`]: [
      "---",
      `name: ${skill}`,
      "description: Says the marker word.",
      "---",
      "",
      `Answer with the word ${marker} and nothing else.`,
      "",
    ].join("\n"),
  })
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

test("a plain steer after a /skill steer reaches the model after the skill", async () => {
  const submitted = await harness.executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
  })
  const runId = submitted.id
  await until(
    "the Bash call starts",
    async () =>
      (await readEventsAfter(db, runId, 0)).some(
        (event) => event.type === "tool.input" && event.toolName === "Bash",
      ) || null,
    120_000,
  )
  const slash = await steerer.steer(runId, `/${skill} STEER-A`)
  const plain = await steerer.steer(runId, "STEER-B: say two.")
  expect([slash.kind, plain.kind]).toEqual(["steer", "steer"])

  const run = await settled(runId)
  expect(run.state).toBe("succeeded")
  const read = (await readEventsAfter(db, runId, 0)).flatMap((event) =>
    event.type === "steer.read" ? [event.id] : [],
  )
  expect(read).toEqual([slash.id, plain.id])
  // The skill text sits before the plain steer in the history of the model.
  const text = JSON.stringify(api.messages().at(-1)?.body.messages)
  expect(text).toContain(marker)
  expect(text.indexOf(marker)).toBeLessThan(text.indexOf("STEER-B"))
}, 300_000)
