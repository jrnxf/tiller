// The ACP agents of the fake runner (more drivers issue 11): `POST
// /v1/commands` takes `acp_agent.add` and `acp_agent.remove`, as
// `runner/server/runner-commands.ts` does, and `GET /v1/providers` lists each
// agent. The fake starts no process: each agent shows as `checking` for a
// moment, as a real check does, then is ready, except one whose command is
// `false`, which fails as a command that exits at once.
import {
  REFUSAL,
  canonical,
  refuseUnknownRunnerCommand,
  runnerCommandSchema,
  type ProviderInfo,
  type Receipt,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

import type { FakeStore } from "./store"

type FakeAgents = {
  list: ProviderInfo[]
  /** The time at which the check of each agent ends. */
  checkEnds: Map<string, number>
  receipts: Map<string, { body: string; receipt: Receipt }>
}

/** How long the fake check of an agent takes. */
const CHECK_MS = 1500

const held = new WeakMap<FakeStore, FakeAgents>()

function agentsOf(store: FakeStore): FakeAgents {
  const made = held.get(store) ?? {
    list: [],
    checkEnds: new Map(),
    receipts: new Map(),
  }
  held.set(store, made)
  return made
}

/** The providers of the agents of the fake runner, with their `status`. */
export function fakeAcpProviders(store: FakeStore): ProviderInfo[] {
  const agents = agentsOf(store)
  const now = Date.now()
  return agents.list.map((agent) => {
    if (now >= (agents.checkEnds.get(agent.id) ?? 0)) {
      return {
        ...agent,
        status: {
          checked: true,
          checking: false,
          ...(agent.ready ? { version: "1.4.0" } : { problem: agent.reason }),
        },
      }
    }
    const { reason: _, ...rest } = agent
    return {
      ...rest,
      status: { checked: false, checking: true },
      ready: false,
      checking: true,
      reason: "The runner is checking this agent.",
    }
  })
}

async function command(request: Request, store: FakeStore): Promise<Response> {
  const body: unknown = await request.json().catch(() => null)
  const unknown = refuseUnknownRunnerCommand(body)
  if (unknown !== null) return Response.json(unknown)
  const parsed = runnerCommandSchema.safeParse(body)
  if (!parsed.success) {
    return problem(400, "command_invalid", "The body is not a runner command.")
  }
  const sent = parsed.data
  const agents = agentsOf(store)
  const kept = agents.receipts.get(sent.id)
  if (kept !== undefined) {
    return Response.json(
      kept.body === canonical(sent)
        ? kept.receipt
        : {
            command: sent.id,
            state: "refused",
            reason: {
              code: REFUSAL.idReused,
              message: "This command id was sent before with another body.",
            },
          },
    )
  }
  let receipt: Receipt = { command: sent.id, state: "accepted" }
  if (sent.type === "acp_agent.remove") {
    const before = agents.list.length
    agents.list = agents.list.filter((agent) => agent.id !== sent.agent)
    if (agents.list.length === before) {
      receipt = {
        command: sent.id,
        state: "refused",
        reason: {
          code: REFUSAL.agentUnknown,
          message: "This runner has no such agent.",
        },
      }
    }
  } else {
    const fails = sent.command === "false"
    agents.checkEnds.set(sent.id, Date.now() + CHECK_MS)
    agents.list.push({
      id: sent.id,
      label: sent.name,
      kind: "acp",
      ready: !fails,
      ...(fails
        ? {
            reason: `${sent.name} exited before it answered. Run \`${sent.command}\` in a terminal to see why.`,
          }
        : {}),
      models: [{ value: "", label: "Default", efforts: [] }],
      defaultModel: "",
      attachments: false,
      modes: [{ value: "", label: "Default" }],
      defaultMode: "",
      agent: {
        command: sent.command,
        args: sent.args ?? [],
        env: Object.keys(sent.env ?? {}),
      },
    })
  }
  agents.receipts.set(sent.id, { body: canonical(sent), receipt })
  return Response.json(receipt)
}

export const acpAgentsModule: FakeModule = {
  name: "acp-agents",
  handle(request, url, store) {
    if (url.pathname !== "/v1/commands" || request.method !== "POST") {
      return null
    }
    return command(request, store)
  },
}
