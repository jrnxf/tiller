// The ACP agents of the owner (more drivers issue 11, spec 5.10): the form of
// Settings → Providers sends `acp_agent.add` and `acp_agent.remove` to
// `POST /v1/commands` of the runner, and reads each agent with its state from
// `GET /v1/providers?status=1`. The runner never gives back the values of the
// environment of an agent: only their names.
import {
  MAX_AGENT_ENV,
  receiptSchema,
  type ProviderInfo,
  type Receipt,
  type RunnerCommand,
} from "../protocol"
import { readProviders } from "./providers"

import type { RunnerRequest } from "./runner-settings"

/** What the owner types in the form. */
export type AcpAgentDraft = {
  name: string
  command: string
  /** One argument for each line. */
  args: string
  /** One `NAME=value` for each line. */
  env: string
}

/** The draft as the add command takes it, or the first fault of a field. */
export type AcpAgentParse =
  | {
      ok: true
      value: {
        name: string
        command: string
        args: string[]
        env: Record<string, string>
      }
    }
  | { ok: false; field: keyof AcpAgentDraft; message: string }

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
}

/**
 * Reads the draft of the form. A value can hold `=`: only the first one
 * splits the name from the value.
 */
export function parseAcpAgentDraft(draft: AcpAgentDraft): AcpAgentParse {
  const name = draft.name.trim()
  if (name === "") return { ok: false, field: "name", message: "Give a name." }
  const command = draft.command.trim()
  if (command === "") {
    return { ok: false, field: "command", message: "Give the command." }
  }
  const env: Record<string, string> = {}
  for (const line of lines(draft.env)) {
    const at = line.indexOf("=")
    const key = at === -1 ? line : line.slice(0, at).trim()
    if (at === -1 || !ENV_NAME.test(key)) {
      return {
        ok: false,
        field: "env",
        message: "Write each variable as NAME=value, one for each line.",
      }
    }
    env[key] = line.slice(at + 1)
  }
  if (Object.keys(env).length > MAX_AGENT_ENV) {
    return {
      ok: false,
      field: "env",
      message: `An agent takes at most ${MAX_AGENT_ENV} variables.`,
    }
  }
  return { ok: true, value: { name, command, args: lines(draft.args), env } }
}

/** The agents of a runner, over its requests. */
export type AcpAgentsPath = {
  /** Each provider with its `status`, for Settings. The signal ends the read. */
  list(signal?: AbortSignal): Promise<ProviderInfo[]>
  /** Sends one runner command, and gives its receipt. */
  send(command: RunnerCommand): Promise<Receipt>
}

export function acpAgentsPath(send: RunnerRequest): AcpAgentsPath {
  return {
    list: (signal) =>
      readProviders((path) => send(path, { signal }), "/v1/providers?status=1"),
    async send(command) {
      const response = await send("/v1/commands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(command),
      })
      if (response.status === 404) {
        throw new Error("This runner cannot add agents. Update the app.")
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: unknown
        } | null
        throw new Error(
          typeof body?.message === "string"
            ? body.message
            : `The runner answered ${response.status}.`,
        )
      }
      return receiptSchema.parse(await response.json())
    },
  }
}

/** A window with no runner: no agents. */
export const noAcpAgentsPath: AcpAgentsPath = {
  list: () => Promise.resolve([]),
  send: () => Promise.reject(new Error("This window reads no runner.")),
}
