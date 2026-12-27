import { lstat, readFile, readdir } from "node:fs/promises"
import { basename, join, relative, resolve, sep } from "node:path"

import { githubAppVariables, type Env } from "./config"
import {
  issueLabelTriggers,
  ticketRepositories,
  ticketsAnyRepository,
  type WebhookTrigger,
} from "./define/triggers"
import {
  readAgentSkill,
  skillsFolderOf,
  type AgentSkill,
} from "./runs/agent-skills"

import type { Agent, AgentEntry, Placeholder } from "./define"

export type Registry = {
  // Real agents first (by id), then placeholders by `order`, so the build
  // order of spec 2 shows up in the Console.
  list(): readonly AgentEntry[]
  agents(): readonly Agent[]
  get(id: string): AgentEntry | undefined
  getAgent(id: string): Agent | undefined
  // The folder of an entry as it was loaded: each of its files, with the
  // path under the name of the agents folder and the text.
  source(id: string): AgentSource | undefined
  // The absolute path of the folder the agents loaded from. A registry that a
  // test builds by hand has none.
  readonly folder?: string
  // The env variables that the tools of an agent require and that are not
  // set. An agent with one is broken: no run of it starts. A registry that a
  // test builds by hand has none.
  missingEnv?(id: string): readonly string[]
  // The skills that an agent names in `workspace.skills`, as the load read
  // them from the skills folder of the project (decision 0004). A registry
  // that a test builds by hand has none.
  agentSkills?(id: string): readonly AgentSkill[]
}

// An empty value is not set, as in loadConfig. An agent with a workspace
// needs the GitHub App, for its clone and its pull request (M4 6.7). An
// issue label trigger counts only the owner's label (M4 6.13).
function unsetVariables(agent: Agent, env: Env): readonly string[] {
  const names = [
    ...agent.tools.flatMap((tool) => tool.requires ?? []),
    ...(agent.workspace === undefined ? [] : githubAppVariables),
    ...(issueLabelTriggers(agent.triggers).length === 0
      ? []
      : ["GITHUB_OWNER_LOGIN"]),
  ]
  return [...new Set(names)].filter((name) => !env[name])
}

// The entry file of each agent folder. The folder name is the agent id.
export const agentEntryFile = "agent.ts"

// A file over this size shows no text in the Console.
export const sourceTextCap = 256 * 1024

export type AgentSourceFile = {
  // The path under the name of the agents folder, with "/" between parts,
  // such as agents/ci-triage/prompt.ts.
  path: string
  size: number
  // The text as the load read it. Null for a binary file or a file over
  // sourceTextCap.
  text: string | null
}

export type AgentSource = {
  // The path of the agent folder, such as agents/ci-triage.
  folder: string
  // The path of its agent.ts.
  entry: string
  // Each file of the folder, sorted by path. Dot files, node_modules, tests
  // and test fixtures are left out.
  files: readonly AgentSourceFile[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

// The definers freeze and tag their results. This check guards against a
// file that exports some other value as its default.
function isAgentEntry(value: unknown): value is AgentEntry {
  if (!isRecord(value)) return false
  if (typeof value.id !== "string" || typeof value.description !== "string") {
    return false
  }
  if (value.kind === "placeholder") return typeof value.order === "number"
  if (value.kind === "agent") {
    return (
      Array.isArray(value.triggers) &&
      Array.isArray(value.tools) &&
      isRecord(value.policy) &&
      typeof value.prompt === "function"
    )
  }
  return false
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// A ticket of a repository runs on one agent, so two agents must not name one
// repository in their tickets triggers (ticket loop spec 5.5), and at most one
// agent may have a tickets trigger with no repositories (model pick spec 8).
export function assertOneTicketAgent(agents: readonly Agent[]): void {
  const owners = new Map<string, string>()
  let anyRepository: string | undefined
  for (const agent of agents) {
    if (ticketsAnyRepository(agent.triggers)) {
      if (anyRepository !== undefined && anyRepository !== agent.id) {
        throw new Error(
          `The tickets triggers of both ${anyRepository} and ${agent.id} name no repository. One agent can take the tickets of every repository.`,
        )
      }
      anyRepository = agent.id
    }
    for (const repository of ticketRepositories(agent.triggers)) {
      const key = repository.toLowerCase()
      const other = owners.get(key)
      if (other !== undefined && other !== agent.id) {
        throw new Error(
          `The tickets triggers of both ${other} and ${agent.id} name ${repository}. A repository can have one ticket agent.`,
        )
      }
      owners.set(key, agent.id)
    }
  }
}

function webhookOf(agent: Agent): WebhookTrigger | undefined {
  return agent.triggers.find(
    (item): item is WebhookTrigger => item.kind === "webhook",
  )
}

// A delivery to a source is checked once, for all its agents, so they must
// read the signature, the delivery id and the event from the same headers.
// The route takes a source name and an agent id in one place, so they must
// not collide.
function assertWebhookSources(agents: readonly Agent[]): void {
  const first = new Map<string, { agent: Agent; trigger: WebhookTrigger }>()
  const ids = new Set(agents.map((agent) => agent.id))
  for (const agent of agents) {
    const trigger = webhookOf(agent)
    if (trigger?.source === undefined) continue
    const { source } = trigger
    if (ids.has(source)) {
      throw new Error(
        `The webhook source "${source}" of ${agent.id} is also an agent id. Give the source another name.`,
      )
    }
    const known = first.get(source)
    if (known === undefined) {
      first.set(source, { agent, trigger })
      continue
    }
    for (const field of [
      "signatureHeader",
      "deliveryIdHeader",
      "eventHeader",
    ] as const) {
      if (known.trigger[field] !== trigger[field]) {
        throw new Error(
          `The agents ${known.agent.id} and ${agent.id} share the webhook source "${source}" but not its ${field}.`,
        )
      }
    }
  }
}

/**
 * The agents that a delivery to /hooks/<name> goes to: every agent whose
 * webhook names the source `name`, else the agent with the id `name` and a
 * webhook with no source. An agent of a source is not reached by its own id.
 */
export function webhookAgents(
  registry: Pick<Registry, "agents">,
  name: string,
): { agent: Agent; trigger: WebhookTrigger }[] {
  const targets: { agent: Agent; trigger: WebhookTrigger }[] = []
  for (const agent of registry.agents()) {
    const trigger = webhookOf(agent)
    if (trigger === undefined) continue
    if ((trigger.source ?? agent.id) === name) targets.push({ agent, trigger })
  }
  return targets
}

/**
 * The agent whose tickets trigger names the repository, the name as the
 * trigger writes it, and the ready label of that trigger. GitHub names are
 * not case-sensitive. With none, the agent whose tickets trigger names no
 * repository, and the name as given (model pick spec 8). A named repository
 * always wins.
 */
export function ticketAgentOf(
  registry: Pick<Registry, "agents">,
  repository: string,
): { agent: Agent; repository: string; label: string } | undefined {
  const key = repository.toLowerCase()
  for (const agent of registry.agents()) {
    for (const trigger of agent.triggers) {
      if (trigger.kind !== "tickets") continue
      const named = trigger.repositories?.find(
        (name) => name.toLowerCase() === key,
      )
      if (named !== undefined) {
        return { agent, repository: named, label: trigger.label }
      }
    }
  }
  for (const agent of registry.agents()) {
    for (const trigger of agent.triggers) {
      if (trigger.kind === "tickets" && trigger.repositories === null) {
        return { agent, repository, label: trigger.label }
      }
    }
  }
  return undefined
}

class AgentFolderError extends Error {}

// A dot file or folder, such as .DS_Store, is no part of an agent.
function hidden(name: string): boolean {
  return name.startsWith(".")
}

// A test, and the data that only a test reads, is no part of what the agent
// does, so the Console does not show it: agent.test.ts, prompt.spec.ts, and
// each file under a fixtures, __fixtures__ or __tests__ folder.
const testFolders = new Set(["fixtures", "__fixtures__", "__tests__"])
function testOnly(parts: readonly string[]): boolean {
  const name = parts.at(-1) ?? ""
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
    parts.slice(0, -1).some((part) => testFolders.has(part))
  )
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile()
  } catch {
    return false
  }
}

// Each file of an agent folder, as the Console shows it. A link is left out,
// so no file outside the folder can show.
async function readAgentFolder(
  root: string,
  name: string,
): Promise<AgentSource> {
  const folder = join(root, name)
  const label = basename(root)
  const dirents = await readdir(folder, {
    withFileTypes: true,
    recursive: true,
  })
  const files: AgentSourceFile[] = []
  for (const dirent of dirents) {
    if (!dirent.isFile()) continue
    const full = join(dirent.parentPath, dirent.name)
    const parts = relative(folder, full).split(sep)
    if (parts.some((part) => hidden(part) || part === "node_modules")) continue
    if (testOnly(parts)) continue
    const bytes = await readFile(full)
    const text =
      bytes.length > sourceTextCap || bytes.includes(0)
        ? null
        : bytes.toString("utf8")
    files.push({
      path: [label, name, ...parts].join("/"),
      size: bytes.length,
      text,
    })
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return {
    folder: `${label}/${name}`,
    entry: `${label}/${name}/${agentEntryFile}`,
    files,
  }
}

// With no `env`, as for `tiller check`, no agent is broken.
export async function loadRegistry(
  folder: string,
  env?: Env,
): Promise<Registry> {
  const root = resolve(folder)
  let names: string[]
  try {
    const dirents = await readdir(root, { withFileTypes: true })
    const stray = dirents.find(
      (entry) =>
        entry.isFile() && entry.name.endsWith(".ts") && !hidden(entry.name),
    )
    if (stray) {
      throw new AgentFolderError(
        `Agent file ${stray.name}: an agent is a folder with an ${agentEntryFile}. Move it to ${stray.name.replace(/\.ts$/, "")}/${agentEntryFile}.`,
      )
    }
    names = dirents
      // A folder with a package.json of its own has a node_modules.
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !hidden(entry.name) &&
          entry.name !== "node_modules",
      )
      .map((entry) => entry.name)
      .toSorted()
  } catch (error) {
    if (error instanceof AgentFolderError) throw error
    // A typo in the path must not look like a folder with no agents.
    if (isRecord(error) && error.code === "ENOENT") {
      throw new Error(`Agent folder "${root}" does not exist.`, {
        cause: error,
      })
    }
    throw new Error(
      `Agent folder "${root}" cannot be read: ${describeError(error)}`,
      { cause: error },
    )
  }

  const entries = new Map<string, { entry: AgentEntry; source: AgentSource }>()
  for (const name of names) {
    const file = `${name}/${agentEntryFile}`
    const path = join(root, name, agentEntryFile)
    if (!(await isFile(path))) {
      throw new Error(`Agent folder ${name} has no ${agentEntryFile}`)
    }
    let module: unknown
    try {
      module = await import(path)
    } catch (error) {
      throw new Error(
        `Agent file ${file} failed to load: ${describeError(error)}`,
        { cause: error },
      )
    }
    const value = isRecord(module) ? module.default : undefined
    if (value === undefined) {
      throw new Error(`Agent file ${file} has no default export`)
    }
    if (!isAgentEntry(value)) {
      throw new Error(
        `Agent file ${file}: the default export is not an AgentEntry. Use defineAgent or definePlaceholder.`,
      )
    }
    // One name for one agent: the folder, the id, the URL and the store.
    if (value.id !== name) {
      throw new Error(
        `Agent file ${file} has the id "${value.id}". The id must be the folder name, "${name}".`,
      )
    }
    const source = await readAgentFolder(root, name)
    entries.set(value.id, { entry: value, source })
  }

  const all = [...entries.values()].map((item) => item.entry)
  const agents = all
    .filter((entry): entry is Agent => entry.kind === "agent")
    .toSorted((a, b) => a.id.localeCompare(b.id))
  const placeholders = all
    .filter((entry): entry is Placeholder => entry.kind === "placeholder")
    .toSorted((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  assertOneTicketAgent(agents)
  assertWebhookSources(agents)
  const skills = await loadAgentSkills(root, agents)
  const list: readonly AgentEntry[] = [...agents, ...placeholders]
  const byId = new Map(list.map((entry) => [entry.id, entry]))
  const missing = new Map(
    env === undefined
      ? []
      : agents.map((agent) => [agent.id, unsetVariables(agent, env)]),
  )

  return {
    list: () => list,
    agents: () => agents,
    get: (id) => byId.get(id),
    getAgent: (id) => {
      const entry = byId.get(id)
      return entry?.kind === "agent" ? entry : undefined
    },
    source: (id) => entries.get(id)?.source,
    folder: root,
    missingEnv: (id) => missing.get(id) ?? [],
    agentSkills: (id) => skills.get(id) ?? [],
  }
}

// Each skill that an agent names, read once. A skill that cannot load fails
// the load, so `tiller check` in the CI of the project catches a renamed or
// broken skill folder before a deploy.
async function loadAgentSkills(
  root: string,
  agents: readonly Agent[],
): Promise<Map<string, readonly AgentSkill[]>> {
  const folder = skillsFolderOf(root)
  const read = new Map<string, Promise<AgentSkill>>()
  const byAgent = new Map<string, readonly AgentSkill[]>()
  for (const agent of agents) {
    const names = agent.workspace?.skills ?? []
    if (names.length === 0) continue
    const loaded: AgentSkill[] = []
    for (const name of names) {
      let pending = read.get(name)
      if (pending === undefined) {
        pending = readAgentSkill(folder, name)
        read.set(name, pending)
      }
      try {
        loaded.push(await pending)
      } catch (error) {
        throw new Error(
          `The agent ${agent.id} names the skill ${name}, which cannot load: ${describeError(error)}`,
          { cause: error },
        )
      }
    }
    byAgent.set(agent.id, Object.freeze(loaded))
  }
  return byAgent
}
