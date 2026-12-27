// No agent credit in the commits and pull requests of a sandbox run. A
// builder run opened a pull request whose body ended with the default
// attribution line of `claude` ("Generated with Claude Code"). The owner
// wants no agent credit anywhere.
//
// `claude` puts that line, and a Co-Authored-By trailer, in its commit and
// pull request instructions to the model. The sandbox options set
// `attribution: false`, so the instructions hold neither. This check reads
// what the real `claude` in the Podman sandbox sends to the model, through
// the real model proxy, with the upstream on a fake Messages API
// (fake-model-api.ts). It costs nothing and needs no token. It needs Podman
// and the image tiller-sandbox:2.
//
// Run: bun run test:live attribution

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
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun } from "@/platform/db/runs"
import { defineAgent, manual } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { testInstance } from "@/tests/support/sandbox"
import { until } from "@/tests/support/service-process"

const agent = defineAgent({
  id: "live-attribution",
  description: "Answers once, so the check can read its instructions.",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  workspace: { repository: REPOSITORY },
  title: () => "Attribution",
  limits: { maxTurns: 2, maxMinutes: 5, maxUsd: 0.5 },
  prompt: () => "Say hello.",
})

let api: FakeModelApi
let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness

beforeAll(async () => {
  api = startFakeModelApi()
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-attribution-")))
  const bare = makeBareRepository(dataDir, { "README.md": "# Live\n" })
  harness = startHarness({
    db,
    agents: [agent],
    dataDir,
    bare,
    instance: testInstance(),
    modelUpstream: api.url,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await harness?.executor.close()
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    await harness.sandbox.remove(entry.runId)
  }
  await harness?.github.stop()
  await api?.stop()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

test("the commit and pull request instructions hold no agent credit", async () => {
  const { id } = await harness.executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
  })
  const run = await until(
    `the run ${id} ends`,
    async () => {
      const found = await getRun(db, id)
      return found !== null &&
        ["succeeded", "failed", "cancelled"].includes(found.state)
        ? found
        : null
    },
    180_000,
  )
  expect(run.state).toBe("succeeded")
  const sent = JSON.stringify(api.messages().map((request) => request.body))
  expect(sent).not.toContain("Generated with")
  expect(sent).not.toContain("Co-Authored-By")
}, 300_000)
