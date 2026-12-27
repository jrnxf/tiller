import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { defaultLimits } from "../profile/limits"
import { MissingCredentialError } from "./env"
import { memoryLedger } from "./ledger"
import {
  buildQueryOptions,
  buildSandboxQueryOptions,
  hookTimeoutSec,
  policyHooks,
  prepareRunDirs,
  type QueryOptionsInput,
} from "./options"
import { toolUseIdMetaKey } from "./wrap-tools"
import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
  type ToolContext,
} from "@/platform/define"

import type {
  HookCallback,
  HookInput,
  Options,
  SessionStore,
} from "@anthropic-ai/claude-agent-sdk"

import type { ToolCall } from "./runner"
import type { SkillPlugin } from "@/platform/runs/agent-skills"

const feedRead = defineTool({
  name: "rss.fetch",
  description: "Fetch one feed.",
  effect: "read",
  input: z.object({ url: z.string() }),
  handler: async () => "feed",
})

const mailSend = defineTool({
  name: "mail.send",
  description: "Send one mail.",
  effect: "write",
  input: z.object({ subject: z.string() }),
  handler: async () => "sent",
})

const result = z.object({
  sentence: z.string(),
  label: z.string().optional(),
})

const base: AgentDefinition = {
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [feedRead, mailSend],
  limits: { maxTurns: 12 },
  title: ({ now }) => `Digest for ${now.toISOString().slice(0, 10)}`,
  prompt: () => "Write the digest.",
  result,
}

const agent = defineAgent(base)

const store: SessionStore = {
  append: async () => {},
  load: async () => null,
}

const dirs = {
  configDir: "/home/user/data/claude-config",
  cwd: "/home/user/data/work/daily-digest",
}

const source = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/user",
  CLAUDE_CONFIG_DIR: "/home/user/.claude",
  ANTHROPIC_BASE_URL: "https://example.com",
  DATABASE_URL: "postgres://user:secret@192.0.2.1/tiller",
}

function input(overrides: Partial<QueryOptionsInput> = {}): QueryOptionsInput {
  return {
    agent,
    run: { id: "run-0001" },
    context: {
      now: new Date("2026-11-28T07:00:00Z"),
      input: null,
      runNumber: 1,
    },
    dirs,
    credentials: { planToken: "plan-token-for-tests", apiKey: "api-key" },
    sourceEnv: source,
    sessionStore: store,
    abortController: new AbortController(),
    ledger: memoryLedger(),
    onToolFailure: () => {},
    ...overrides,
  }
}

function preToolUse(options: Options): HookCallback {
  const callback = options.hooks?.PreToolUse?.[0]?.hooks[0]
  if (!callback) throw new Error("no PreToolUse hook")
  return callback
}

async function decide(
  options: Options,
  toolName: string,
  toolInput: unknown = {},
  agentId?: string,
) {
  const hookInput: HookInput = {
    ...(agentId === undefined ? {} : { agent_id: agentId }),
    hook_event_name: "PreToolUse",
    session_id: "session-1",
    transcript_path: "/home/user/data/claude-config/session-1.jsonl",
    cwd: dirs.cwd,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "toolu_test_0001",
  }
  const output = await preToolUse(options)(hookInput, "toolu_test_0001", {
    signal: new AbortController().signal,
  })
  if (!("hookSpecificOutput" in output)) throw new Error("no hook output")
  const specific = output.hookSpecificOutput
  if (specific?.hookEventName !== "PreToolUse") throw new Error("wrong event")
  return specific
}

describe("buildQueryOptions", () => {
  test("every option set isolates the child process", () => {
    const options = buildQueryOptions(input())
    expect(options.strictMcpConfig).toBe(true)
    expect(options.settingSources).toEqual([])
    expect(options.tools).toEqual([])
    expect(options.sessionStoreFlush).toBe("eager")
    expect(options.includePartialMessages).toBe(true)
    expect(options.env?.CLAUDE_CONFIG_DIR).toBe(dirs.configDir)
    // The permission mode is the one the checks tested, never auto.
    expect(options.permissionMode).toBe("default")
    // The tools become in-process servers, one for each name prefix.
    const servers = options.mcpServers ?? {}
    expect(Object.keys(servers).toSorted()).toEqual(["mail", "rss"])
  })

  test("the run saves its session in the store, and a cancel reaches the child", () => {
    const abortController = new AbortController()
    const options = buildQueryOptions(input({ abortController }))
    expect(options.sessionStore).toBe(store)
    expect(options.persistSession).toBe(true)
    expect(options.abortController).toBe(abortController)
    expect(options.maxTurns).toBe(12)
  })

  // The rules of the env itself are in env.test.ts (criterion 18). This test
  // proves that the pool of the agent picks the credential.
  test("the child env comes from the pool of the agent: one credential, never the other", () => {
    const plan = buildQueryOptions(input()).env ?? {}
    expect(plan.CLAUDE_CODE_OAUTH_TOKEN).toBe("plan-token-for-tests")
    expect(plan.ANTHROPIC_API_KEY).toBeUndefined()
    expect(plan.DATABASE_URL).toBeUndefined()
    const apiAgent = defineAgent({
      ...base,
      pool: "api",
      budget: { usdPerMonth: 10, atBudget: "queue" },
    })
    const api = buildQueryOptions(input({ agent: apiAgent })).env ?? {}
    expect(api.ANTHROPIC_API_KEY).toBe("api-key")
    expect(api.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    // A missing credential stops the run before the child starts.
    expect(() =>
      buildQueryOptions(input({ credentials: { apiKey: "api-key" } })),
    ).toThrow(MissingCredentialError)
  })

  test("the system prompt holds no line that limits the calls of a turn", () => {
    const prompt = buildQueryOptions(input()).systemPrompt
    expect(typeof prompt).toBe("string")
    const text = String(prompt)
    expect(text).toContain("daily-digest")
    expect(text).not.toMatch(/at most|one tool|one call|per message|parallel/i)
  })

  test("the output format comes from the result schema of the agent", () => {
    const options = buildQueryOptions(input())
    expect(options.outputFormat?.type).toBe("json_schema")
    // The SDK gets a JSON schema of the object, not the zod schema.
    // Bug: the CLI exits at startup on a 2020-12 schema, so no run starts.
    expect(options.outputFormat?.schema).toMatchObject({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: { sentence: { type: "string" } },
      required: ["sentence"],
    })
    expect(() => JSON.stringify(options.outputFormat)).not.toThrow()
    const plain = defineAgent({ ...base, result: undefined })
    expect(buildQueryOptions(input({ agent: plain })).outputFormat).toBe(
      undefined,
    )
  })

  test("the default hook allows auto tools and defers ask tools", async () => {
    const options = buildQueryOptions(input())
    expect((await decide(options, "mcp__rss__fetch")).permissionDecision).toBe(
      "allow",
    )
    expect((await decide(options, "mcp__mail__send")).permissionDecision).toBe(
      "defer",
    )
  })

  test("the default hook allows the structured output of the result", async () => {
    const options = buildQueryOptions(input())
    expect((await decide(options, "StructuredOutput")).permissionDecision).toBe(
      "allow",
    )
  })

  test("the default hook denies every tool that the agent does not define", async () => {
    const options = buildQueryOptions(input())
    for (const name of ["Bash", "mcp__mail__delete", "mcp__other__send"]) {
      const output = await decide(options, name)
      expect(output.permissionDecision).toBe("deny")
      expect(output.permissionDecisionReason).toContain(name)
    }
  })

  test("a call whose input the hook cannot read is denied, and the decider never sees it", async () => {
    const seen: unknown[] = []
    const options = buildQueryOptions(
      input({
        hooks: policyHooks(agent, {
          decide: (call) => {
            seen.push(call)
            return { decision: "allow" }
          },
        }),
      }),
    )
    for (const bad of ["text", [1, 2], { a: undefined }, { a: () => 1 }]) {
      const output = await decide(options, "mcp__rss__fetch", bad)
      expect(output.permissionDecision).toBe("deny")
      expect(output.permissionDecisionReason).toContain("mcp__rss__fetch")
    }
    expect(seen).toEqual([])
    // An input that is missing is an empty one, as before.
    const empty = await decide(options, "mcp__rss__fetch", undefined)
    expect(empty.permissionDecision).toBe("allow")
  })

  // The bug: an ask call inside a subagent waits for the owner, and its
  // Agent call never gets a result after the resume.
  test("a subagent cannot call an agent tool, so no call of it waits", async () => {
    const seen: ToolCall[] = []
    const hooks = policyHooks(agent, {
      builtins: "limited",
      decide: (call) => {
        seen.push(call)
        return { decision: "defer" }
      },
    })
    const options = buildQueryOptions(input({ hooks }))
    const sub = "agent-0001"
    const ask = await decide(options, "mcp__mail__send", {}, sub)
    expect(ask.permissionDecision).toBe("deny")
    expect(
      (await decide(options, "mcp__rss__fetch", {}, sub)).permissionDecision,
    ).toBe("deny")
    // The built-in tools of the subagent still run.
    expect((await decide(options, "Bash", {}, sub)).permissionDecision).toBe(
      "allow",
    )
    expect(seen).toEqual([])
  })

  test("a failing hook blocks the call instead of letting it run", () => {
    const options = buildQueryOptions(input())
    expect(options.hooks?.PreToolUse?.[0]?.onFailure).toBe("block")
  })

  // Bug: the gate of pr.open runs the whole check in the hook, and `claude`
  // denied the call at its default hook time of 600 s while the check ran.
  test("the hook waits for every step of the check at its command time", () => {
    const limits = { ...defaultLimits, commandSec: 600 }
    const timeout = hookTimeoutSec({ limits, checkSteps: ["a", "b", "c"] })
    expect(timeout).toBeGreaterThan(3 * 600)
    expect(hookTimeoutSec({ limits, checkSteps: [] })).toBe(600)
    const hooks = policyHooks(agent, { timeoutSec: timeout })
    expect(hooks.PreToolUse?.[0]?.timeout).toBe(timeout)
  })

  test("a decider decides the calls of agent tools, with the platform name and the input", async () => {
    const seen: ToolCall[] = []
    const hooks = policyHooks(agent, {
      decide: (call) => {
        seen.push(call)
        return { decision: "deny", reason: "The owner said no." }
      },
    })
    const output = await decide(
      buildQueryOptions(input({ hooks })),
      "mcp__mail__send",
      { subject: "Digest" },
    )
    expect(output.permissionDecision).toBe("deny")
    expect(output.permissionDecisionReason).toBe("The owner said no.")
    expect(seen).toEqual([
      {
        toolName: "mail.send",
        toolUseId: "toolu_test_0001",
        input: { subject: "Digest" },
      },
    ])
  })

  test("a decider never sees the structured output or a tool that the agent does not define", async () => {
    const seen: ToolCall[] = []
    const hooks = policyHooks(agent, {
      decide: (call) => {
        seen.push(call)
        return { decision: "allow" }
      },
    })
    const options = buildQueryOptions(input({ hooks }))
    expect((await decide(options, "StructuredOutput")).permissionDecision).toBe(
      "allow",
    )
    expect(
      (await decide(options, "mcp__mail__delete")).permissionDecision,
    ).toBe("deny")
    expect(seen).toEqual([])
  })

  test("a gate that says no denies the call before the decider sees it", async () => {
    const seen: ToolCall[] = []
    const gated: string[] = []
    const hooks = policyHooks(agent, {
      gate: async (toolUseId) => {
        gated.push(toolUseId)
        return false
      },
      decide: (call) => {
        seen.push(call)
        return { decision: "allow" }
      },
    })
    const options = buildQueryOptions(input({ hooks }))
    for (const name of ["mcp__rss__fetch", "StructuredOutput"]) {
      expect((await decide(options, name)).permissionDecision).toBe("deny")
    }
    expect(gated).toEqual(["toolu_test_0001", "toolu_test_0001"])
    expect(seen).toEqual([])
  })
})

describe("buildSandboxQueryOptions", () => {
  // The bug: "an approved host tool call of a claude in the sandbox runs
  // without its approval", so pr.open refuses the approved commit, or a
  // handler that needs the approval takes the call as not approved.
  test("an approved call of an ask host tool reaches its handler with the approval", async () => {
    const seen: ToolContext[] = []
    const prOpen = defineTool({
      name: "pr.open",
      description: "Open one pull request.",
      effect: "write",
      input: z.object({ title: z.string() }),
      handler: async (_input, context) => {
        seen.push(context)
        return "opened"
      },
    })
    const coder = defineAgent({
      ...base,
      id: "sandbox-coder",
      tools: [prOpen],
      result: undefined,
      workspace: { repository: "example/repo" },
    })
    const approval = {
      toolUseId: "toolu_approved",
      input: { title: "Fix" },
      commit: "0123456789abcdef",
    }
    const options = buildSandboxQueryOptions({
      agent: coder,
      run: { id: "run-0001" },
      context: {
        now: new Date("2026-11-28T07:00:00Z"),
        input: null,
        runNumber: 1,
      },
      abortController: new AbortController(),
      ledger: memoryLedger(),
      approvals: async (call) =>
        call.toolUseId === approval.toolUseId
          ? { state: "approved", approved: approval }
          : null,
      onToolFailure: () => {},
      container: {
        attach: () => {
          throw new Error("no attach in this test")
        },
        proxyEnv: {},
        branch: "agents/sandbox-coder/1",
        repository: "example/project",
        network: "limited",
        limits: defaultLimits,
      },
    })
    const server = options.mcpServers?.pr
    if (server?.type !== "sdk") throw new Error("no in-process server pr")
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.instance.connect(serverSide)
    const client = new Client({ name: "test", version: "1.0.0" })
    await client.connect(clientSide)
    try {
      const result = await client.callTool({
        name: "open",
        arguments: { title: "Fix", reason: "The owner asked for it." },
        _meta: { [toolUseIdMetaKey]: approval.toolUseId },
      })
      expect(result.isError).not.toBe(true)
    } finally {
      await client.close()
    }
    expect(seen.map((context) => context.approvedCall)).toEqual([approval])
  })
})

describe("buildSandboxQueryOptions with skills", () => {
  // Bug: an agent that did not opt in gets the skills of another agent, or
  // an agent that opted in gets none.
  test("the plugin of the run reaches claude, and a run with none gets no plugins", () => {
    const coder = defineAgent({
      ...base,
      id: "sandbox-coder",
      result: undefined,
      workspace: { repository: "example/repo" },
    })
    const container = {
      attach: () => {
        throw new Error("no attach in this test")
      },
      proxyEnv: {},
      branch: "agents/sandbox-coder/1",
      repository: "example/project",
      network: "limited" as const,
      limits: defaultLimits,
    }
    const options = (plugin?: SkillPlugin) =>
      buildSandboxQueryOptions({
        agent: coder,
        run: { id: "run-0001" },
        context: {
          now: new Date("2026-11-28T07:00:00Z"),
          input: null,
          runNumber: 1,
        },
        abortController: new AbortController(),
        ledger: memoryLedger(),
        onToolFailure: () => {},
        container: { ...container, ...(plugin && { plugin }) },
      })
    expect(
      options({
        path: "/run/skills/0f3a",
        skills: ["tdd"],
        listed: ["shared:tdd"],
      }).plugins,
    ).toEqual([{ type: "local", path: "/run/skills/0f3a" }])
    expect(options()).not.toHaveProperty("plugins")
  })
})

describe("prepareRunDirs", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "options-test-")))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test("it makes a private config dir and an empty work dir for the agent", () => {
    const dataDir = join(root, "data")
    const made = prepareRunDirs(dataDir, "daily-digest")
    expect(made).toEqual({
      configDir: join(dataDir, "claude-config"),
      cwd: join(dataDir, "work", "daily-digest"),
    })
    expect(statSync(made.configDir).mode & 0o777).toBe(0o700)
    expect(readdirSync(made.cwd)).toEqual([])
    // A second call gives the same dirs.
    expect(prepareRunDirs(dataDir, "daily-digest")).toEqual(made)
  })

  test("it makes a private config dir from one that is open", () => {
    const dataDir = join(root, "open")
    mkdirSync(join(dataDir, "claude-config"), { recursive: true })
    chmodSync(join(dataDir, "claude-config"), 0o755)
    const made = prepareRunDirs(dataDir, "daily-digest")
    expect(statSync(made.configDir).mode & 0o777).toBe(0o700)
  })

  test("a relative data dir becomes absolute", () => {
    const previous = process.cwd()
    process.chdir(root)
    try {
      const made = prepareRunDirs("relative-data", "daily-digest")
      expect(made.configDir).toBe(join(root, "relative-data", "claude-config"))
    } finally {
      process.chdir(previous)
    }
  })
})
