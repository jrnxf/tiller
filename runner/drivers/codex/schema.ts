// From `codex app-server generate-ts`, Codex CLI 0.167.1. Only the fields
// that the client reads. Never put the account or the full response in a log.
import { z } from "zod"

export const MIN_CODEX_VERSION = "0.167.1"

const id = z.union([z.number(), z.string()])
export const incoming = z.looseObject({
  method: z.string(),
  id: id.optional(),
  params: z.unknown().optional(),
})
export const response = z.looseObject({
  id,
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
})

export const initialize = z.looseObject({ userAgent: z.string() })
export const accountRead = z.looseObject({
  account: z
    .looseObject({
      type: z.string(),
      email: z.string().nullish(),
      planType: z.string().nullish(),
      workspaceName: z.string().nullish(),
    })
    .nullable(),
  requiresOpenaiAuth: z.boolean(),
})
export const modelList = z.looseObject({
  data: z.array(
    z.looseObject({
      model: z.string(),
      displayName: z.string(),
      hidden: z.boolean(),
      isDefault: z.boolean(),
      supportedReasoningEfforts: z.array(
        z.looseObject({ reasoningEffort: z.string() }),
      ),
      defaultReasoningEffort: z.string(),
    }),
  ),
  nextCursor: z.string().nullish(),
})
const windowSchema = z.looseObject({
  usedPercent: z.number(),
  windowDurationMins: z.number().nullable(),
  resetsAt: z.number().nullable(),
})
// The answer of `account/rateLimits/read` and the params of
// `account/rateLimits/updated`.
export const rateLimitSnapshot = z.looseObject({
  rateLimits: z.looseObject({
    limitId: z.string().nullish(),
    primary: windowSchema.nullable(),
    secondary: windowSchema.nullable(),
  }),
})

// The driver's requests and the notifications of a turn.
const turn = z.looseObject({
  id: z.string(),
  status: z.string(),
  error: z.looseObject({ message: z.string() }).nullish(),
})
export const threadOpened = z.looseObject({
  thread: z.looseObject({ id: z.string() }),
  model: z.string().optional(),
})
/** A page of `thread/turns/list`. */
export const turnPage = z.looseObject({
  data: z.array(
    z.looseObject({
      id: z.string(),
      items: z.array(
        z.looseObject({ type: z.string(), clientId: z.string().nullish() }),
      ),
    }),
  ),
  nextCursor: z.string().nullish(),
})
/**
 * The answer of `thread/read` for a sub-agent. It has a path (`/root/tests`) or
 * only a nickname, as its model gives (measured on Codex CLI 0.172.0).
 */
export const agentRead = z.looseObject({
  thread: z.looseObject({
    agentNickname: z.string().nullish(),
    source: z.unknown(),
  }),
})
export const agentSource = z.looseObject({
  subAgent: z.looseObject({
    thread_spawn: z.looseObject({ agent_path: z.string().nullish() }),
  }),
})
/** The approval modes of the MCP servers in a config, by the server name. */
type McpServer = {
  [key: string]: unknown
  default_tools_approval_mode?: string | null
  enabled?: boolean | null
  enabled_tools?: string[] | null
  disabled_tools?: string[] | null
  tools?: Record<string, { approval_mode?: string | null }> | null
}
export type McpServers = Record<string, McpServer>
/** Codex checked the table. A `z.record` drops a server named `__proto__`. */
const mcpServers = z
  .custom<McpServers>((table) => typeof table === "object" && table !== null)
  .nullish()

/**
 * The answer of `config/read`. The rest of the config can hold secrets, so no
 * part of the answer goes to a log.
 */
export const configRead = z.looseObject({
  config: z.looseObject({
    approvals_reviewer: z.string().nullish(),
    auto_review: z
      .looseObject({
        policy: z.string().nullish(),
        experimental_conversation_history_prompt: z.string().nullish(),
      })
      .nullish(),
    sandbox_workspace_write: z
      .looseObject({
        writable_roots: z.array(z.string()).nullish(),
        network_access: z.boolean().nullish(),
      })
      .nullish(),
    shell_environment_policy: z
      .looseObject({
        set: z.record(z.string(), z.string()).nullish(),
      })
      .nullish(),
    mcp_servers: mcpServers,
  }),
})
/**
 * The answer of `config/read` with the layers of a folder. A layer of the
 * type `project` holds what one `.codex/config.toml` sets, also while Codex
 * does not trust the folder, so a value can have any shape. No part of it goes
 * to a log either.
 */
export const configLayers = z.looseObject({
  layers: z.array(
    z.looseObject({
      name: z.looseObject({ type: z.string() }),
      config: z.record(z.string(), z.unknown()),
    }),
  ),
})
/** The answer of `thread/start` for a thread with no tools. */
export const isolatedOpened = z.looseObject({
  thread: z.looseObject({ id: z.string() }),
  isolatedDynamicTools: z.boolean().optional(),
})
export const turnStarted = z.looseObject({ turn })
export const turnNotice = z.looseObject({ threadId: z.string(), turn })
/** Codex needs no answer to a request any more, also when it got none. */
export const resolvedNotice = z.looseObject({
  requestId: z.union([z.string(), z.number()]),
})
const onTurn = { threadId: z.string(), turnId: z.string() }
export const itemNotice = z.looseObject({
  ...onTurn,
  item: z.looseObject({ type: z.string(), id: z.string() }),
})
/** A message of the owner. `clientId` is the `clientUserMessageId` it came with. */
export const userMessageNotice = z.looseObject({
  ...onTurn,
  item: z.looseObject({
    type: z.literal("userMessage"),
    clientId: z.string().nullish(),
  }),
})
export const deltaNotice = z.looseObject({
  ...onTurn,
  itemId: z.string(),
  delta: z.string(),
})
export const planNotice = z.looseObject({
  ...onTurn,
  explanation: z.string().nullish(),
  plan: z.array(z.looseObject({ step: z.string(), status: z.string() })),
})
const breakdown = z.looseObject({
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  cacheWriteInputTokens: z.number().optional(),
  outputTokens: z.number(),
  reasoningOutputTokens: z.number(),
})
export const tokenUsageNotice = z.looseObject({
  ...onTurn,
  tokenUsage: z.looseObject({ last: breakdown }),
})
/** The answer of `thread/backgroundTerminals/list`: the commands that run. */
export const terminalList = z.looseObject({
  data: z.array(z.looseObject({ itemId: z.string(), processId: z.string() })),
  nextCursor: z.string().nullish(),
})
export const terminalEnd = z.looseObject({ terminated: z.boolean() })
export const errorNotice = z.looseObject({
  ...onTurn,
  error: z.looseObject({ message: z.string() }),
  willRetry: z.boolean(),
})

// The fields of each kind of item that the map reads.
export const agentMessageItem = z.looseObject({ text: z.string() })
export const reasoningItem = z.looseObject({ summary: z.array(z.string()) })
/** What a turn did with a sub-agent, which is a thread of its own. */
export const activityItem = z.looseObject({
  kind: z.string(),
  agentThreadId: z.string(),
})
export const commandItem = z.looseObject({
  command: z.string(),
  status: z.string(),
  aggregatedOutput: z.string().nullish(),
  exitCode: z.number().nullish(),
})
export const fileChangeItem = z.looseObject({
  status: z.string(),
  changes: z.array(
    z.looseObject({
      path: z.string(),
      kind: z.looseObject({ type: z.string() }),
      diff: z.string(),
    }),
  ),
})
export const mcpToolItem = z.looseObject({
  server: z.string(),
  tool: z.string(),
  environmentId: z.string().nullish(),
  status: z.string(),
  arguments: z.unknown(),
  result: z.looseObject({ content: z.array(z.unknown()) }).nullish(),
  error: z.looseObject({ message: z.string() }).nullish(),
})
/** The answer of `mcpServerStatus/list`. Null `httpOrigin`: a program. */
export const mcpServerStatus = z.looseObject({
  data: z.array(
    z.looseObject({
      name: z.string(),
      environmentId: z.string().nullish(),
      runtimeStatus: z.string().nullable(),
      httpOrigin: z.string().nullable(),
    }),
  ),
})
/** `mcpServer/startupStatus/updated`: Codex starts a server, also again. */
export const mcpServerStartup = z.looseObject({
  threadId: z.string().nullish(),
  name: z.string(),
  status: z.string(),
})
export const dynamicToolItem = z.looseObject({
  tool: z.string(),
  status: z.string(),
  arguments: z.unknown(),
  contentItems: z
    .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
    .nullish(),
  success: z.boolean().nullish(),
})
export const webSearchItem = z.looseObject({ query: z.string() })
