// The settings port of the app (desktop shell spec 5.14, its issue 10):
// where a new thread runs, and for each repository where its new threads run
// and its default mode. The new thread page reads it for the defaults of its
// chips (thread screens issue 06 items 4 and 6), and the settings screens
// write it. Until desktop shell issue 10 lands, the app gives a store in
// `localStorage`, and tests give one in memory.
import { z } from "zod"

import type { ProviderInfo } from "../protocol"
import type { StoragePort } from "./threads"

/** The runner that owns a new thread. */
export type RunsOn = "mac" | "host"

export type RepositorySettings = {
  /** "New threads run on". Unset: use "Where a new thread runs". */
  runsOn?: RunsOn
  /** "Default mode for new threads". Unset: the default of the provider. */
  mode?: string
}

export type AppSettings = {
  /** "Where a new thread runs". */
  newThreadRunsOn: RunsOn
  /** The settings of each repository, by its `repository` name. */
  repositories: Readonly<Record<string, RepositorySettings>>
  /**
   * The model that the owner picked last on the new thread page, by provider
   * id. The empty string is the default model of the provider.
   */
  lastModels: Readonly<Record<string, string>>
  /** Effort for the last model of each provider. Empty means Default. */
  lastEfforts: Readonly<Record<string, string>>
}

export const DEFAULT_SETTINGS: AppSettings = {
  newThreadRunsOn: "mac",
  repositories: {},
  lastModels: {},
  lastEfforts: {},
}

/** Where the settings live. Sync, as `localStorage` is. */
export type SettingsPort = {
  read(): AppSettings
  write(settings: AppSettings): void
  /** Calls `listener` after each write. It gives back the call that stops it. */
  subscribe(listener: () => void): () => void
}

/** The key of the settings in the storage port. */
export const SETTINGS_KEY = "tiller.settings.v1"

const runsOnSchema = z.enum(["mac", "host"])

const settingsSchema = z.object({
  newThreadRunsOn: runsOnSchema.catch("mac"),
  repositories: z
    .record(
      z.string(),
      z.object({
        runsOn: runsOnSchema.optional().catch(undefined),
        mode: z.string().optional().catch(undefined),
      }),
    )
    .catch({}),
  lastModels: z.record(z.string(), z.string()).catch({}),
  lastEfforts: z.record(z.string(), z.string()).catch({}),
})

function parse(text: string | null): AppSettings {
  if (text === null) return DEFAULT_SETTINGS
  try {
    const parsed = settingsSchema.safeParse(JSON.parse(text))
    if (!parsed.success) return DEFAULT_SETTINGS
    const repositories: Record<string, RepositorySettings> = {}
    for (const [name, value] of Object.entries(parsed.data.repositories)) {
      repositories[name] = {
        ...(value.runsOn === undefined ? {} : { runsOn: value.runsOn }),
        ...(value.mode === undefined ? {} : { mode: value.mode }),
      }
    }
    return {
      newThreadRunsOn: parsed.data.newThreadRunsOn,
      repositories,
      lastModels: parsed.data.lastModels,
      lastEfforts: parsed.data.lastEfforts,
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

/**
 * The settings in a storage port. A port that holds junk or throws reads as
 * the defaults, and a refused write keeps the settings of this session.
 */
export function storedSettings(storage: StoragePort): SettingsPort {
  const listeners = new Set<() => void>()
  // The settings of a write that the store refused. Null: the store holds
  // the last write.
  let session: AppSettings | null = null
  // The last read, so the same text gives the same object (a React store
  // must give a stable snapshot).
  let last: { text: string | null; settings: AppSettings } | null = null
  return {
    read() {
      let text: string | null = null
      try {
        text = storage.get(SETTINGS_KEY)
      } catch {
        return session ?? DEFAULT_SETTINGS
      }
      // A refused write: the store holds an older text, or none.
      if (session !== null) return session
      if (last?.text !== text) last = { text, settings: parse(text) }
      return last.settings
    },
    write(settings) {
      try {
        storage.set(SETTINGS_KEY, JSON.stringify(settings))
        session = null
      } catch {
        // A private window or a full store: the settings stay in memory.
        session = settings
      }
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/**
 * The runner of a new thread: the setting of its repository, else "Where a
 * new thread runs". "Host" counts only while a host runner speaks the
 * protocol (decision 0014, item 4). A folder with no repository has no
 * setting of its own.
 */
export function placeDefault(
  settings: AppSettings,
  repository: string | undefined,
  hostSpeaks: boolean,
): RunsOn {
  const own =
    repository === undefined
      ? undefined
      : settings.repositories[repository]?.runsOn
  const runsOn = own ?? settings.newThreadRunsOn
  return runsOn === "host" && !hostSpeaks ? "mac" : runsOn
}

/**
 * The mode that the repository sets for its new threads, when the provider
 * takes it. Null: the default mode of the provider.
 */
export function repositoryMode(
  settings: AppSettings,
  repository: string | undefined,
  provider: ProviderInfo,
): string | null {
  if (repository === undefined) return null
  const mode = settings.repositories[repository]?.mode
  return mode !== undefined &&
    provider.modes.some((choice) => choice.value === mode)
    ? mode
    : null
}

/**
 * The model that the new thread page starts with: the last pick of the owner
 * for this provider, while the provider still lists it. Else null: the
 * default model of the provider.
 */
export function lastModel(
  settings: AppSettings,
  provider: ProviderInfo,
): string | null {
  const model = settings.lastModels[provider.id]
  return model !== undefined && provider.models.some((m) => m.value === model)
    ? model
    : null
}

/** The settings with the model and effort that the owner picked for a provider. */
export function withLastModel(
  settings: AppSettings,
  providerId: string,
  model: string,
  effort = "",
): AppSettings {
  return {
    ...settings,
    lastModels: { ...settings.lastModels, [providerId]: model },
    lastEfforts: { ...settings.lastEfforts, [providerId]: effort },
  }
}

/**
 * The settings with one change to a repository. An `undefined` field goes
 * back to the default, and a repository with no field left goes from the
 * list. The other fields of the repository stay.
 */
export function withRepositorySettings(
  settings: AppSettings,
  repository: string,
  change: RepositorySettings,
): AppSettings {
  const next: RepositorySettings = {
    ...settings.repositories[repository],
    ...change,
  }
  const kept: RepositorySettings = {
    ...(next.runsOn === undefined ? {} : { runsOn: next.runsOn }),
    ...(next.mode === undefined ? {} : { mode: next.mode }),
  }
  const others = Object.fromEntries(
    Object.entries(settings.repositories).filter(
      ([name]) => name !== repository,
    ),
  )
  return {
    ...settings,
    repositories:
      Object.keys(kept).length === 0
        ? others
        : { ...others, [repository]: kept },
  }
}

/**
 * The runners that "Where a new thread runs" and "New threads run on" offer.
 * "Host" only while a host runner speaks the protocol (decision 0014, item
 * 4), as on the new thread page.
 */
export function runsOnChoices(hostSpeaks: boolean): readonly RunsOn[] {
  return hostSpeaks ? ["mac", "host"] : ["mac"]
}
