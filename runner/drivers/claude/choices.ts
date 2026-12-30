// The modes and the models of the Claude driver, with the names that the
// owner reads (runner spec 5.3). The fake driver offers the same lists, so a
// test or a fake runner shows what the real one shows. This file imports no
// code of the SDK, so the fake driver reads it with no SDK loaded.

import {
  claudeModeNames,
  claudeModeRanks,
  defaultModeOf,
} from "@jrnxf/tiller/chat/protocol"

import type {
  EffortLevel,
  PermissionMode,
} from "@anthropic-ai/claude-agent-sdk"

import type { DriverChoice, DriverModes } from "../../queue/types"

// The names of the modes, as the app shows them. The type refuses a mode of
// the pinned SDK that has no name.
const modeLabels: Record<PermissionMode, string> = claudeModeNames

/** What each mode does, as the mode menu says under its name. */
const modeLines: Record<PermissionMode, string> = {
  default: "Asks before it edits a file or runs a command",
  acceptEdits: "Edits and deletes files, asks for most else",
  plan: "Plans, edits no files, can run commands",
  auto: "Works alone, a safety check stops risky steps",
  dontAsk: "Denies each step that would need a question",
  bypassPermissions: "Runs all, with no checks",
}

// The type refuses a mode of the SDK that has no rank.
const modeRanks: Record<PermissionMode, number> = claudeModeRanks

/**
 * The permission modes of the pinned SDK. With no mode, Claude Code starts
 * in `permissions.defaultMode` of the loaded settings, and else in `auto`
 * where auto mode is available (sdk.d.ts, `permissionMode`).
 */
export const claudeModes: DriverModes = {
  modes: Object.entries(modeLabels).map(([value, label]) => ({
    value,
    label,
    ...(isClaudeMode(value) ? { line: modeLines[value] } : {}),
  })),
  default: defaultModeOf("claude"),
  ranks: modeRanks,
}

/** True when the value is a permission mode of the pinned SDK. */
export function isClaudeMode(mode: string): mode is PermissionMode {
  return Object.hasOwn(modeLabels, mode)
}

/**
 * The models of the Claude driver. The empty value names no model, so
 * Claude Code picks its own default, as its `/model` menu offers "Default"
 * first. The others are the four models that the pinned Claude Code lists
 * in `supportedModels()`. The SDK gives that list only from a running
 * query, so the runner keeps it here and offers it before the first turn.
 */
export const claudeModels: readonly DriverChoice[] = [
  { value: "", label: "Default" },
  { value: "claude-opus-5-5", label: "Opus 5.5" },
  { value: "claude-fable-5-2", label: "Fable 5.2" },
  { value: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { value: "claude-haiku-5-5", label: "Haiku 5.5" },
]

const levels: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"]

export const claudeModelOptions = claudeModels.map((model) => ({
  ...model,
  efforts: levels,
}))
