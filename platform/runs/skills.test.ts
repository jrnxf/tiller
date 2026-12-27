// The skill list of a live run (interactive session spec 5.4): the menu of
// the composer and the slash rule of each steer must use one list.

import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, moveRun } from "../db/runs"
import { insertWorkspace } from "../db/workspaces"
import { createSkillLists, type SkillList } from "./skills"
import { slashRule } from "./slash"
import { defineAgent, manual } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fakeMirrors } from "@/tests/support/mirrors"

import type { Mirrors } from "../repo/mirror"
import type { AgentSkill } from "./agent-skills"

const agent = defineAgent({
  id: "skills-chat",
  description: "A chat agent with a workspace.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual()],
  tools: [],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 6 },
  title: () => "Skills",
  prompt: ({ input }) => String(input ?? ""),
  workspace: { repository: "example/repo", image: "tiller-sandbox:2" },
})

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

// Bug: after a short mirror failure at the start of a run, the menu offers
// a skill, and the steer that calls it reaches the model as text.
test("a live run whose list failed at the start reads it again for a steer", async () => {
  let failing = true
  const base = fakeMirrors({ skills: ["marker"] }).mirrors
  const mirrors: Mirrors = {
    ...base,
    skills: (repository, commit) =>
      failing
        ? Promise.reject(new Error("The mirror is busy."))
        : base.skills(repository, commit),
  }
  const lists = createSkillLists({
    db,
    registry: { getAgent: (id) => (id === agent.id ? agent : undefined) },
    mirrors,
  })
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  await insertWorkspace(db, {
    runId: run.id,
    volume: `tiller-ws-${run.id}`,
    branch: "agents/skills",
    baseCommit: "a".repeat(40),
  })

  expect(await lists.open(run.id, agent)).toBeNull()
  expect([...(await lists.names(run.id))]).toEqual([])

  // The service keeps a failed read for 30s.
  failing = false
  setSystemTime(new Date(Date.now() + 31_000))
  const names = await lists.names(run.id).finally(() => setSystemTime())
  expect([...names]).toEqual(["marker"])
})

const agentSkill = (name: string, userInvocable: boolean): AgentSkill => ({
  name,
  description: `The skill ${name}.`,
  userInvocable,
  files: [],
})

// Bug: the owner's call of a skill of the agent project reaches the model as
// plain text, because the slash rule does not know its name.
test("the list of a run holds the skills of the repository and of the agent, and /shared:tdd passes the slash rule", async () => {
  const lists = createSkillLists({
    db,
    registry: {
      getAgent: (id) => (id === agent.id ? agent : undefined),
      agentSkills: (id) =>
        id === agent.id
          ? [agentSkill("tdd", true), agentSkill("helper", false)]
          : [],
    },
    mirrors: fakeMirrors({ skills: ["marker"] }).mirrors,
  })
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  await insertWorkspace(db, {
    runId: run.id,
    volume: `tiller-ws-${run.id}`,
    branch: "agents/skills-shared",
    baseCommit: "b".repeat(40),
  })

  const names = await lists.open(run.id, agent)
  if (names === null) throw new Error("The list did not load.")
  // A skill with `user-invocable: false` loads, but no slash calls it.
  expect([...names]).toEqual(["marker", "shared:tdd"])
  expect(slashRule("/shared:tdd x", names)).toBe("/shared:tdd x")
  expect(slashRule("/shared:helper x", names)).toBe(" /shared:helper x")
  // The skills of the agent do not come from the mirror, so a failed read
  // of the repository leaves them to the slash rule.
  expect([...lists.ofAgentOnly(agent.id)]).toEqual(["shared:tdd"])
  expect((await lists.ofRun(run.id)).skills).toEqual([
    { name: "marker", description: expect.any(String), source: "repository" },
    { name: "shared:tdd", description: "The skill tdd.", source: "agent" },
  ])
})

// Bug: on a service with no mirror, the end of a run drops its live list.
// The transcript chip of "/shared:tdd x" then turns to plain text, and the
// menu shows an error.
test("with no mirror, the list of an ended run and of its agent hold the skills of the agent", async () => {
  const lists = createSkillLists({
    db,
    registry: {
      getAgent: (id) => (id === agent.id ? agent : undefined),
      agentSkills: (id) => (id === agent.id ? [agentSkill("tdd", true)] : []),
    },
  })
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  const agentOnly: SkillList = {
    commit: null,
    repositorySkills: "no_mirror",
    skills: [
      { name: "shared:tdd", description: "The skill tdd.", source: "agent" },
    ],
  }
  expect([...((await lists.open(run.id, agent)) ?? [])]).toEqual(["shared:tdd"])
  lists.close(run.id)
  expect(await lists.ofRun(run.id)).toEqual(agentOnly)
  expect(await lists.ofAgent(agent.id)).toEqual(agentOnly)
})

// Bug: a run with no repository loses the skills of its agent at its end,
// as above. And a list read before the open of the workspace said "no
// repository" for good, though the open can still pick one.
test("a run with no repository keeps the skills of its agent after its end", async () => {
  const anyRepository = defineAgent({
    ...agent,
    id: "skills-any-repo",
    workspace: { image: "tiller-sandbox:2" },
  })
  const lists = createSkillLists({
    db,
    mirrors: fakeMirrors({ skills: ["marker"] }).mirrors,
    registry: {
      getAgent: (id) => (id === anyRepository.id ? anyRepository : undefined),
      agentSkills: (id) =>
        id === anyRepository.id ? [agentSkill("tdd", true)] : [],
    },
  })
  const run = await createRun(db, {
    agentId: anyRepository.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  const agentOnly: SkillList = {
    commit: null,
    repositorySkills: "no_repository",
    skills: [
      { name: "shared:tdd", description: "The skill tdd.", source: "agent" },
    ],
  }
  await expect(lists.ofRun(run.id)).rejects.toMatchObject({
    reason: "no_repository",
  })
  await moveRun(db, run.id, "cancelled")
  expect(await lists.ofRun(run.id)).toEqual(agentOnly)
})

// Bug: the route gave a list for a run whose agent has no workspace, while
// the slash rule of that run knows no skill.
test("an agent with no workspace, or none at all, has no list", async () => {
  const chat = defineAgent({ ...agent, id: "skills-no-workspace" })
  const { workspace: _, ...noWorkspace } = chat
  const lists = createSkillLists({
    db,
    mirrors: fakeMirrors({ skills: ["marker"] }).mirrors,
    registry: {
      getAgent: (id) => (id === chat.id ? noWorkspace : undefined),
      agentSkills: () => [agentSkill("tdd", true)],
    },
  })
  const run = await createRun(db, {
    agentId: chat.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  expect([...((await lists.open(run.id, noWorkspace)) ?? [])]).toEqual([])
  await expect(lists.ofRun(run.id)).rejects.toMatchObject({
    reason: "no_workspace",
  })
  await expect(lists.ofAgent(chat.id)).rejects.toMatchObject({
    reason: "no_workspace",
  })
  await expect(lists.ofAgent("gone")).rejects.toMatchObject({
    reason: "not_found",
  })
})

// Bug: when the owner removed the workspace of an agent, the old runs of the
// agent lost their skill chips, and the menu said the repository was gone.
test("a run that had a workspace keeps its list when its agent drops the workspace", async () => {
  const { workspace: _, ...noWorkspace } = agent
  const lists = createSkillLists({
    db,
    mirrors: fakeMirrors({ skills: ["marker"] }).mirrors,
    registry: {
      getAgent: (id) => (id === agent.id ? noWorkspace : undefined),
    },
  })
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  await insertWorkspace(db, {
    runId: run.id,
    volume: `tiller-ws-${run.id}`,
    branch: "agents/skills-dropped",
    baseCommit: "c".repeat(40),
    repository: "example/repo",
  })
  await moveRun(db, run.id, "cancelled")
  expect((await lists.ofRun(run.id)).skills).toEqual([
    { name: "marker", description: expect.any(String), source: "repository" },
  ])
})
