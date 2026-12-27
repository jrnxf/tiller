// The settings of automations (automations spec 5.10) for the settings
// dialog: the read, the save, and the automations that a limit now breaks.
import {
  type Automation,
  type AutomationSettings,
  type AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"
import { paceOf } from "@platform/automations/limits"
import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import { isTooWide } from "./automation-form"
import { activeCount } from "./automation-rows"
import {
  actProblem,
  automationSettingsQuery,
  automationsQuery,
  patchAutomationSettings,
} from "./automations"
import { keys } from "./keys"
import { refresh } from "./refresh"

const SAVE = ["automation-settings", "save"] as const

function patched(
  settings: AutomationSettings,
  { limits, defaults, modes }: AutomationSettingsPatch,
): AutomationSettings {
  // A null goes back to a default that only the service knows.
  const named = Object.entries(modes ?? {}).flatMap(([provider, mode]) =>
    mode === null ? [] : [[provider, mode] as const],
  )
  return {
    ...settings,
    limits: { ...settings.limits, ...limits },
    defaults: { ...settings.defaults, ...defaults },
    modes: { ...settings.modes, ...Object.fromEntries(named) },
  }
}

export type AutomationSettingsView = {
  /**
   * The settings with each change that the hub has not answered yet. They
   * wait for the list, so no notice of it moves a control that is in use.
   */
  settings: AutomationSettings | undefined
  /** Null in a shell with no hub. Undefined until the list comes. */
  automations: readonly Automation[] | null | undefined
  /**
   * Why the first read of the settings failed, in words, or null. It stays
   * during a retry, so the line does not swap for a skeleton and back.
   */
  failed: string | null
  retry: () => void
  change: (patch: AutomationSettingsPatch) => void
}

export function useAutomationSettings(
  /** A change did not save. It also comes after the dialog closed. */
  onFailed: (words: string) => void,
): AutomationSettingsView {
  const client = useQueryClient()
  const list = useQuery(automationsQuery())
  const automations = list.data
  const { data, error, refetch } = useQuery({
    ...automationSettingsQuery,
    enabled: automations !== null,
  })
  // A retry clears the error of the query.
  const [lastError, setLastError] = React.useState<Error | null>(null)
  if (error !== null && error !== lastError) setLastError(error)
  const failure = error ?? lastError
  const waiting = useMutationState({
    filters: { mutationKey: SAVE, status: "pending" },
    select: ({ state }) => state.variables as AutomationSettingsPatch,
  })
  const { mutate } = useMutation({
    mutationKey: SAVE,
    // One after the other, so the last pick of the owner is the last write.
    scope: { id: SAVE.join("/") },
    // The hub can be on this machine, so a device with no network tries too.
    networkMode: "always",
    mutationFn: patchAutomationSettings,
    onSuccess: async (settings) => {
      // A read that left before the write must not land after it.
      await client.cancelQueries({ queryKey: keys.automationSettings })
      client.setQueryData(keys.automationSettings, settings)
    },
    onError: (error) => onFailed(actProblem(error)),
    // The shell gets no frame of the change.
    onSettled: () => {
      void refresh(client, keys.automations)
    },
  })
  return {
    settings:
      data === undefined ||
      (automations === undefined && list.errorUpdatedAt === 0)
        ? undefined
        : waiting.reduce(patched, data),
    automations,
    failed: data === undefined && failure !== null ? actProblem(failure) : null,
    retry: () => void refetch(),
    change: mutate,
  }
}

/** The active automations that the settings of now do not fit. */
export type BrokenLimits = {
  /** Their due times are closer than the limit. They keep them. */
  tooClose: Automation[]
  /** They have more due times in a day than the limit. The rest is skipped. */
  tooMany: Automation[]
  /** How many are active over the limit. They all go on. */
  over: number
  /** Their mode is wider than the default of the owner. Each run fails. */
  tooWide: Automation[]
}

/**
 * What a lower limit leaves behind. The service refuses a new rule that
 * breaks a limit, and it changes no automation that is there
 * (`platform/triggers/automation.ts`). An event has no due times, so no one
 * knows whether it breaks the limit of a day.
 */
export function brokenLimits(
  automations: readonly Automation[],
  settings: AutomationSettings,
  now: number,
): BrokenLimits {
  const { limits } = settings
  const runs = automations.filter(
    ({ kind, state }) => kind === "run" && state === "active",
  )
  const paced = runs.flatMap((automation) => {
    const pace = paceOf(automation.trigger, new Date(now))
    return pace === null ? [] : [{ automation, pace }]
  })
  return {
    tooClose: paced
      .filter(({ pace }) => pace.gapMs < limits.minGapMs)
      .map(({ automation }) => automation),
    // One with a lower cap of its own skips the same due times as before.
    tooMany: paced
      .filter(
        ({ automation: { dailyCap }, pace }) =>
          Math.min(pace.perDay, dailyCap ?? Infinity) > limits.runsPerDay,
      )
      .map(({ automation }) => automation),
    over: Math.max(0, activeCount(runs) - limits.active),
    tooWide: runs.filter(
      ({ provider, permissionMode }) =>
        provider !== null &&
        permissionMode !== null &&
        isTooWide(provider, permissionMode, settings),
    ),
  }
}
