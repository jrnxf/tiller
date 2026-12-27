// The mode rule of automations (automations spec 5.9): no automation runs in
// a wider permission mode than the default mode of the owner.

import {
  defaultModeOf,
  isWiderMode,
  rankedModesOf,
  type AutomationSettings,
  type ModeOfProvider,
} from "@jrnxf/tiller/chat/protocol"

import { AutomationError } from "./limits"

/** The default mode of the owner for a provider. */
export function ownerModeOf(
  settings: Pick<AutomationSettings, "modes">,
  provider: string,
): string {
  const own = Object.hasOwn(settings.modes, provider)
    ? settings.modes[provider]
    : undefined
  return own ?? defaultModeOf(provider)
}

/** Refuses a mode that the provider does not have. */
export function checkKnownMode({ provider, mode }: ModeOfProvider): void {
  const modes = rankedModesOf(provider)
  if (modes === null || modes.includes(mode)) return
  throw new AutomationError(
    "invalid",
    `"${mode}" is not a permission mode of ${provider}. Its modes are ${modes.join(", ")}.`,
  )
}

/**
 * Refuses a mode that is wider than the default mode of the owner, or than
 * the mode of the thread that asks. The default can change after a save, so
 * the start of a run checks it again.
 */
export function checkAutomationMode(
  target: ModeOfProvider,
  settings: Pick<AutomationSettings, "modes">,
  thread: ModeOfProvider | null = null,
): void {
  checkKnownMode(target)
  const mode = ownerModeOf(settings, target.provider)
  if (isWiderMode(target, { provider: target.provider, mode })) {
    // An agent whose modes have no rank has no narrower one to choose.
    if (rankedModesOf(target.provider) === null) {
      throw new AutomationError(
        "mode_too_wide",
        mode === ""
          ? `${target.provider} runs only in its own default mode, because tiller does not know how far the mode "${target.mode}" reaches.`
          : `${target.provider} runs only in your default mode "${mode}", because tiller does not know how far the mode "${target.mode}" reaches.`,
      )
    }
    throw new AutomationError(
      "mode_too_wide",
      `The mode "${target.mode}" is wider than your default mode "${mode}". Choose "${mode}" or a narrower one.`,
    )
  }
  if (thread !== null && isWiderMode(target, thread)) {
    throw new AutomationError(
      "mode_too_wide",
      `The mode "${target.mode}" is wider than the mode "${thread.mode}" of this thread. Choose a mode that is not wider.`,
    )
  }
}
