// The skills of a repository on the real `claude` (interactive session spec
// 5.4). A sandbox run of the real executor, Podman and model proxy, with the
// proxy upstream on a fake Messages API (fake-model-api.ts), so the check
// costs nothing and needs no token. It needs Podman and the image
// agents-sandbox:2.
//
// The repository has one skill. The run starts with `/<skill> <args>`. The
// check shows that:
// - the built-in commands and the bundled skills in the init frame of the
//   pinned `claude` are the names of `builtinCommands`, so an update of
//   `claude` that adds a name fails here before a release
// - `claude` runs the skill: the model gets the text of its SKILL.md
// - a skill call with an image, as the first message and as a steer, runs
//   the skill, and the model gets the image too
//
// What `claude` 2.1.332 does (a one-off run, 2026-12-06): it takes a
// message as a skill call only when its last block is text that starts with
// `/`. With the image block after the `/` text, the model got the text as
// plain text and no SKILL.md. With the image block first, the skill ran and
// the model got the image. So messageContent puts the text last, and this
// file checks only that order.
//
// Run: bun run test:live skills

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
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
import {
  createRunIn,
  getRun,
  readEventsAfter,
  type RunRecord,
} from "@/platform/db/runs"
import { inTransaction } from "@/platform/db/transaction"
import { defineAgent, manual } from "@/platform/define"
import { builtinCommands } from "@/platform/runs/slash"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { testInstance } from "@/tests/support/sandbox"
import { until } from "@/tests/support/service-process"

const skill = "live-marker"
const marker = "SKILLBODY-7781"
// A PNG of one pixel.
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
)

const agent = defineAgent({
  id: "live-skills",
  description: "Sends the message of the owner as it is.",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual({ input: { label: "Message", required: true } })],
  tools: [],
  workspace: { repository: REPOSITORY },
  title: () => "Skills",
  limits: { maxTurns: 8, maxMinutes: 5, maxUsd: 0.5 },
  prompt: ({ input }) => String(input ?? ""),
})

type InitFrame = Extract<SDKMessage, { type: "system"; subtype: "init" }>

let api: FakeModelApi
let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness
let steerer: Steerer
const inits: InitFrame[] = []

// The real query, with a tap on the init frames.
const tapped: typeof query = (params) => {
  const run = query(params)
  const iterate = run[Symbol.asyncIterator].bind(run)
  run[Symbol.asyncIterator] = async function* () {
    for await (const message of { [Symbol.asyncIterator]: iterate }) {
      if (message.type === "system" && message.subtype === "init") {
        inits.push(message)
      }
      yield message
    }
  }
  return run
}

beforeAll(async () => {
  api = startFakeModelApi()
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-skills-")))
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
    query: tapped,
  })
  steerer = createSteerer({
    db,
    executor: harness.executor,
    attachments: harness.attachments,
  })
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

test("the pinned claude has the built-in names of the slash rule, and runs a skill of the repository", async () => {
  const input = `/${skill} please`
  const submitted = await harness.executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
    input,
  })
  const run = await settled(submitted.id)
  expect(run.state).toBe("succeeded")
  // The rule stored no escaped text. The marker below shows the skill call.
  expect(run.input).toBe(input)

  const init = inits[0]
  if (init === undefined) throw new Error("The run sent no init message.")
  const names = new Set([...init.slash_commands, ...init.skills])
  // The skill of the repository is in the frame too. MCP prompts would have
  // a `mcp__` name, and no agent here has one.
  names.delete(skill)
  console.log("init names", JSON.stringify([...names].toSorted()))
  expect([...names].toSorted()).toEqual([...builtinCommands].toSorted())

  // `claude` expanded the skill before the model call. A side request of
  // `claude`, such as a title call, can come first.
  const call = api
    .messages()
    .find((request) => JSON.stringify(request.body.messages).includes(marker))
  expect(call).toBeDefined()
}, 300_000)

async function uploadImage(): Promise<string> {
  const record = await harness.attachments.store.upload({
    name: "dot.png",
    length: png.byteLength,
    body: new Blob([png]).stream(),
  })
  return record.id
}

// A start with attachments, as the start route makes it.
async function startWith(input: string, ids: string[]): Promise<RunRecord> {
  const run = await harness.executor.submitWith(
    { agentId: agent.id, input },
    (prepared) =>
      inTransaction(db, async (client) => {
        const created = await createRunIn(client, {
          ...prepared,
          trigger: { kind: "manual" },
        })
        await harness.attachments.claimIn(client, ids, {
          run: created,
          steerId: null,
        })
        return created
      }),
  )
  if (run === null) throw new Error("The start stored no run.")
  return run
}

// The model got the SKILL.md text and the image in one request.
function expectSkillWithImage(from: number): void {
  const call = api
    .messages()
    .slice(from)
    .map((request) => JSON.stringify(request.body.messages))
    .find((text) => text.includes(marker))
  expect(call).toBeDefined()
  expect(call).toContain('"type":"image"')
}

test("a skill call with an image as the first message runs the skill, and the model gets the image", async () => {
  const from = api.messages().length
  const run = await startWith(`/${skill} please`, [await uploadImage()])
  expect((await settled(run.id)).state).toBe("succeeded")
  expectSkillWithImage(from)
}, 300_000)

test("a skill call with an image as a steer runs the skill, and the model gets the image", async () => {
  const from = api.messages().length
  const run = await startWith("TOOLSLOW: run the slow command.", [])
  await until(
    "the Bash call starts",
    async () =>
      (await readEventsAfter(db, run.id, 0)).some(
        (event) => event.type === "tool.input" && event.toolName === "Bash",
      ) || null,
    120_000,
  )
  const steer = await steerer.steer(run.id, `/${skill} STEER-A`, [
    await uploadImage(),
  ])
  expect(steer.kind).toBe("steer")
  expect((await settled(run.id)).state).toBe("succeeded")
  expectSkillWithImage(from)
}, 300_000)
