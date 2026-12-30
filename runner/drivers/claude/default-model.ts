// The model and effort that Claude Code picks for a thread that names none.
// The SDK reports neither before a turn, and never the default effort of a
// model, so the runner reads what Claude Code reads: ANTHROPIC_MODEL, then
// `model` of the user settings, and else the model that the init frame of
// the last turn with no model reported. The effort comes only from what the
// owner set: CLAUDE_CODE_EFFORT_LEVEL, then the effort of the model in the
// user settings, then their `effortLevel`. With none, no effort shows, as
// the default effort of a model is not known here. Project settings, which
// can name another model in one folder, are not read.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { claudeModelOptions } from "./choices"

import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk"
import type { ProviderInfo } from "@jrnxf/tiller/chat/protocol"

export type ClaudeDefault = { model: string; effort?: EffortLevel }

/** The levels that a settings file holds: `max` is session-only. */
const SETTINGS_LEVELS: readonly string[] = ["low", "medium", "high", "xhigh"]
const ENV_LEVELS: readonly string[] = [...SETTINGS_LEVELS, "max"]

/** The model that the last turn with no model ran, from its init frame. */
let reported: string | null = null

/** Keeps the model of an init frame of a turn that named no model. */
export function reportDefaultModel(model: string) {
  reported = model
}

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

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function levelOf(
  value: unknown,
  levels: readonly string[],
): EffortLevel | undefined {
  return typeof value === "string" && levels.includes(value)
    ? (value as EffortLevel)
    : undefined
}

/** The model that ANTHROPIC_MODEL or the user settings name. */
function namedModel(
  env: Record<string, string | undefined>,
  settings: unknown,
): string | undefined {
  const { model } = record(settings)
  return env.ANTHROPIC_MODEL ?? (typeof model === "string" ? model : undefined)
}

/** The default of Claude Code from its inputs, or null when unknown. */
export function claudeDefaultOf(input: {
  env: Record<string, string | undefined>
  settings: unknown
  reported: string | null
}): ClaudeDefault | null {
  const settings = record(input.settings)
  const named = namedModel(input.env, settings)
  const model =
    (named === undefined ? null : modelRowOf(named)) ??
    (input.reported === null ? null : modelRowOf(input.reported))
  if (model === null) return null
  const effort =
    levelOf(input.env.CLAUDE_CODE_EFFORT_LEVEL, ENV_LEVELS) ??
    levelOf(
      record(record(settings.modelSettings)[model]).effortLevel,
      SETTINGS_LEVELS,
    ) ??
    levelOf(settings.effortLevel, SETTINGS_LEVELS)
  return effort === undefined ? { model } : { model, effort }
}

/** The user settings of Claude Code, or null when they do not read. */
function userSettings(env: Record<string, string | undefined>): unknown {
  const folder = env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")
  try {
    return JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"))
  } catch {
    return null
  }
}

/** The default of Claude Code now, read anew on each call. */
export function claudeDefault(
  env: Record<string, string | undefined> = process.env,
): ClaudeDefault | null {
  return claudeDefaultOf({ env, settings: userSettings(env), reported })
}

/**
 * The name to give Claude Code for its own default. Its alias `default` is
 * the default of the account and reads no settings, so a model of the
 * settings goes first.
 */
export function defaultModelName(
  env: Record<string, string | undefined> = process.env,
): string {
  return namedModel(env, userSettings(env)) ?? "default"
}

/**
 * The model list with the default row named for the model it runs, as
 * "Opus 5.5", and with the effort that the owner set as its default. The
 * row keeps the empty value, so a thread still names no model and Claude
 * Code still picks. The menu lists that model again by its id, as the
 * `/model` menu of Claude Code lists "Default" and the models.
 */
export function claudeModelChoices(
  resolved: ClaudeDefault | null = claudeDefault(),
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
