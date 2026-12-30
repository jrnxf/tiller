import { z } from "zod"

import { capabilitiesSchema } from "./schema"

/**
 * What the last check of an agent found, for its row in Settings (more
 * drivers spec 5.7). It holds no account name, email or plan.
 */
const agentStatusSchema = z.looseObject({
  /** False until a check of the last minutes ended: the row has no facts. */
  checked: z.boolean(),
  /** True while a check runs. A client then reads the list again. */
  checking: z.boolean(),
  version: z.string().optional(),
  /** Unset when the agent has no way to say it. */
  signedIn: z.boolean().optional(),
  /** What is wrong, in one short line. Unset when the agent works. */
  problem: z.string().optional(),
  /** The command that fixes the problem. Unset when the runner knows none. */
  command: z.string().optional(),
  /** The command only shows the cause of the problem. */
  toSee: z.boolean().optional(),
})

export type AgentStatus = z.infer<typeof agentStatusSchema>

/** One entry of GET /v1/providers (more drivers, section 5.7). */
export const providerInfoSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["claude", "codex", "acp"]),
  ready: z.boolean(),
  reason: z.string().optional(),
  /**
   * Why the provider is not ready, for a client that acts on it: the CLI is
   * not installed, is signed out, is too old, or did not respond. A runner
   * before this field leaves it out. Any other value (a newer reason, null,
   * a number) reads as undefined, so the list still parses in an older app.
   */
  notReady: z
    .enum(["not_installed", "signed_out", "outdated", "unresponsive"])
    .optional()
    .catch(undefined),
  /**
   * True while the runner checks an ACP agent that has no result yet
   * (spec 5.10). Such a provider is not ready. A client reads the list
   * again until no provider is `checking`.
   */
  checking: z.boolean().optional(),
  /** Only in the answer to `GET /v1/providers?status=1`, for Settings. */
  status: agentStatusSchema.optional().catch(undefined),
  /**
   * Why this provider starts no thread with no folder: its sandbox cannot
   * start on the host (no-folder threads spec 4.4). Unset when it can, and
   * from a runner before this field.
   */
  noSandbox: z.string().optional().catch(undefined),
  /**
   * The files that a thread of this provider takes, as `can.attachments` of
   * its state, for a composer that has no thread yet. Unset from a runner
   * before this field, and any other value reads as undefined.
   */
  attachments: capabilitiesSchema.shape.attachments.optional().catch(undefined),
  models: z.array(
    z.looseObject({
      value: z.string(),
      label: z.string(),
      efforts: z.array(z.string()),
      defaultEffort: z.string().optional(),
    }),
  ),
  defaultModel: z.string(),
  modes: z.array(
    z.looseObject({
      value: z.string(),
      label: z.string(),
      /** What the mode does. Unset from a runner before this field. */
      line: z.string().optional().catch(undefined),
    }),
  ),
  defaultMode: z.string(),
  /**
   * The command of an ACP agent that the owner added (spec 5.10), for the
   * Settings screen. `env` holds only the names of its variables: no
   * answer of the runner gives a value back.
   */
  agent: z
    .looseObject({
      command: z.string(),
      args: z.array(z.string()),
      env: z.array(z.string()),
    })
    .optional(),
})

export type ProviderInfo = z.infer<typeof providerInfoSchema>
