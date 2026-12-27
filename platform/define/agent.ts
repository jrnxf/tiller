import { assertToolName, type ToolName } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { priceOf, resolveModel } from "../budget/prices"
import { agentIdPattern } from "../config-values"
import { repositoryPattern } from "../repo/name"
import { isEgressHost, MODEL_API_HOST } from "../sandbox/hosts"
import {
  DEFAULT_NETWORK,
  isNetworkLevel,
  type NetworkLevel,
} from "../sandbox/network"
import { schedulePeriodMs } from "../triggers/slots"
import { skillNamePattern } from "./ids"
import {
  fixIssueLabel,
  issueLabelTriggers,
  hasTicketsTrigger,
  ticketRepositories,
  ticketsAnyRepository,
  type Trigger,
} from "./triggers"

import type { Bound } from "../profile/limits"
import type { AnyTool } from "./tool"

export type Pool = "plan" | "api"
export type PolicyRule = "auto" | "ask"
export type AtBudget = "ask" | "queue"

/**
 * What the agent found, apart from the state of the run: "ok", "warn" for a
 * known problem that goes on, or "alert" for a new problem. The feed shows
 * it as the icon of a passed run. A failed run always shows as failed.
 */
export type ResultLevel = "ok" | "warn" | "alert"

// The structured output of a run (spec 5.3). The run feed shows `sentence`,
// and `label` as a short tag in front of it. T13 reads this. `url` is the
// link of a result, such as a pull request (M4 7). `level` sets the icon of
// the run. With no level, the icon shows the state of the run.
export type AgentResult = {
  sentence: string
  label?: string
  level?: ResultLevel
  notify?: boolean
  url?: string
  /**
   * The start form of another agent that the run offers, filled in. Only an
   * agent with `handoff` in its definition shows it (M4 6.14).
   */
  handoff?: ResultHandoff
}

/**
 * What a run gives to the start form of the agent in `handoff`: the task, and
 * the repository it is about (M4 6.14, 6.15). A target with a fixed
 * repository shows the form only for that repository. A target with no
 * fixed repository picks this one in its form.
 */
export type ResultHandoff = { task: string; repository?: string }

/**
 * A button on a passed run that opens the start form of an agent, filled
 * in from `result.handoff` (M4 6.14). It can be the agent itself (M4 6.16).
 * The definition names the agent, so the model can never pick which agent
 * the button opens.
 */
export type HandoffDefinition = {
  /** The id of the agent whose start form opens. */
  agent: string
  /** The text of the button, such as "Fix it". */
  label: string
}

/** What the title of a run gets. It is made before the run has a number. */
export type TitleContext = { now: Date; input: unknown }

/**
 * What the prompt of a run gets. The run number lets an agent name a run in its
 * store and in a result, such as "as run #12" (M2 spec 7.2).
 */
export type PromptContext = TitleContext & { runNumber: number }

// Plan pool: dollars at API prices for each 7-day window (spec 5.10).
// API pool: dollars for each month.
export type PlanBudget = { usdPerWeek: number; atBudget: AtBudget }
export type ApiBudget = { usdPerMonth: number; atBudget: AtBudget }

// What the sandbox of each run of an agent holds (M4 7).
export type WorkspaceDefinition = {
  /**
   * One fixed repository, as "owner/name". With none, each run gets its
   * repository from where it starts: the start form, the issue of a label,
   * a ticket or a handoff (M4 6.15).
   */
  repository?: string
  image?: string
  /**
   * Hosts that a run at the network level `limited` reaches, beside the
   * platform list (M4 6.8, 6.15).
   */
  egress?: readonly string[]
  /**
   * The highest network level of a run of the agent (M4 6.15). A run gets
   * the lower of this and the level of its repository. Default: `limited`.
   */
  maxNetwork?: NetworkLevel
  /**
   * More models that the model proxy allows beside the model of the agent,
   * for the subagents of the repository (M4 7). The owner can also pick one
   * as the model of a run (`runModels`). Ids or aliases.
   */
  models?: readonly string[]
  /**
   * The skills of the agent project that each run loads, by the name of
   * their folder in `skills/` beside the agents folder. `claude` gets them
   * as one plugin, so a run calls each as `shared:<name>`. Default: none.
   */
  skills?: readonly string[]
}

export type Workspace = Readonly<{
  /** The fixed repository. None: each run names its own (M4 6.15). */
  repository?: string
  image: string
  egress: readonly string[]
  maxNetwork: NetworkLevel
  /** The model ids of `models`, with each alias resolved. */
  models: readonly string[]
  /** The names of the skills of the agent project that each run loads. */
  skills: readonly string[]
}>

// The image that `tiller sandbox build` and `tiller sandbox ensure` make.
export const defaultImage = "agents-sandbox:2"

// The limits of the sandbox left the agent file: they come from the run
// profile of the repository (docs/specs/run-profile/spec.md 3.4).
const LIMITS_MOVED =
  "Move the limits to the profile of the repository (.tiller/profile.jsonc)"

// The model spend cap of one run with a workspace, in USD at API prices (M4
// 6.9, 6.11). No data supports 5: the tool bench cost about 0.07 USD for a
// run, and its costliest task had a median of 0.23 USD.
export const defaultMaxUsd = 5

// Minutes in the `running` state. No data supports the maximum: M4 6.9 only
// says that M3 names runs of 30 to 60 minutes.
const runMinutes: Bound = { default: 60, max: 60 }

/**
 * The model pick of an agent (model pick spec 4): before a run starts, a
 * router picks its model and effort from `runModels(agent)` for its task.
 */
export type ModelPickDefinition = {
  /** The model of the router. It runs on the host. Default: sonnet. */
  router?: string
  /** Text for the router on when each model fits this agent. */
  guide?: string
}

export type ModelPickConfig = Readonly<{ router: string; guide?: string }>

// Sonnet as router agreed with Opus on 13 of 14 real tasks, Haiku on 9
// (model pick spec 5), and it answered faster than Haiku.
export const DEFAULT_ROUTER_MODEL = "sonnet"

// The router reads the guide in its prompt, so it stays short.
const guideLimit = 2000

type AgentShape = {
  id: string
  description: string
  model: string
  triggers: readonly Trigger[]
  tools: readonly AnyTool[]
  policy?: Partial<Record<ToolName, PolicyRule>>
  limits: { maxTurns: number; maxMinutes?: number; maxUsd?: number }
  /** Without it, a run gets no sandbox. */
  workspace?: WorkspaceDefinition
  title: (context: TitleContext) => string
  prompt: (context: PromptContext) => string
  result?: z.ZodType<AgentResult>
  handoff?: HandoffDefinition
  modelPick?: ModelPickDefinition
  /**
   * The hue of the agent tag in the thread list, a whole number from 0 to
   * 359. Without it, the hue is a hash of the id (`agentHue`).
   */
  color?: number
}

export type AgentDefinition = AgentShape &
  ({ pool: "plan"; budget: PlanBudget } | { pool: "api"; budget: ApiBudget })

export type Agent = Readonly<
  Omit<AgentShape, "limits" | "policy" | "workspace" | "handoff"> & {
    kind: "agent"
    /** `maxUsd` is set for an agent with a workspace only. */
    limits: Readonly<{ maxTurns: number; maxMinutes: number; maxUsd?: number }>
    policy: Readonly<Record<ToolName, PolicyRule>>
    workspace?: Workspace
    handoff?: Readonly<HandoffDefinition>
    modelPick?: ModelPickConfig
  } & (
      | { pool: "plan"; budget: PlanBudget }
      | { pool: "api"; budget: ApiBudget }
    )
>

export type PlaceholderDefinition = {
  id: string
  description: string
  // Place in the build order (spec 6, A11). Starts at 1.
  order: number
}

export type Placeholder = Readonly<
  PlaceholderDefinition & { kind: "placeholder" }
>

export type AgentEntry = Agent | Placeholder

function fail(id: string, field: string, reason: string): never {
  throw new Error(`Invalid agent "${id}", field ${field}: ${reason}`)
}

function assertId(id: string): void {
  if (!agentIdPattern.test(id)) {
    fail(
      id,
      "id",
      "use kebab-case: lowercase letters and digits with single - between groups",
    )
  }
}

function assertText(id: string, field: string, value: unknown): void {
  if (typeof value !== "string" || value.trim() === "") {
    fail(id, field, "it must be a non-empty string")
  }
}

function assertPositive(id: string, field: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    fail(id, field, "it must be a number above 0")
  }
}

function resolveLimit(
  id: string,
  field: string,
  value: number | undefined,
  bound: Bound,
): number {
  if (value === undefined) return bound.default
  if (!Number.isInteger(value) || value < 1 || value > bound.max) {
    fail(id, field, `it must be a whole number from 1 to ${bound.max}`)
  }
  return value
}

// The model proxy allows only a model with a price (M4 6.11), so a run of
// an agent with a workspace cannot start with another one.
function assertPricedModel(id: string, field: string, model: unknown): void {
  assertText(id, field, model)
  const resolved = resolveModel(model as string)
  if (priceOf(resolved) === null) {
    fail(
      id,
      field,
      `the model ${JSON.stringify(model)} has no price in the platform, so the model proxy of a sandbox cannot allow it`,
    )
  }
}

function resolveWorkspace(
  id: string,
  workspace: WorkspaceDefinition,
): Workspace {
  const {
    repository,
    image = defaultImage,
    egress = [],
    models = [],
    skills = [],
    maxNetwork = DEFAULT_NETWORK,
  } = workspace
  if ("limits" in workspace) fail(id, "workspace.limits", LIMITS_MOVED)
  if (repository !== undefined && !repositoryPattern.test(repository)) {
    fail(id, "workspace.repository", 'it must be "owner/name"')
  }
  if (!isNetworkLevel(maxNetwork)) {
    fail(id, "workspace.maxNetwork", 'it must be "none", "limited" or "full"')
  }
  assertText(id, "workspace.image", image)
  for (const host of egress) {
    if (!isEgressHost(host)) {
      fail(
        id,
        "workspace.egress",
        `${JSON.stringify(host)} is not a plain host name. The list takes host names only, not IP addresses, patterns or ports`,
      )
    }
    if (host.toLowerCase() === MODEL_API_HOST) {
      fail(
        id,
        "workspace.egress",
        `${MODEL_API_HOST} is the model API. Model requests pass the model proxy, which holds the spend cap of the run`,
      )
    }
  }
  for (const model of models) assertPricedModel(id, "workspace.models", model)
  assertSkillNames(id, skills)
  return Object.freeze({
    ...(repository === undefined ? {} : { repository }),
    image,
    egress: Object.freeze([...egress]),
    maxNetwork,
    models: Object.freeze([...new Set(models.map(resolveModel))]),
    skills: Object.freeze([...skills]),
  })
}

function assertSkillNames(id: string, skills: unknown): void {
  if (!Array.isArray(skills)) {
    fail(id, "workspace.skills", "it must be a list of skill names")
  }
  const seen = new Set<unknown>()
  for (const name of skills) {
    if (typeof name !== "string" || !skillNamePattern.test(name)) {
      fail(
        id,
        "workspace.skills",
        `${JSON.stringify(name)} is not a skill name: 1 to 64 of a-z, 0-9 and -`,
      )
    }
    if (seen.has(name)) {
      fail(id, "workspace.skills", `the skill ${name} is in the list twice`)
    }
    seen.add(name)
  }
}

function assertBudget(definition: AgentDefinition): void {
  const { id, pool } = definition
  const budget: Record<string, unknown> = { ...definition.budget }
  const wanted = pool === "api" ? "usdPerMonth" : "usdPerWeek"
  const other = pool === "api" ? "usdPerWeek" : "usdPerMonth"
  if (Object.hasOwn(budget, other)) {
    fail(id, `budget.${other}`, `the ${pool} pool uses ${wanted}`)
  }
  assertPositive(id, `budget.${wanted}`, budget[wanted])
  if (budget.atBudget !== "ask" && budget.atBudget !== "queue") {
    fail(id, "budget.atBudget", 'it must be "ask" or "queue"')
  }
}

// Spec 5.9: a late run must not reach the next slot, or two runs of one agent
// would compete for the same window. The period of an irregular schedule is
// its shortest gap (see schedulePeriodMs).
function assertCatchUp(id: string, triggers: readonly Trigger[]): void {
  for (const [index, trigger] of triggers.entries()) {
    if (trigger.kind !== "schedule") continue
    const period = schedulePeriodMs(trigger.cron, trigger.timeZone)
    if (trigger.catchUpMs >= period) {
      fail(
        id,
        `triggers[${index}].catchUp`,
        `"${trigger.catchUp}" must be shorter than the period of the schedule ("${trigger.cron}" in ${trigger.timeZone} has a shortest gap of ${Math.round(period / 60_000)} minutes)`,
      )
    }
  }
}

function resolvePolicy(
  definition: AgentDefinition,
): Record<ToolName, PolicyRule> {
  const { id } = definition
  const policy: Record<string, PolicyRule> = {}
  for (const tool of definition.tools) {
    assertToolName(tool.name)
    if (Object.hasOwn(policy, tool.name)) {
      fail(id, "tools", `two tools have the name "${tool.name}"`)
    }
    // A tool that needs the owner at each call asks, also for a read.
    policy[tool.name] =
      tool.effect === "read" && tool.alwaysAsk !== true ? "auto" : "ask"
  }
  for (const [name, rule] of Object.entries(definition.policy ?? {})) {
    if (!Object.hasOwn(policy, name)) {
      fail(id, "policy", `"${name}" names no tool of this agent`)
    }
    if (rule !== "auto" && rule !== "ask") {
      fail(id, `policy["${name}"]`, 'it must be "auto" or "ask"')
    }
    const tool = definition.tools.find((each) => each.name === name)
    if (rule === "auto" && tool?.alwaysAsk === true) {
      fail(
        id,
        `policy["${name}"]`,
        'the tool needs the owner at each call, so it must be "ask". For ticket runs, tickets({ openPullRequestsWithoutCard }) names the repositories where pr.open needs no card',
      )
    }
    policy[name] = rule
  }
  return policy as Record<ToolName, PolicyRule>
}

/**
 * The JSON schema of a result, as the CLI gets it with --json-schema. The CLI
 * validates it as draft-07 and rejects the 2020-12 dialect that zod writes by
 * default. The API needs an object at the root, so a union is not allowed.
 */
export function resultJsonSchema(
  result: z.ZodType<AgentResult>,
): Record<string, unknown> {
  return z.toJSONSchema(result, { target: "draft-7" })
}

function assertResult(id: string, result: z.ZodType<AgentResult>): void {
  let schema: Record<string, unknown>
  try {
    schema = resultJsonSchema(result)
  } catch (error) {
    fail(id, "result", `it has no JSON schema: ${(error as Error).message}`)
  }
  if (schema.type !== "object") {
    fail(
      id,
      "result",
      "its JSON schema must have an object at the root, not a union. Use one z.object and check the pairs with a refine",
    )
  }
}

// The longest button text. A phone shows the button next to Run again, or on
// its own row when the run also has a result link.
const handoffLabelLimit = 24

function resolveHandoff(
  id: string,
  handoff: HandoffDefinition,
  definition: AgentDefinition,
): Readonly<HandoffDefinition> {
  if (
    typeof handoff.agent !== "string" ||
    !agentIdPattern.test(handoff.agent)
  ) {
    fail(id, "handoff.agent", "it must be the id of an agent")
  }
  // A handoff may name the agent itself (M4 6.16): every handoff waits for a
  // tap of the owner, and it starts a new chat, so it cannot loop.
  assertText(id, "handoff.label", handoff.label)
  const label = handoff.label.trim()
  if (label.length > handoffLabelLimit) {
    fail(
      id,
      "handoff.label",
      `it must be ${handoffLabelLimit} characters or fewer`,
    )
  }
  // The button reads its task from `result.handoff`. With no such field, it
  // never shows.
  const properties = definition.result
    ? resultJsonSchema(definition.result).properties
    : undefined
  if (
    typeof properties !== "object" ||
    properties === null ||
    !("handoff" in properties)
  ) {
    fail(
      id,
      "result",
      "the handoff button reads its task from result.handoff, so the result schema needs a handoff field",
    )
  }
  return Object.freeze({ agent: handoff.agent, label })
}

// There is nothing to pick from one model (model pick spec 4). The router
// runs on the host, not in the sandbox, so it need not be in the list.
function resolveModelPick(
  id: string,
  modelPick: ModelPickDefinition,
  models: readonly string[],
): ModelPickConfig {
  if (models.length < 2) {
    fail(
      id,
      "modelPick",
      "the agent allows one model, so there is nothing to pick. Add models to workspace.models",
    )
  }
  const router = modelPick.router ?? DEFAULT_ROUTER_MODEL
  assertPricedModel(id, "modelPick.router", router)
  const { guide } = modelPick
  if (guide !== undefined) {
    assertText(id, "modelPick.guide", guide)
    if (guide.length > guideLimit) {
      fail(
        id,
        "modelPick.guide",
        `it must be ${guideLimit} characters or fewer`,
      )
    }
  }
  return Object.freeze({
    router,
    ...(guide === undefined ? {} : { guide: guide.trim() }),
  })
}

export function defineAgent(definition: AgentDefinition): Agent {
  const { id } = definition
  assertId(id)
  assertText(id, "description", definition.description)
  assertText(id, "model", definition.model)
  if (definition.pool !== "plan" && definition.pool !== "api") {
    fail(id, "pool", 'it must be "plan" or "api"')
  }
  if (definition.triggers.length === 0) {
    fail(id, "triggers", "an agent needs at least one trigger")
  }
  assertCatchUp(id, definition.triggers)
  assertBudget(definition)
  const color: unknown = definition.color
  if (
    color !== undefined &&
    (!Number.isInteger(color) ||
      (color as number) < 0 ||
      (color as number) > 359)
  ) {
    fail(id, "color", "it must be a whole number from 0 to 359")
  }
  const maxTurns: unknown = definition.limits?.maxTurns
  if (!Number.isInteger(maxTurns) || (maxTurns as number) < 1) {
    fail(id, "limits.maxTurns", "it must be a whole number of 1 or more")
  }
  const maxMinutes = resolveLimit(
    id,
    "limits.maxMinutes",
    definition.limits.maxMinutes,
    runMinutes,
  )
  const workspace =
    definition.workspace && resolveWorkspace(id, definition.workspace)
  if (workspace) assertPricedModel(id, "model", definition.model)
  const { maxUsd } = definition.limits
  if (maxUsd !== undefined) {
    if (!workspace) {
      fail(
        id,
        "limits.maxUsd",
        "only the model proxy of a sandbox holds this cap, so the agent needs a workspace",
      )
    }
    assertPositive(id, "limits.maxUsd", maxUsd)
  }
  const sandboxTool = definition.tools.find((tool) => tool.needsSandbox)
  if (sandboxTool && !workspace) {
    fail(
      id,
      "workspace",
      `the tool "${sandboxTool.name}" needs a sandbox, so the agent needs a workspace`,
    )
  }
  // A ticket run works on the repository of its ticket (ticket loop spec 7).
  // An agent with a fixed repository clones only that one, so the trigger
  // can name only that repository (M4 6.15).
  for (const repository of ticketRepositories(definition.triggers)) {
    if (!workspace) {
      fail(
        id,
        "workspace",
        "the tickets trigger starts runs that change a repository, so the agent needs a workspace",
      )
    }
    if (
      workspace.repository !== undefined &&
      repository.toLowerCase() !== workspace.repository.toLowerCase()
    ) {
      fail(
        id,
        "triggers",
        `the tickets trigger names ${repository}, but a run works on ${workspace.repository}, the repository of the workspace`,
      )
    }
  }
  // A tickets trigger with no repositories covers each repository of the
  // GitHub App (model pick spec 8). A fixed repository clones only one.
  if (ticketsAnyRepository(definition.triggers)) {
    if (!workspace) {
      fail(
        id,
        "workspace",
        "the tickets trigger starts runs that change a repository, so the agent needs a workspace",
      )
    }
    if (workspace.repository !== undefined) {
      fail(
        id,
        "triggers",
        `the tickets trigger names no repository, but a run works on ${workspace.repository} only. Name that repository in the trigger`,
      )
    }
  }
  // A delivery goes to the first webhook trigger of an agent only (registry
  // webhookOf), so a second one, such as an issueLabel next to a webhook,
  // would never start a run.
  if (
    definition.triggers.filter((item) => item.kind === "webhook").length > 1
  ) {
    fail(
      id,
      "triggers",
      "an agent takes one webhook trigger (webhook or issueLabel), because a delivery goes only to the first one",
    )
  }
  // The same holds for a run of an issue label (M4 6.13). A trigger that
  // names no repository takes the repository of each event, and on an agent
  // with a fixed repository it takes only that one (M4 6.15).
  for (const { repository } of issueLabelTriggers(definition.triggers)) {
    if (!workspace) {
      fail(
        id,
        "workspace",
        "the issueLabel trigger starts runs that change a repository, so the agent needs a workspace",
      )
    }
    if (
      repository !== undefined &&
      workspace.repository !== undefined &&
      repository.toLowerCase() !== workspace.repository.toLowerCase()
    ) {
      fail(
        id,
        "triggers",
        `the issueLabel trigger names ${repository}, but a run works on ${workspace.repository}, the repository of the workspace`,
      )
    }
  }
  // A finding run on an agent with a fixed repository works on that one
  // (findings spec 5.6), so the trigger can name only that repository.
  if (workspace?.repository !== undefined) {
    const fixed = workspace.repository
    for (const trigger of definition.triggers) {
      if (trigger.kind !== "finding") continue
      const other = trigger.repositories?.find(
        (repository) => repository.toLowerCase() !== fixed.toLowerCase(),
      )
      if (other !== undefined) {
        fail(
          id,
          "triggers",
          `the finding trigger names ${other}, but a run works on ${fixed}, the repository of the workspace`,
        )
      }
    }
  }
  // A wake checks its input against the one reminder trigger (reminders
  // spec 4.2), so a second one would never count.
  if (
    definition.triggers.filter((item) => item.kind === "reminder").length > 1
  ) {
    fail(id, "triggers", "an agent takes one reminder trigger")
  }
  // A schedule or a plain webhook names no repository, so on an agent with
  // no fixed repository it could never start a run (M4 6.15). A wake names
  // the repository of its run (reminders spec 4.1), so it can.
  if (workspace && workspace.repository === undefined) {
    const blind = definition.triggers.find(
      (trigger) =>
        trigger.kind === "schedule" ||
        (trigger.kind === "webhook" && trigger.issueLabel === undefined),
    )
    if (blind) {
      fail(
        id,
        "triggers",
        `a ${blind.kind} trigger names no repository, so an agent with it needs workspace.repository`,
      )
    }
  }
  // The claim of a ticket run moves on the pull request URL in `result.url`
  // (ticket loop spec 5.3). With no such field, every run ends at
  // needs_human.
  if (hasTicketsTrigger(definition.triggers)) {
    const properties = definition.result
      ? resultJsonSchema(definition.result).properties
      : undefined
    if (
      typeof properties !== "object" ||
      properties === null ||
      !("url" in properties)
    ) {
      fail(
        id,
        "result",
        "the tickets trigger reads the pull request from result.url, so the result schema needs a url field",
      )
    }
  }
  if (typeof definition.title !== "function") {
    fail(id, "title", "it must be a function")
  }
  if (typeof definition.prompt !== "function") {
    fail(id, "prompt", "it must be a function")
  }

  if (definition.result) assertResult(id, definition.result)
  const handoff =
    definition.handoff && resolveHandoff(id, definition.handoff, definition)

  const models =
    workspace === undefined
      ? [definition.model]
      : [...new Set([resolveModel(definition.model), ...workspace.models])]
  const modelPick =
    definition.modelPick && resolveModelPick(id, definition.modelPick, models)

  const policy = resolvePolicy(definition)
  // Copy before freezing, so the caller's own arrays and objects stay as they
  // were.
  const agent = Object.freeze({
    ...definition,
    kind: "agent" as const,
    triggers: Object.freeze(
      definition.triggers.map((trigger) =>
        fixIssueLabel(trigger, {
          repository: workspace?.repository,
          triggers: definition.triggers,
        }),
      ),
    ),
    tools: Object.freeze([...definition.tools]),
    limits: Object.freeze({
      ...definition.limits,
      maxMinutes,
      ...(workspace && { maxUsd: maxUsd ?? defaultMaxUsd }),
    }),
    ...(workspace && { workspace }),
    ...(handoff && { handoff }),
    ...(modelPick && { modelPick }),
    budget: Object.freeze({ ...definition.budget }),
    policy: Object.freeze(policy),
  }) as Agent

  // Build each schema once now, so a tool that cannot take a reason fails
  // at definition time and not on the first run.
  for (const tool of agent.tools) effectiveInputSchema(agent, tool)
  return agent
}

export function definePlaceholder(
  definition: PlaceholderDefinition,
): Placeholder {
  assertId(definition.id)
  assertText(definition.id, "description", definition.description)
  if (!Number.isInteger(definition.order) || definition.order < 1) {
    fail(definition.id, "order", "it must be a whole number of 1 or more")
  }
  return Object.freeze({ ...definition, kind: "placeholder" as const })
}

const reasonField = z
  .string()
  .trim()
  .min(1, "Say why you make this call.")
  .describe("Why you make this call. The owner reads this before they answer.")

const effectiveSchemas = new WeakMap<AnyTool, z.ZodType>()

// The schema the model sees for a tool of this agent. An `ask` tool gets a
// required `reason` (spec 5.7, A13). The platform removes it before the handler
// runs, and the handler schema is `tool.input`.
export function effectiveInputSchema(agent: Agent, tool: AnyTool): z.ZodType {
  const rule = agent.policy[tool.name]
  if (rule === undefined) {
    fail(agent.id, "tools", `"${tool.name}" is not a tool of this agent`)
  }
  if (rule === "auto") return tool.input

  const cached = effectiveSchemas.get(tool)
  if (cached) return cached

  if (!(tool.input instanceof z.ZodObject)) {
    fail(
      agent.id,
      "tools",
      `"${tool.name}" needs approval, so its input must be a Zod object to take a reason field`,
    )
  }
  if ("reason" in tool.input.shape) {
    fail(
      agent.id,
      "tools",
      `"${tool.name}" needs approval and already has an input field "reason"`,
    )
  }
  const schema = tool.input.extend({ reason: reasonField })
  effectiveSchemas.set(tool, schema)
  return schema
}

/**
 * The hue of the tag of an agent: its `color`, else an FNV-1a hash of its
 * id, mod 360. A hash alone put 3 of 9 live agents within 6 degrees of hue,
 * so an agent file can set its own (app shape spec 5.2).
 */
export function agentHue(agent: { id: string; color?: number }): number {
  if (agent.color !== undefined) return agent.color
  let hash = 0x811c9dc5
  for (let i = 0; i < agent.id.length; i++) {
    hash ^= agent.id.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % 360
}
