// The settings of the runner itself (desktop shell spec 5.14, its issue 10,
// and tools for threads spec 5.11): auto-fix, the keep-awake, "Resume a cut
// turn after a restart", and its override for each repository. The owner
// answered that they live on the runner, behind `GET` and `PATCH
// /v1/settings`. A runner that gives the path reads its fields from it, and
// "Needs a newer runner" shows only for a field that its answer leaves out.
// An older runner answers 404, and every field reads "Needs a newer runner".
import {
  runnerSettingsSchema,
  type RunnerSettings,
  type RunnerSettingsPatch,
} from "../protocol"

/** The defaults of the runner specs: on power only, and resume on. */
export const DEFAULT_RUNNER_SETTINGS = {
  autoFix: false,
  keepAwake: "power",
  resumeCutTurn: true,
  paused: false,
  settleAfterDays: 7,
  settleOnPullRequestEnd: true,
  keepOpenPullRequests: false,
  pairedDevicesAddFolders: false,
  repositories: {},
} as const satisfies Required<RunnerSettings>

/**
 * The settings after a patch, as the runner applies it: a field that the
 * patch leaves out keeps its value, and `repositories` merges by repository,
 * where a null `resumeCutTurn` removes the override (RFC 7396).
 */
export function applySettingsPatch(
  settings: Required<RunnerSettings>,
  patch: RunnerSettingsPatch,
): Required<RunnerSettings> {
  const repositories: Record<string, { resumeCutTurn?: boolean }> = {
    ...settings.repositories,
  }
  for (const [name, own] of Object.entries(patch.repositories ?? {})) {
    if (own.resumeCutTurn === null) delete repositories[name]
    else if (own.resumeCutTurn !== undefined) {
      repositories[name] = { resumeCutTurn: own.resumeCutTurn }
    }
  }
  return {
    autoFix: patch.autoFix ?? settings.autoFix,
    keepAwake: patch.keepAwake ?? settings.keepAwake,
    resumeCutTurn: patch.resumeCutTurn ?? settings.resumeCutTurn,
    paused: patch.paused ?? settings.paused,
    // Null is a value here: off.
    settleAfterDays:
      patch.settleAfterDays === undefined
        ? settings.settleAfterDays
        : patch.settleAfterDays,
    settleOnPullRequestEnd:
      patch.settleOnPullRequestEnd ?? settings.settleOnPullRequestEnd,
    keepOpenPullRequests:
      patch.keepOpenPullRequests ?? settings.keepOpenPullRequests,
    pairedDevicesAddFolders:
      patch.pairedDevicesAddFolders ?? settings.pairedDevicesAddFolders,
    repositories,
  }
}

/** Sends one request to the runner, with the `Protocol-Version` header. */
export type RunnerRequest = (
  path: string,
  init?: RequestInit,
) => Promise<Response>

/** The settings that the runner keeps behind its settings path. */
export type RunnerSettingsPath = {
  /** The settings. Null: the runner has no settings path. */
  read(): Promise<RunnerSettings | null>
  /** Writes a part of the settings, and gives the settings after it. */
  write(patch: RunnerSettingsPatch): Promise<RunnerSettings>
}

/** The settings path of a runner, over its requests. */
export function runnerSettingsPath(send: RunnerRequest): RunnerSettingsPath {
  return {
    async read() {
      const response = await send("/v1/settings")
      if (response.status === 404) return null
      if (!response.ok) {
        throw new Error(`The runner answered ${response.status}.`)
      }
      return runnerSettingsSchema.parse(await response.json())
    },
    async write(patch) {
      const response = await send("/v1/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      })
      if (!response.ok) {
        throw new Error(`The runner answered ${response.status}.`)
      }
      return runnerSettingsSchema.parse(await response.json())
    },
  }
}

/** A window with no runner: no settings path. */
export const noRunnerSettingsPath: RunnerSettingsPath = {
  read: () => Promise.resolve(null),
  write: () => Promise.reject(new Error("The runner has no settings path.")),
}
