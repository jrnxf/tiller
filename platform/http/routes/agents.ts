import { homedir } from "node:os"
import { extname, isAbsolute, join, parse, relative, sep } from "node:path"
import { z } from "zod"

import {
  deleteOwnerValue,
  listStore,
  setOwnerValue,
  type OwnerStoreEntry,
} from "../../db/store"
import { checkStoreWrite, type StoreWriteIssue } from "../../db/store-checks"
import {
  efforts,
  runModels,
  type Agent,
  type AgentEntry,
  type Trigger,
} from "../../define"
import { defaultMaxUsd } from "../../define/agent"
import { hasTicketsTrigger } from "../../define/triggers"
import { diagramModel } from "../../diagram/model"
import { modelsByStrength } from "../../model-pick/step-up"
import { workspaceBranchPattern } from "../../runs/workspace"
import { sandboxDefaults } from "../../sandbox/defaults"
import { kvLimits } from "../../tools/kv"
import { parseBody, readBody } from "../request"
import { HttpError, json, type Route } from "../router"

import type { Json } from "@jrnxf/tiller/chat/protocol"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type {
  AgentListResponse,
  AgentSourceFileResponse,
  AgentSourceResponse,
  AgentResponse,
  ApiAgentEntry,
  ApiTrigger,
  ApiWorkspace,
  ApiStoreEntry,
  DiagramModel,
  StoreDeleteResponse,
  StoreResponse,
  StoreSetResponse,
  WorkspaceToolsResponse,
} from "../api-types"

// The body of a set holds the value as JSON, not as a string, so it is the
// value plus the key and the update time. 4 KiB covers a key of 200
// characters at 4 bytes each, escapes included, with room left.
const storeBodyBytes = kvLimits.valueBytes + 4 * 1024

const expectedUpdatedAt = z.iso.datetime()
const storeSetBody = z.strictObject({
  key: z.string(),
  value: z.json(),
  expectedUpdatedAt: expectedUpdatedAt.nullable(),
})
const storeDeleteBody = z.strictObject({
  key: z.string(),
  expectedUpdatedAt,
})

function toApiStoreEntry(entry: OwnerStoreEntry): ApiStoreEntry {
  return {
    key: entry.key,
    value: entry.value,
    updatedAt: entry.updatedAt.toISOString(),
    writtenBy: entry.writtenBy,
  }
}

function issueError(issue: StoreWriteIssue): HttpError {
  switch (issue.kind) {
    case "agent":
      return new HttpError(404, "not_found", issue.message)
    case "key":
      return new HttpError(400, "bad_request", issue.message)
    case "value":
      return new HttpError(413, "payload_too_large", issue.message)
  }
}

// The words of a 409. They say what happened and that nothing was written.
function staleMessage(
  key: string,
  current: OwnerStoreEntry | null,
  action: "set" | "delete",
): string {
  const kept =
    action === "set" ? "Your value is not saved." : "It is not deleted."
  if (current === null) {
    return `The key "${key}" was deleted after you opened it. ${kept}`
  }
  return `The key "${key}" changed after you opened it. ${kept}`
}

function toApiTrigger(trigger: Trigger): ApiTrigger {
  switch (trigger.kind) {
    case "schedule":
      return {
        kind: "schedule",
        cron: trigger.cron,
        timeZone: trigger.timeZone,
        catchUp: trigger.catchUp,
        catchUpMs: trigger.catchUpMs,
      }
    case "webhook":
      return {
        kind: "webhook",
        source: trigger.source ?? null,
        signatureHeader: trigger.signatureHeader,
        deliveryIdHeader: trigger.deliveryIdHeader,
        checksInput: trigger.input !== undefined,
        issueLabel:
          trigger.issueLabel === undefined
            ? null
            : {
                label: trigger.issueLabel.label,
                repository: trigger.issueLabel.repository ?? null,
              },
      }
    case "manual":
      return {
        kind: "manual",
        input: trigger.input ? { ...trigger.input } : null,
      }
    case "tickets":
      return {
        kind: "tickets",
        repositories:
          trigger.repositories === null ? null : [...trigger.repositories],
        openPullRequestsWithoutCard: [...trigger.openPullRequestsWithoutCard],
      }
    case "reminder":
      return { kind: "reminder", checksInput: trigger.input !== undefined }
    case "finding":
      return {
        kind: "finding",
        kinds: [...trigger.kinds],
        atCount: trigger.atCount,
        repositories:
          trigger.repositories === null ? null : [...trigger.repositories],
      }
  }
}

/** What the service knows of a workspace and its definition does not hold. */
export type WorkspaceFacts = {
  /** `config.sandbox.keepDays`. */
  keepDays: number
  /**
   * The tools of an image, or null when the image or its label is absent, or
   * Podman does not answer. It never throws.
   */
  tools: (image: string) => Promise<string[] | null>
}

// The tool that opens the pull request of a run (M4 6.7).
const pullRequestTool = "pr.open"

function toApiWorkspace(
  agent: Agent,
  facts: WorkspaceFacts | undefined,
): ApiWorkspace | null {
  const { workspace } = agent
  if (workspace === undefined) return null
  const opens = agent.tools.some((tool) => tool.name === pullRequestTool)
  return {
    repository: workspace.repository ?? null,
    branch: workspaceBranchPattern(agent.id, hasTicketsTrigger(agent.triggers)),
    pullRequest: opens ? (agent.policy[pullRequestTool] ?? "ask") : null,
    egress: [...workspace.egress],
    maxNetwork: workspace.maxNetwork,
    limits: {
      maxUsd: agent.limits.maxUsd ?? defaultMaxUsd,
    },
    keepDays: facts?.keepDays ?? sandboxDefaults.keepDays,
  }
}

// The model reads the JSON schema of the result, so each agent builds it once.
const diagrams = new WeakMap<Agent, DiagramModel>()

function diagramOf(agent: Agent): DiagramModel {
  const known = diagrams.get(agent)
  if (known) return known
  const model = diagramModel(agent)
  diagrams.set(agent, model)
  return model
}

function toApiAgent(
  agent: Agent,
  file: string,
  missingEnv: readonly string[],
  facts: WorkspaceFacts | undefined,
): ApiAgentEntry {
  // Named fields only, so a later field of the definition (a function, a
  // schema) cannot leak into a response by accident.
  const shared = {
    kind: "agent" as const,
    id: agent.id,
    description: agent.description,
    file,
    model: agent.model,
    models: runModels(agent),
    modelsByStrength: modelsByStrength(agent),
    efforts: [...efforts],
    modelPick: agent.modelPick !== undefined,
    triggers: agent.triggers.map(toApiTrigger),
    tools: agent.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      effect: tool.effect,
      output: tool.output ?? "text",
    })),
    policy: { ...agent.policy },
    limits: {
      maxTurns: agent.limits.maxTurns,
      maxMinutes: agent.limits.maxMinutes,
    },
    workspace: toApiWorkspace(agent, facts),
    diagram: diagramOf(agent),
    ...(missingEnv.length > 0 && { missingEnv: [...missingEnv] }),
  }
  return agent.pool === "plan"
    ? { ...shared, pool: "plan", budget: { ...agent.budget } }
    : { ...shared, pool: "api", budget: { ...agent.budget } }
}

export function toApiEntry(
  entry: AgentEntry,
  file: string,
  missingEnv: readonly string[] = [],
  facts?: WorkspaceFacts,
): ApiAgentEntry {
  return entry.kind === "agent"
    ? toApiAgent(entry, file, missingEnv, facts)
    : {
        kind: "placeholder",
        id: entry.id,
        description: entry.description,
        file,
        order: entry.order,
      }
}

/**
 * The agents folder as the console shows it: relative to the working folder
 * when it is inside it ("agents/"), else from the home folder
 * ("~/.config/tiller/agents/"). Any other folder gives null, so the response
 * never holds a full path of the server.
 */
export function folderLabel(
  folder: string | undefined,
  cwd = process.cwd(),
  home = homedir(),
): string | null {
  if (folder === undefined) return null
  const local = pathInside(cwd, folder)
  if (local !== undefined) return `${local || "."}${sep}`
  const own = pathInside(home, folder)
  return own === undefined ? null : `${join("~", own)}${sep}`
}

// Every folder is inside the root, so the path from there is a full path.
function pathInside(base: string, folder: string): string | undefined {
  const path = relative(base, folder)
  const outside =
    parse(base).root === base || path.split(sep)[0] === ".." || isAbsolute(path)
  return outside ? undefined : path
}

// The highlighter language of a source file, by its extension.
const languages: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".mjs": "javascript",
  ".jsx": "jsx",
  ".json": "json",
  ".md": "markdown",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".sql": "sql",
  ".sh": "bash",
  ".css": "css",
  ".html": "html",
}

function languageOf(path: string): string | null {
  return languages[extname(path).toLowerCase()] ?? null
}

export function agentRoutes(deps: {
  registry: Registry
  db: Db
  workspaceFacts?: WorkspaceFacts
}): Route[] {
  const toApi = (entry: AgentEntry) =>
    toApiEntry(
      entry,
      deps.registry.source(entry.id)?.entry ?? "",
      deps.registry.missingEnv?.(entry.id),
      deps.workspaceFacts,
    )
  const sourceOf = (id: string | undefined) => {
    const source = deps.registry.source(find(id).id)
    if (!source) {
      throw new HttpError(404, "not_found", "The agent has no source.")
    }
    return source
  }
  const find = (id: string | undefined) => {
    const entry = deps.registry.get(id ?? "")
    if (!entry) {
      throw new HttpError(404, "not_found", `No agent with id "${id}".`)
    }
    return entry
  }
  return [
    {
      method: "GET",
      path: "/api/agents",
      handler: async () => {
        const body: AgentListResponse = {
          agents: deps.registry.list().map(toApi),
          folder: folderLabel(deps.registry.folder),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/agents/:id",
      handler: async ({ params }) => {
        const body: AgentResponse = toApi(find(params.id))
        return json(body)
      },
    },
    {
      // Apart from the agent: a Podman read can take seconds, and every
      // screen loads the agent list (M4 8, E3).
      method: "GET",
      path: "/api/agents/:id/workspace-tools",
      handler: async ({ params }) => {
        const entry = find(params.id)
        const workspace = entry.kind === "agent" ? entry.workspace : undefined
        if (workspace === undefined) {
          throw new HttpError(
            404,
            "not_found",
            `The agent "${params.id}" has no workspace.`,
          )
        }
        const tools = deps.workspaceFacts?.tools(workspace.image)
        const body: WorkspaceToolsResponse = { tools: (await tools) ?? null }
        return json(body)
      },
    },
    {
      // The files the registry loaded for this id, with no text.
      method: "GET",
      path: "/api/agents/:id/source",
      handler: ({ params }) => {
        const source = sourceOf(params.id)
        const body: AgentSourceResponse = {
          folder: source.folder,
          entry: source.entry,
          files: source.files.map((file) => ({
            path: file.path,
            size: file.size,
            language: languageOf(file.path),
            viewable: file.text !== null,
          })),
        }
        return json(body)
      },
    },
    {
      // Serves only a file the registry loaded for this id. The path of the
      // request is a key into that list, never a path on the disk.
      method: "GET",
      path: "/api/agents/:id/source/file",
      handler: ({ params, url }) => {
        const source = sourceOf(params.id)
        const path = url.searchParams.get("path") ?? ""
        const file = source.files.find((item) => item.path === path)
        if (!file || file.text === null) {
          throw new HttpError(
            404,
            "not_found",
            `The agent has no file to show at "${path}".`,
          )
        }
        const body: AgentSourceFileResponse = {
          path: file.path,
          language: languageOf(file.path),
          text: file.text,
        }
        return json(body)
      },
    },
    {
      // Only the store of the agent in the path. A placeholder has none.
      method: "GET",
      path: "/api/agents/:id/store",
      handler: async ({ params }) => {
        const entry = find(params.id)
        const entries = await listStore(deps.db, entry.id)
        const body: StoreResponse = { entries: entries.map(toApiStoreEntry) }
        return json(body)
      },
    },
    {
      // An owner write of one key. The key is in the body, so a key with a
      // slash needs no escape in the path.
      method: "POST",
      path: "/api/agents/:id/store",
      handler: async ({ params, request }) => {
        // The agent comes first, so an unknown agent gets the same 404 as
        // the other routes of the store, whatever the body.
        const agentId = find(params.id).id
        const write = parseBody(
          storeSetBody,
          await readBody(request, storeBodyBytes),
        )
        const value = write.value as Json
        const issue = checkStoreWrite(deps.registry, {
          agentId,
          key: write.key,
          value,
        })
        if (issue !== null) throw issueError(issue)
        const result = await setOwnerValue(deps.db, agentId, write.key, value, {
          updatedAt: write.expectedUpdatedAt,
        })
        if (result.kind === "stale") {
          throw new HttpError(
            409,
            "conflict",
            write.expectedUpdatedAt === null
              ? `The key "${write.key}" already exists. Your value is not saved.`
              : staleMessage(write.key, result.current, "set"),
          )
        }
        const body: StoreSetResponse = {
          entry: toApiStoreEntry(result.entry as OwnerStoreEntry),
        }
        return json(body)
      },
    },
    {
      method: "DELETE",
      path: "/api/agents/:id/store",
      handler: async ({ params, request }) => {
        const entry = find(params.id)
        const target = parseBody(storeDeleteBody, await readBody(request))
        const result = await deleteOwnerValue(
          deps.db,
          entry.id,
          target.key,
          target.expectedUpdatedAt,
        )
        if (result.kind === "stale") {
          throw new HttpError(
            409,
            "conflict",
            staleMessage(target.key, result.current, "delete"),
          )
        }
        const body: StoreDeleteResponse = { key: target.key }
        return json(body)
      },
    },
  ]
}
