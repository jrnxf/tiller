import { attachmentsCan } from "../attachments/limits"
import { claudeModes } from "../drivers/claude/choices"
import {
  claudeDefault,
  claudeModelChoices,
} from "../drivers/claude/default-model"
import { findOwnerTool, refusedReason } from "../system/tools"
import { codexForSettings, codexModes, codexProvider } from "./codex"
import { statusOf, type AgentFacts, type Recheck } from "./recheck"

import type { ProviderInfo } from "@jrnxf/tiller/chat/protocol"

import type { DriverModes } from "../queue/types"
import type { AcpAgents } from "./acp"

/** The same ranks for the caller and target of thread.send, even when
 * both providers call a different mode "auto". */
export function providerModes(
  provider: string,
  fallback: DriverModes,
): DriverModes {
  if (provider === "claude") return claudeModes
  if (provider === "codex") return codexModes
  return fallback
}

/** The packaged runner carries its own Claude Code (`runner/main.ts`). */
function embedsClaude(): boolean {
  return Bun.embeddedFiles.some(
    (file) => (file as Blob & { name?: string }).name === "claude.zst",
  )
}

/**
 * Claude is ready when the runner carries its own CLI, or finds `claude` on
 * its PATH (checked on each read). Only the CLI knows its sign-in. The fake
 * driver of a test plays Claude with no CLI, so it is ready on each machine.
 */
export function claudeProvider(noSandbox: string | null = null): ProviderInfo {
  const ready =
    Boolean(process.env.TILLER_RUNNER_FAKE_SCRIPT) ||
    embedsClaude() ||
    findOwnerTool("claude") !== null
  return {
    id: "claude",
    kind: "claude",
    label: "Claude",
    ready,
    ...(ready
      ? {}
      : {
          reason:
            "Install Claude Code, then run `claude` in a terminal to sign in.",
          notReady: "not_installed" as const,
        }),
    ...(noSandbox === null ? {} : { noSandbox }),
    attachments: attachmentsCan,
    // The default row names the model of a thread with no folder. A folder can
    // have another one (`defaults` of its row in `/v1/repositories`).
    models: claudeModelChoices(claudeDefault(null)),
    defaultModel: "",
    modes: [...claudeModes.modes],
    defaultMode: claudeModes.default,
  }
}

/** Claude, Codex, then the ACP agents of the owner (spec 5.10). */
export async function providers(
  agents?: AcpAgents,
  noSandbox: string | null = null,
): Promise<ProviderInfo[]> {
  const [codex, acp] = await Promise.all([
    codexProvider(),
    agents?.providers() ?? [],
  ])
  return [claudeProvider(noSandbox), codex.provider, ...acp]
}

/** The checks of the version and the sign-in of Claude Code. */
export type ClaudeChecks = Recheck<AgentFacts>

/**
 * The providers with the `status` of each one, for Settings (spec 5.7). It
 * answers at once: a check that is due starts, and a later read has its
 * result. `claude` is null for a fake runner, which has no Claude Code.
 */
export function providersForSettings(
  agents: AcpAgents,
  noSandbox: string | null,
  claude: ClaudeChecks | null,
): ProviderInfo[] {
  const provider = claudeProvider(noSandbox)
  let status: ProviderInfo["status"] = { checked: true, checking: false }
  if (!provider.ready) {
    const refused = Bun.which("claude", { PATH: process.env.PATH ?? "" })
    status.problem =
      refused === null ? "Not installed." : refusedReason("`claude`")
  } else if (claude !== null) {
    const checking = claude.poke()
    const last = claude.last()
    status = statusOf(last, last?.result ?? {}, checking, Date.now())
  }
  return [{ ...provider, status }, codexForSettings(), ...agents.forSettings()]
}
