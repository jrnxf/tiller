// The rank of each permission mode, and the default mode of a provider. The
// runner checks a tool call with them (tools for threads spec, rule 5), and
// a save of an automation (automations spec 5.9). The app
// shows which modes a save would refuse.

/**
 * One scale for each provider, from the narrowest. It keeps the six ranks of
 * Claude, with the distinction between automatic decisions and automatic
 * edits, and puts Codex Default (no prompt, but a sandbox with no network)
 * between Accept edits and Auto.
 */
const access = {
  readOnly: 0,
  preapproved: 1,
  ask: 2,
  edits: 3,
  sandboxed: 4,
  auto: 5,
  full: 6,
} as const

/**
 * The modes of Claude. `dontAsk` runs only what is pre-approved ("deny if not
 * pre-approved", sdk.d.ts), so it is narrower than `default`. The
 * owner picked this order.
 */
export const claudeModeRanks = {
  plan: access.readOnly,
  dontAsk: access.preapproved,
  default: access.ask,
  acceptEdits: access.edits,
  auto: access.auto,
  bypassPermissions: access.full,
} as const

export const codexModeRanks = {
  "read-only": access.readOnly,
  auto: access.sandboxed,
  "full-access": access.full,
} as const

/**
 * The names of the modes of Claude, in the order of the pick: the mode
 * selector of Claude desktop names five of them. No source names `dontAsk`.
 */
export const claudeModeNames = {
  default: "Ask",
  acceptEdits: "Accept edits",
  plan: "Plan",
  auto: "Auto",
  dontAsk: "Don't ask",
  bypassPermissions: "Bypass permissions",
} as const

/** The names of the modes of Codex, in the order of the pick. */
export const codexModeNames = {
  "read-only": "Read only",
  auto: "Auto",
  "full-access": "Full access",
} as const

type ProviderModes = {
  /** The mode of a thread that names none. */
  default: string
  ranks: Readonly<Record<string, number>>
}

const byProvider: ReadonlyMap<string, ProviderModes> = new Map([
  ["claude", { default: "auto", ranks: claudeModeRanks }],
  ["codex", { default: "auto", ranks: codexModeRanks }],
])

/** The providers whose modes have ranks. An ACP agent is none of them. */
export const rankedProviders: readonly string[] = [...byProvider.keys()]

/** The mode that a provider starts in. "" for an ACP agent: it decides. */
export function defaultModeOf(provider: string): string {
  return byProvider.get(provider)?.default ?? ""
}

/** The modes of a provider that have a rank, or null for an ACP agent. */
export function rankedModesOf(provider: string): string[] | null {
  const modes = byProvider.get(provider)
  return modes === undefined ? null : Object.keys(modes.ranks)
}

/** A permission mode of a provider. Two providers can share the name. */
export type ModeOfProvider = { provider: string; mode: string }

function rankOf({ provider, mode }: ModeOfProvider): number | null {
  const ranks = byProvider.get(provider)?.ranks
  if (ranks === undefined || !Object.hasOwn(ranks, mode)) return null
  return ranks[mode] ?? null
}

/**
 * True when a mode reaches further than a limit. A mode with no rank counts
 * as the widest, and a limit with no rank as the narrowest, so an unknown
 * reach is refused. The mode of the limit itself always fits.
 */
export function isWiderMode(
  target: ModeOfProvider,
  limit: ModeOfProvider,
): boolean {
  if (target.provider === limit.provider && target.mode === limit.mode) {
    return false
  }
  return (rankOf(target) ?? Number.POSITIVE_INFINITY) > (rankOf(limit) ?? 0)
}
