// The skills of the agent project on the real `claude` (decision 0004). A
// sandbox run of the real executor, Podman and model proxy, with the proxy
// upstream on a fake Messages API (fake-model-api.ts), so the check costs
// nothing and needs no token. It needs Podman and the image tiller-sandbox:2.
//
// The repository has a skill `marker-skill`, and the agent project has a
// skill of the same name with another marker word. The check shows that:
// - the init frame of an agent that opted in lists `shared:marker-skill`
//   beside the skill of the repository
// - `/shared:marker-skill` runs the skill of the plugin: the model gets its
//   marker, not the marker of the repository skill
// - an agent that did not opt in has no `shared:` skill
// - the init frame lists a `disable-model-invocation` skill and leaves out a
//   `user-invocable: false` one, which the model still sees
// - the work tree of the repository stays clean, and code of the run cannot
//   write the read-only skill folder at /run/skills
// - a follow-up loads the skills of the agent at its own start, so a skill
//   that the owner removed after the run before it is gone
//
// What `claude` 2.1.332 does (a one-off run, 2026-12-08): the init frame
// lists the plugin as `shared` at its path, and `skills: "all"` covers its
// skills. The SDK reads no plugin path on the host.
//
// Run: bun run test:live agent-skills

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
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
import { createFollowUps } from "@/platform/controls/follow-up"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, type RunRecord } from "@/platform/db/runs"
import { defineAgent, manual, type Agent } from "@/platform/define"
import { readAgentSkill, type AgentSkill } from "@/platform/runs/agent-skills"
import { REPO_DIR } from "@/platform/runtime/sandboxed"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { testInstance } from "@/tests/support/sandbox"
import { until } from "@/tests/support/service-process"

const skill = "marker-skill"
const repositoryMarker = "REPOBODY-1101"
const pluginMarker = "PLUGINBODY-2202"

const skillFile = (marker: string, name = skill, flags: string[] = []) =>
  [
    "---",
    `name: ${name}`,
    "description: Says the marker word.",
    ...flags,
    "---",
    "",
    `Answer with the word ${marker} and nothing else.`,
    "",
  ].join("\n")

// Two flags of the front matter that can change what the init frame lists.
const manualSkill = "manual-skill"
const hiddenSkill = "hidden-skill"
const flagged = {
  [manualSkill]: "disable-model-invocation: true",
  [hiddenSkill]: "user-invocable: false",
}

const shape = {
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  title: () => "Agent skills",
  limits: { maxTurns: 8, maxMinutes: 5, maxUsd: 0.5 },
} as const

// The prompt starts with its own `/`, so the slash rule of the service
// leaves it as it is.
const withSkills = defineAgent({
  ...shape,
  id: "live-agent-skills",
  description: "Calls the skill of the agent project.",
  workspace: {
    repository: REPOSITORY,
    skills: [skill, manualSkill, hiddenSkill],
  },
  prompt: () => `/shared:${skill} please`,
})

// The same agent after the owner removed a skill from it.
const withFewerSkills = defineAgent({
  ...shape,
  id: withSkills.id,
  description: withSkills.description,
  workspace: {
    repository: REPOSITORY,
    skills: [skill, hiddenSkill],
  },
  prompt: () => `/shared:${skill} please`,
})

const withoutSkills = defineAgent({
  ...shape,
  id: "live-no-agent-skills",
  description: "Calls the skill of the repository.",
  workspace: { repository: REPOSITORY },
  prompt: () => `/${skill} please`,
})

type InitFrame = Extract<SDKMessage, { type: "system"; subtype: "init" }>

let api: FakeModelApi
let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness
const inits: InitFrame[] = []
// The agents and the skills of the agent that opted in, as the registry has
// them now. A test can change both, as a reload of the registry does.
const agents: Agent[] = [withSkills, withoutSkills]
let current: readonly AgentSkill[] = []
const pluginPath = /^\/run\/skills\/[0-9a-f]{64}$/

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
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-agent-skills-")))
  const skills = join(dataDir, "project", "skills")
  mkdirSync(join(skills, skill), { recursive: true })
  writeFileSync(join(skills, skill, "SKILL.md"), skillFile(pluginMarker))
  const loaded = [await readAgentSkill(skills, skill)]
  for (const [name, flag] of Object.entries(flagged)) {
    mkdirSync(join(skills, name), { recursive: true })
    writeFileSync(
      join(skills, name, "SKILL.md"),
      skillFile(pluginMarker, name, [flag]),
    )
    loaded.push(await readAgentSkill(skills, name))
  }
  current = loaded
  const bare = makeBareRepository(dataDir, {
    "README.md": "# Live\n",
    [`.claude/skills/${skill}/SKILL.md`]: skillFile(repositoryMarker),
  })
  harness = startHarness({
    db,
    agents,
    dataDir,
    bare,
    instance: testInstance(),
    modelUpstream: api.url,
    query: tapped,
    agentSkills: (id): readonly AgentSkill[] =>
      id === withSkills.id ? current : [],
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

// Runs the agent, or the follow-up that `start` submits, and returns its
// init frame and the model requests.
async function runOf(
  agent: Agent,
  start: () => Promise<RunRecord> = () =>
    harness.executor.submit({ agentId: agent.id, trigger: { kind: "manual" } }),
): Promise<{ run: RunRecord; init: InitFrame; requests: string[] }> {
  const from = api.messages().length
  const count = inits.length
  const submitted = await start()
  const run = await settled(submitted.id)
  const init = inits[count]
  if (init === undefined) {
    throw new Error(`The run sent no init message: ${JSON.stringify(run)}`)
  }
  const requests = api
    .messages()
    .slice(from)
    .map((request) => JSON.stringify(request.body.messages))
  return { run, init, requests }
}

test("an agent that opted in runs shared:<name> beside the repository skill of the same name", async () => {
  const { run, init, requests } = await runOf(withSkills)
  expect(run.state).toBe("succeeded")
  expect(init.skills).toContain(`shared:${skill}`)
  expect(init.skills).toContain(skill)
  // The init check finds the plugin by its name and its folder, which is
  // the read-only skill folder outside /work.
  expect(init.plugins).toContainEqual(
    expect.objectContaining({
      name: "shared",
      path: expect.stringMatching(pluginPath),
    }),
  )
  // `disable-model-invocation` keeps a skill in the init frame. The init
  // frame leaves out a `user-invocable: false` skill, but the model still
  // sees it, so the init check must not expect it.
  expect(init.skills).toContain(`shared:${manualSkill}`)
  expect(init.skills).not.toContain(`shared:${hiddenSkill}`)
  const bodies = api
    .messages()
    .map((request) => JSON.stringify(request.body))
    .join("\n")
  expect(bodies).toContain(`shared:${hiddenSkill}`)
  expect(bodies).not.toContain(`shared:${manualSkill}`)
  expect(requests.some((text) => text.includes(pluginMarker))).toBe(true)
  expect(requests.some((text) => text.includes(repositoryMarker))).toBe(false)

  // The plugin is outside the work tree: the repository gets no file, and
  // code of the run cannot write the skills. The end of the run removes the
  // container and keeps the volume and the skill folder.
  await until(
    "the end of the run removes the container",
    async () =>
      (await harness.sandbox.list()).some(
        (entry) => entry.runId === run.id && entry.kind === "container",
      )
        ? null
        : true,
    60_000,
  )
  await harness.sandbox.create(run.id, {
    image: withSkills.workspace?.image ?? "tiller-sandbox:2",
    limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
    skills: true,
  })
  const plugin = init.plugins.find((one) => one.name === "shared")?.path
  await harness.sandbox.exec(
    run.id,
    "git-status",
    [
      `git -C ${REPO_DIR} status --porcelain`,
      `(echo x > ${plugin}/skills/${skill}/SKILL.md) 2>/dev/null || echo refused`,
      `grep -c ${pluginMarker} ${plugin}/skills/${skill}/SKILL.md`,
    ].join("; "),
    { timeoutSeconds: 30 },
  )
  const status = await until(
    "git status ends",
    async () => {
      const read = await harness.sandbox.status(run.id, "git-status")
      return read.state === "ended" ? read : null
    },
    30_000,
  )
  expect(status).toMatchObject({ exitCode: 0, output: "refused\n1\n" })
  await harness.sandbox.removeContainer(run.id)
}, 300_000)

test("a follow-up loads the skills of the agent at its start, not those of the run before it", async () => {
  const first = await runOf(withSkills)
  expect(first.run.state).toBe("succeeded")
  expect(first.init.skills).toContain(`shared:${manualSkill}`)
  // The owner removes a skill from the agent after the run.
  const before = current
  agents[0] = withFewerSkills
  current = before.filter((one) => one.name !== manualSkill)
  try {
    const followUps = createFollowUps({
      db,
      registry: harness.registry,
      executor: harness.executor,
      sandbox: harness.sandbox,
    })
    const { run, init } = await runOf(withSkills, () =>
      followUps.followUp(first.run.id, `/shared:${skill} again`),
    )
    expect(run.state).toBe("succeeded")
    expect(init.skills).toContain(`shared:${skill}`)
    expect(init.skills).not.toContain(`shared:${manualSkill}`)
    const paths = [first.init, init].map(
      (frame) => frame.plugins.find((one) => one.name === "shared")?.path,
    )
    expect(paths[1]).toMatch(pluginPath)
    expect(paths[1]).not.toBe(paths[0])
  } finally {
    agents[0] = withSkills
    current = before
  }
}, 600_000)

test("an agent that did not opt in has no shared: skill", async () => {
  const { run, init, requests } = await runOf(withoutSkills)
  expect(run.state).toBe("succeeded")
  expect(init.skills.filter((name) => name.startsWith("shared:"))).toEqual([])
  expect(requests.some((text) => text.includes(repositoryMarker))).toBe(true)
}, 300_000)
