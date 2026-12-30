// The model and effort that Claude Code picks for a thread that names none.
// The SDK reports neither before a turn, and never the default effort of a
// model, so the runner reads what Claude Code reads (measured on claude
// 2.1.332). The settings of the user, then of the project, then the local
// ones, where the later file wins. ANTHROPIC_MODEL goes before `model`, and
// the `env` of the settings before the env of the process. With no name
// there, only the init frame of a turn in the same folder tells the model.
// The effort comes only from what the owner set: CLAUDE_CODE_EFFORT_LEVEL,
// then the effort of the model in the settings, then their `effortLevel`.
// With none, no effort shows, as the default effort of a model is not known
// here.
import { homedir } from "node:os"
import { join } from "node:path"

import { readSmallFile } from "../../launchd/starts"
import { claudeModelOptions } from "./choices"

import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk"
import type { ProviderInfo } from "@jrnxf/tiller/chat/protocol"

export type ClaudeDefault = { model: string; effort?: EffortLevel }

/** The levels that a settings file holds: `max` is session-only. */
const SETTINGS_LEVELS: readonly string[] = ["low", "medium", "high", "xhigh"]
const ENV_LEVELS: readonly string[] = [...SETTINGS_LEVELS, "max"]

/** The most of a settings file that the runner reads, as of a setup file. */
const SETTINGS_BYTES = 256 * 1024

type Env = Record<string, string | undefined>

/**
 * The model that the default ran, from an init frame, by the folder and the
 * name that the settings gave then. A frame tells nothing of another folder,
 * and nothing once the settings name another model.
 */
const reported = new Map<string, string>()

const reportKey = (folder: string | null, name: string | undefined) =>
  JSON.stringify([folder, name ?? null])

/**
 * The row of the model list for a model name of a setting or a frame:
 * an id, a dated id, an id with a suffix as `[1m]`, or a family alias as
 * `opus`. Another alias (`default`, `opusplan`) has no row.
 */
export function modelRowOf(name: string): string | null {
  const bare = name
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
  const rows = claudeModelOptions.filter((row) => row.value !== "")
  const row =
    rows.find((one) => one.value === bare) ??
    rows.find((one) => bare.startsWith(`${one.value}-`)) ??
    rows.find((one) => one.value.split("-")[1] === bare)
  return row?.value ?? null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const record = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {}

function levelOf(
  value: unknown,
  levels: readonly string[],
): EffortLevel | undefined {
  return typeof value === "string" && levels.includes(value)
    ? (value as EffortLevel)
    : undefined
}

/**
 * The settings of `over` on top of those of `under`, key by key. It takes
 * only the keys that this file reads, each at its own depth: the file of a
 * folder is not of the owner, and can nest as deep as it wants.
 */
function merged(under: unknown, over: unknown): Record<string, unknown> {
  const [low, high] = [record(under), record(over)]
  const models = record(low.modelSettings)
  return {
    model: "model" in high ? high.model : low.model,
    effortLevel: "effortLevel" in high ? high.effortLevel : low.effortLevel,
    env: { ...record(low.env), ...record(high.env) },
    modelSettings: {
      ...models,
      ...Object.fromEntries(
        Object.entries(record(high.modelSettings)).map(([id, one]) => [
          id,
          { ...record(models[id]), ...record(one) },
        ]),
      ),
    },
  }
}

/** The env of a session: Claude Code puts the `env` of its settings on top. */
const envOf = (env: Env, settings: unknown): Record<string, unknown> => ({
  ...env,
  ...record(record(settings).env),
})

/** The model that ANTHROPIC_MODEL or the settings name. */
function namedModel(env: Env, settings: unknown): string | undefined {
  const names = [envOf(env, settings).ANTHROPIC_MODEL, record(settings).model]
  return names.find(
    (name): name is string => typeof name === "string" && name.trim() !== "",
  )
}

/** The default of Claude Code from its inputs, or null when unknown. */
export function claudeDefaultOf(input: {
  env: Env
  settings: unknown
  /** The model that this default ran, which wins over its name. */
  reported: string | null
}): ClaudeDefault | null {
  const settings = record(input.settings)
  const name = input.reported ?? namedModel(input.env, settings)
  const model = name === undefined ? null : modelRowOf(name)
  if (model === null) return null
  const effort =
    levelOf(envOf(input.env, settings).CLAUDE_CODE_EFFORT_LEVEL, ENV_LEVELS) ??
    levelOf(
      record(record(settings.modelSettings)[model]).effortLevel,
      SETTINGS_LEVELS,
    ) ??
    levelOf(settings.effortLevel, SETTINGS_LEVELS)
  return effort === undefined ? { model } : { model, effort }
}

/**
 * One settings file, or null when it gives nothing. The runner reads it for
 * each folder of the list, also one with no trust, so a pipe, a device or a
 * huge file must not hold the runner. A link counts: dotfiles use them.
 */
function readSettings(path: string): unknown {
  const text = readSmallFile(path, SETTINGS_BYTES, { follow: true })
  if (text === null) return null
  try {
    // Claude Code reads a file with a byte order mark, and JSON.parse not.
    return JSON.parse(text.replace(/^\uFEFF/, ""))
  } catch {
    // Claude Code cannot read it either.
    return null
  }
}

/**
 * The settings that a session in `folder` loads. Null: a session that loads
 * the user settings only. Claude Code reads the files of the folder itself,
 * not of a folder above it.
 */
function settingsOf(folder: string | null, env: Env): unknown {
  const home = env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")
  const user = readSettings(join(home, "settings.json"))
  if (folder === null) return user
  return ["settings.json", "settings.local.json"].reduce<unknown>(
    (under, file) => merged(under, readSettings(join(folder, ".claude", file))),
    user,
  )
}

/** A folder and the name that its settings give for the default now. */
export function defaultKey(
  folder: string | null,
  env: Env = process.env,
): string {
  return reportKey(folder, namedModel(env, settingsOf(folder, env)))
}

/**
 * Keeps the model that the default of a folder ran, from an init frame.
 * `key` is the `defaultKey` from the start of the query: the settings can
 * name another model by the time of the frame.
 */
export function reportDefaultModel(key: string, model: string) {
  reported.set(key, model)
}

/**
 * The default of Claude Code now in a folder, read anew on each call. Null
 * for `folder`: a session that loads the user settings only.
 */
export function claudeDefault(
  folder: string | null,
  env: Env = process.env,
): ClaudeDefault | null {
  const settings = settingsOf(folder, env)
  const key = reportKey(folder, namedModel(env, settings))
  return claudeDefaultOf({
    env,
    settings,
    reported: reported.get(key) ?? null,
  })
}

/**
 * The name to give Claude Code for its own default in a folder, or undefined
 * when no setting names a model. Its alias `default` is the default of the
 * account and reads no settings.
 */
export function defaultModelName(
  folder: string | null,
  env: Env = process.env,
): string | undefined {
  return namedModel(env, settingsOf(folder, env))
}

/**
 * The model list with the default row named for the model it runs, as
 * "Opus 5.5", and with the effort that the owner set as its default. The
 * row keeps the empty value, so a thread still names no model and Claude
 * Code still picks. The menu lists that model again by its id, as the
 * `/model` menu of Claude Code lists "Default" and the models.
 */
export function claudeModelChoices(
  resolved: ClaudeDefault | null,
): ProviderInfo["models"] {
  if (resolved === null) return claudeModelOptions
  const row = claudeModelOptions.find((one) => one.value === resolved.model)
  if (row === undefined) return claudeModelOptions
  return claudeModelOptions.map((one) =>
    one.value === ""
      ? {
          ...one,
          label: row.label,
          ...(resolved.effort === undefined
            ? {}
            : { defaultEffort: resolved.effort }),
        }
      : one,
  )
}
