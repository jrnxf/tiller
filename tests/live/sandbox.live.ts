// The live checks of design B (M4 3.1, 6.5, 6.9 to 6.11, risk S27): real
// `claude-sonnet-5-5` calls through the real model proxy, from `claude` in
// a real Podman sandbox of the image tiller-sandbox:2, with the limits of the
// spec (2 GiB, 2 processors, 512 processes). A local bare repository stands
// in for GitHub (sandbox-harness.ts).
//
// The checks need a plan token and skip without one. Put the path of a file
// that holds it in TILLER_LIVE_PLAN_TOKEN_FILE, so the token is not on the
// command line, or the token itself in CLAUDE_CODE_OAUTH_TOKEN. Only the
// model proxy reads it, on the host. Each run has a low spend cap. The
// memory check also needs the volume of the babel bench
// (tiller-run-bench-golden-babel), and skips without it.
//
// Run: TILLER_LIVE_PLAN_TOKEN_FILE=<path> bun run test:live sandbox

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  babelAgent,
  backgroundEndAgent,
  backgroundKillAgent,
  capAgent,
  coderAgent,
  markerAgent,
  sleeperAgent,
} from "./sandbox-agents"
import {
  makeBareRepository,
  mirrorTree,
  planToken,
  probePodman,
  processesOf,
  samplePeaks,
  startHarness,
  type Harness,
  type Peaks,
  type SandboxStep,
} from "./sandbox-harness"
import { createApprovals } from "@/platform/controls/approvals"
import { createCanceller } from "@/platform/controls/cancel"
import { listApprovals } from "@/platform/db/approvals"
import { migrate } from "@/platform/db/migrate"
import { readModelSpend } from "@/platform/db/model-requests"
import { createDb, type Db } from "@/platform/db/pool"
import {
  createRun,
  getRun,
  readEventsAfter,
  type RunRecord,
} from "@/platform/db/runs"
import { getWorkspace } from "@/platform/db/workspaces"
import { defaultLimits } from "@/platform/profile/limits"
import { CLAUDE_CONFIG_DIR, CLAUDE_HOME } from "@/platform/runtime/sandboxed"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { testInstance } from "@/tests/support/sandbox"
import { spawnService, until } from "@/tests/support/service-process"

import type { StoredEvent } from "@jrnxf/tiller/chat/protocol"
import type { Subprocess } from "bun"

const token = planToken()
const live = token === undefined ? describe.skip : describe

const files: Record<string, string> = {
  "CLAUDE.md":
    "# Rules\n\nThe project marker word is AMBERLARK. Give it when someone asks for the project marker.\n",
  ".claude/agents/marker-agent.md": `---
name: marker-agent
description: Knows the subagent marker word. Use it when someone asks for the subagent marker.
model: inherit
tools: []
---

Reply with the subagent marker word, CINDERFOX, and nothing else.
`,
  ".claude/skills/marker-skill/SKILL.md": `---
name: marker-skill
description: Gives the skill marker word.
---

The skill marker word is MOSSHARBOR.
`,
  "package.json": '{ "name": "live", "private": true }\n',
  "src/sum.ts":
    "export function sum(a: number, b: number): number {\n  return a - b\n}\n",
  "src/sum.test.ts":
    'import { expect, test } from "bun:test"\n\nimport { sum } from "./sum"\n\ntest("adds", () => {\n  expect(sum(2, 3)).toBe(5)\n})\n',
}

const agents = [
  markerAgent,
  coderAgent,
  capAgent,
  backgroundEndAgent,
  backgroundKillAgent,
  sleeperAgent,
  babelAgent,
]

let postgres: TestPostgres
let db: Db
let databaseUrl: string
let dataDir: string
let bare: string
let harness: Harness
const instance = testInstance()
/** The command lines in a container at each step of the sandbox. */
const seen: { step: SandboxStep; runId: string; lines: string[] }[] = []
const runIds: string[] = []

beforeAll(async () => {
  if (token === undefined) return
  postgres = await startPostgres()
  databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  db = createDb(databaseUrl)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-sandbox-")))
  bare = makeBareRepository(dataDir, files)
  harness = startHarness({
    db,
    agents,
    dataDir,
    bare,
    instance,
    before: async (step, runId) => {
      seen.push({ step, runId, lines: processesOf(runId) })
    },
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  if (token === undefined) return
  await harness?.executor.close()
  // The sandboxes of this instance only: no real run is in it.
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    await harness.sandbox.remove(entry.runId)
  }
  await harness?.github.stop()
  const spent = await totalSpend()
  console.log(`total spend of the checks: ${spent.toFixed(4)} USD`)
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

async function totalSpend(): Promise<number> {
  const rows = await db.query<{ usd: string | null }>(
    "SELECT sum(cost_usd) AS usd FROM model_requests",
  )
  return Number(rows[0]?.usd ?? 0)
}

async function settled(
  runId: string,
  states: string[],
  ms = 300_000,
): Promise<RunRecord> {
  return until(
    `the run ${runId} in ${states.join(" or ")}`,
    async () => {
      const run = await getRun(db, runId)
      return run !== null && states.includes(run.state) ? run : null
    },
    ms,
  )
}

async function submit(agentId: string): Promise<string> {
  const run = await harness.executor.submit({
    agentId,
    trigger: { kind: "manual" },
  })
  runIds.push(run.id)
  return run.id
}

const eventsOf = (runId: string) => readEventsAfter(db, runId, 0)

function calls(events: StoredEvent[], name: RegExp) {
  return events.filter(
    (event) => event.type === "tool.input" && name.test(event.toolName),
  )
}

function lastText(events: StoredEvent[]): string {
  const result = events.findLast((event) => event.type === "result")
  return result?.type === "result" ? (result.text ?? "") : ""
}

async function report(name: string, runId: string, extra = "") {
  const spend = await readModelSpend(db, runId)
  const tools = (await eventsOf(runId)).flatMap((event) =>
    event.type === "tool.input"
      ? [
          event.toolName === "Bash"
            ? `Bash(${String(event.input.command).slice(0, 60)})`
            : event.toolName,
        ]
      : [],
  )
  console.log(
    `${name}: ${spend.usd.toFixed(4)} USD in ${spend.requests} requests${extra}, tools ${JSON.stringify(tools)}`,
  )
}

live("the sandbox path of design B, live", () => {
  test("CLAUDE.md, a subagent and a skill reach the answer (6.10)", async () => {
    const id = await submit(markerAgent.id)
    const run = await settled(id, ["succeeded", "failed"])
    const events = await eventsOf(id)
    await report("markers", id)
    expect(run.failureMessage ?? null).toBeNull()
    const text = lastText(events)
    expect(text).toContain("AMBERLARK")
    expect(text).toContain("CINDERFOX")
    expect(text).toContain("MOSSHARBOR")
    expect(calls(events, /^(Task|Agent)$/).length).toBeGreaterThan(0)
    expect(calls(events, /^Skill$/).length).toBeGreaterThan(0)
  }, 300_000)

  test("a test command, an edit, a commit and pr.open with its approval (6.4, 6.7, 6.9)", async () => {
    const id = await submit(coderAgent.id)
    const peaks = samplePeaks(id)
    const waiting = await settled(id, ["waiting", "failed", "succeeded"])
    expect(waiting.failureMessage ?? null).toBeNull()
    expect(waiting.state).toBe("waiting")
    const [approval, ...more] = await listApprovals(db, id)
    expect(more).toEqual([])
    expect(approval?.toolName).toBe("pr.open")
    expect(approval?.commit ?? null).not.toBeNull()
    // Nothing reached "GitHub" before the answer.
    expect(harness.repo.pulls).toEqual([])
    await createApprovals({ db, executor: harness.executor }).answer(
      approval?.id ?? "",
      { decision: "approve" },
    )
    const run = await settled(id, ["succeeded", "failed"])
    const found: Peaks = peaks.stop()
    await report(
      "coder",
      id,
      `, pids.peak ${found.pidsPeak}, memory.peak ${found.memoryPeakMb} MiB`,
    )
    expect(run.failureMessage ?? null).toBeNull()
    expect(run.state).toBe("succeeded")
    const events = await eventsOf(id)
    expect(calls(events, /^Bash$/).length).toBeGreaterThan(0)
    // The model may edit with Edit or with a command (it used sed on
    // 2026-12-05): the check is the file in the pull request below.
    // One pull request, whose head holds the tree of the approved commit.
    expect(harness.repo.pulls.length).toBe(1)
    const pull = harness.repo.pulls[0]
    const head = harness.repo.git(["rev-parse", `refs/heads/${pull?.head}`])
    // The approved commit is in the mirror of the service. pr.open makes
    // one new commit with its tree on GitHub.
    expect(harness.repo.git(["rev-parse", `${head}^{tree}`])).toBe(
      mirrorTree(dataDir, approval?.commit ?? ""),
    )
    expect(harness.repo.git(["show", `${head}:src/sum.ts`])).toContain("a + b")
    expect(found.pidsPeak).toBeLessThan(512)
  }, 600_000)

  test("a run that reaches its cap fails with the cap (6.11)", async () => {
    const id = await submit(capAgent.id)
    const run = await settled(id, ["succeeded", "failed"])
    await report("cap", id)
    expect(run.state).toBe("failed")
    expect(run.failureMessage).toBe(
      "The run reached its model spend limit of 0.01 USD.",
    )
    const refused = await db.query<{ refusal: string }>(
      "SELECT refusal FROM model_requests WHERE run_id = $1 AND refusal = 'cap'",
      [id],
    )
    expect(refused.length).toBeGreaterThan(0)
    // The run row holds the cost of the records of the proxy.
    expect((await getRun(db, id))?.costUsd).toBeCloseTo(
      (await readModelSpend(db, id)).usd,
      6,
    )
  }, 300_000)

  test("a command in the background at the end of the turn (6.5)", async () => {
    const id = await submit(backgroundEndAgent.id)
    const run = await settled(id, ["succeeded", "failed"])
    await report("background at the end", id)
    const steps = seen.filter((one) => one.runId === id)
    console.log(`background at the end: ${JSON.stringify(steps)}`)
    expect(run.state).toBe("succeeded")
  }, 300_000)

  test("a command in the background at a cancel (6.5)", async () => {
    const id = await submit(backgroundKillAgent.id)
    await until(
      "the foreground sleep",
      async () =>
        calls(await eventsOf(id), /^Bash$/).some(
          (event) =>
            event.type === "tool.input" &&
            String(event.input.command).includes("Bun.sleep(90000)"),
        ) || null,
      240_000,
    )
    await Bun.sleep(3000)
    const before = processesOf(id)
    await createCanceller({ db, executor: harness.executor })
      .cancel(id)
      .catch((error: unknown) => console.log(`cancel: ${String(error)}`))
    const run = await settled(id, ["cancelled", "failed", "succeeded"])
    const results = (await eventsOf(id)).flatMap((event) =>
      event.type === "tool.result" ? [event.output.slice(0, 160)] : [],
    )
    await report(
      "background at a cancel",
      id,
      `, results ${JSON.stringify(results)}`,
    )
    const steps = seen.filter((one) => one.runId === id)
    console.log(
      `background at a cancel: before ${JSON.stringify(before)}, steps ${JSON.stringify(steps)}`,
    )
    expect(run.state).toBe("cancelled")
  }, 300_000)
})

live("a hard kill of the service during a command (6.5)", () => {
  const children: Subprocess[] = []
  afterAll(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL")
        await child.exited
      }
    }
  })

  test("the old claude is gone before the resume, and the session goes on", async () => {
    const orderFile = join(dataDir, "order.log")
    writeFileSync(orderFile, "")
    const env = (mode: string) => ({
      ...process.env,
      DATABASE_URL: databaseUrl,
      LIVE_DATA_DIR: dataDir,
      LIVE_BARE: bare,
      LIVE_INSTANCE: instance,
      LIVE_ORDER_FILE: orderFile,
      LIVE_MODE: mode,
    })
    const entry = join(import.meta.dir, "sandbox-service.ts")
    const first = await spawnService(entry, env("submit"))
    children.push(first.process)
    const id = first.recovered[0] ?? ""
    runIds.push(id)
    await until(
      "the sleep command",
      async () =>
        calls(await eventsOf(id), /^Bash$/).some(
          (event) =>
            event.type === "tool.input" &&
            String(event.input.command).includes("Bun.sleep(25000)"),
        ) || null,
      240_000,
    )
    await Bun.sleep(3000)
    const sessionBefore = (await getWorkspace(db, id))?.sessionId
    first.process.kill("SIGKILL")
    await first.process.exited
    const left = processesOf(id).filter((line) => /claude|sleep|Bun/.test(line))
    const second = await spawnService(entry, env("recover"))
    children.push(second.process)
    expect(second.recovered).toEqual([id])
    const run = await settled(id, ["succeeded", "failed"])
    const order = readFileSync(orderFile, "utf8").trim().split("\n")
    await report(
      "kill",
      id,
      `, left after the kill ${JSON.stringify(left)}, order ${JSON.stringify(order)}`,
    )
    second.process.kill("SIGTERM")
    await second.process.exited
    expect(run.failureMessage ?? null).toBeNull()
    expect(run.state).toBe("succeeded")
    expect(sessionBefore).toBeString()
    expect((await getWorkspace(db, id))?.sessionId).toBe(sessionBefore ?? "")
    // The kill of the old commands comes before the attach of the new
    // `claude` (6.5 step 2).
    const resumed = order.lastIndexOf("attach")
    expect(order.lastIndexOf("kill")).toBeGreaterThan(-1)
    expect(order.lastIndexOf("kill")).toBeLessThan(resumed)
    expect(left.some((line) => line.includes("claude"))).toBe(true)
  }, 600_000)
})

const babelVolume = "tiller-run-bench-golden-babel"
const hasBabel =
  token !== undefined &&
  probePodman(["volume", "exists", babelVolume]).status === 0

;(hasBabel ? describe : describe.skip)(
  "memory on 2 processors (6.9, S27)",
  () => {
    test("one JS test file of babel fits 2 GiB", async () => {
      const run = await createRun(db, {
        agentId: babelAgent.id,
        trigger: { kind: "manual" },
        title: "Babel memory",
        pool: "plan",
      })
      runIds.push(run.id)
      const workspace = babelAgent.workspace
      if (workspace === undefined) throw new Error("No workspace.")
      const model = await harness.modelProxy.open(run.id, {
        agentId: babelAgent.id,
        pool: "plan",
        models: [babelAgent.model],
        maxUsd: babelAgent.limits.maxUsd ?? 0.5,
        network: "limited",
      })
      await harness.sandbox.copyVolume(
        "bench-golden-babel",
        run.id,
        workspace.image,
      )
      // The suite of babel takes longer than the default time of a command.
      const limits = { ...defaultLimits, commandSec: 600 }
      const { memoryMb, cpus, pids, diskGb } = limits
      await harness.sandbox.create(run.id, {
        image: workspace.image,
        limits: { memoryMb, cpus, pids, diskMb: diskGb * 1024 },
        model: { socketDir: model.socketDir },
      })
      const peaks = samplePeaks(run.id)
      const handle = harness.runner.start({
        agent: babelAgent,
        run: { id: run.id, number: run.number },
        context: { now: new Date(), input: null, runNumber: run.number },
        container: {
          attach: (command, options) =>
            harness.sandbox.attach(
              run.id,
              [
                "sh",
                "-c",
                `mkdir -p ${CLAUDE_HOME} ${CLAUDE_CONFIG_DIR} && exec "$0" "$@"`,
                ...command,
              ],
              options,
            ),
          proxyEnv: model.env,
          branch: "main",
          repository: "example/project",
          network: "limited",
          limits,
        },
      })
      let text = ""
      for await (const event of handle.events) {
        if (event.type === "result") text = event.text ?? ""
      }
      const outcome = await handle.outcome
      const found = peaks.stop()
      await report(
        "babel",
        run.id,
        `, memory.peak ${found.memoryPeakMb} MiB, max anon ${found.maxAnonMb} MiB, pids.peak ${found.pidsPeak}, oom_kill ${found.oomKills}, ${found.samples} samples, outcome ${outcome.status}, text ${JSON.stringify(text.slice(0, 200))}`,
      )
      await harness.modelProxy.close(run.id)
      await harness.sandbox.remove(run.id)
      expect(outcome.status).toBe("finished")
      expect(found.oomKills).toBe(0)
    }, 900_000)
  },
)

// A last guard: the token is in no event of any run.
test.skipIf(token === undefined)("no event holds the token", async () => {
  for (const id of runIds) {
    const text = JSON.stringify(await eventsOf(id))
    expect(text.includes(token ?? "")).toBe(false)
  }
  expect(existsSync(dataDir)).toBe(true)
})
