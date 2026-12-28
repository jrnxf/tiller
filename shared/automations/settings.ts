// The settings of automations (automations spec 5.10), from what the owner
// changed of them.
import {
  defaultModeOf,
  rankedProviders,
  type AutomationResult,
  type AutomationSettings,
} from "@jrnxf/tiller/chat/protocol"

import { defaultLimits, type AutomationLimits } from "./limits"

/** What the owner changed. A null is not set. */
export type ChangedSettings = {
  [name in keyof AutomationLimits]: number | null
} & {
  result: AutomationResult | null
  quiet: boolean | null
  modes: Record<string, string>
}

/** The settings of the owner, with the default of each one not set. */
export function settingsOf(
  changed: ChangedSettings | undefined,
): AutomationSettings {
  return {
    limits: {
      minGapMs: changed?.minGapMs ?? defaultLimits.minGapMs,
      runsPerDay: changed?.runsPerDay ?? defaultLimits.runsPerDay,
      active: changed?.active ?? defaultLimits.active,
    },
    defaults: {
      result: changed?.result ?? "fresh_session",
      quiet: changed?.quiet ?? true,
    },
    modes: {
      ...Object.fromEntries(
        rankedProviders.map((provider) => [provider, defaultModeOf(provider)]),
      ),
      ...changed?.modes,
    },
  }
}

/** The modes after a patch. A null goes back to the default. */
export function patchedModes(
  before: Readonly<Record<string, string>>,
  patch: Readonly<Record<string, string | null>> = {},
): Record<string, string> {
  const modes = new Map(Object.entries(before))
  for (const [provider, mode] of Object.entries(patch)) {
    if (mode === null) modes.delete(provider)
    else modes.set(provider, mode)
  }
  return Object.fromEntries(modes)
}
