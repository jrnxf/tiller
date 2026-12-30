import { describe, expect, test } from "bun:test"

import {
  CLAUDE_PROVIDER,
  modelIdOf,
  modelLabel,
  modelLabelOf,
  modelNameIn,
  modelRows,
  providerAnywhere,
  providerIn,
  readProviders,
} from "./providers"

import type { Repository } from "../protocol"

describe("modelLabel", () => {
  // The bug: a dated id shows its date as the version, "Opus 5.20260101".
  test.each([
    ["claude-opus-5-5", "Opus 5.5"],
    ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["claude-opus-5-20260101", "Opus 5"],
    ["opus", "opus"],
  ])("%s shows as %s", (id, label) => {
    expect(modelLabel(id)).toBe(label)
  })
})

describe("modelLabelOf", () => {
  // The bug: the runner sends the model "" for a thread on the default model
  // of Claude Code, and the model pick and the panel showed an empty name.
  test("the empty model shows as Default", () => {
    expect(modelLabelOf("")).toBe("Default")
  })
})

// The bug: a newer runner adds a reason why a provider is not ready, and an
// older app fails to read the whole provider list, so it can start no thread.
test("a reason that the app does not know still gives the provider list", async () => {
  const provider = (notReady: string) => ({
    id: "codex",
    label: "Codex",
    kind: "codex",
    ready: false,
    notReady,
    models: [],
    defaultModel: "",
    modes: [],
    defaultMode: "",
  })
  const body = { providers: [provider("signed_out"), provider("rate_limited")] }
  const providers = await readProviders(async () => Response.json(body))

  expect(providers.map((p) => p.notReady)).toEqual(["signed_out", undefined])
})

// The risk: the one row of the default model turns a thread that follows the
// default into a thread with a fixed model, or the other way, with no pick.
test("the default model has one row, which keeps what the thread does", () => {
  const rows = [
    { value: "", label: "Opus 5.5" },
    { value: "claude-opus-5-5", label: "Opus 5.5" },
    { value: "claude-haiku-5-5", label: "Haiku 5.5" },
  ]
  const values = (shown: string) => modelRows(rows, shown).map((r) => r.value)
  expect(values("")).toEqual(["", "claude-haiku-5-5"])
  expect(values("claude-haiku-5-5")).toEqual(["", "claude-haiku-5-5"])
  expect(values("claude-opus-5-5")).toEqual([
    "claude-opus-5-5",
    "claude-haiku-5-5",
  ])
  expect(modelIdOf(rows, "")).toBe("claude-opus-5-5")
  expect(modelRows([{ value: "", label: "Default" }], "")).toHaveLength(1)
})

// Bug: in a folder whose settings name Sonnet, the menu had one row for the
// default, "Opus 5.5", and it ran Sonnet.
test("the default row has the model of the folder, or no model", () => {
  const provider = {
    ...CLAUDE_PROVIDER,
    defaultModel: "",
    models: [
      { value: "", label: "Opus 5.5", efforts: [], defaultEffort: "high" },
      ...CLAUDE_PROVIDER.models,
    ],
  }
  const row = (folder: string, model?: string): Repository => ({
    id: folder,
    folder,
    repository: null,
    trusted: true,
    addedAt: 0,
    trustedAt: 0,
    exists: true,
    defaults: model === undefined ? {} : { claude: { model } },
  })
  const rows = [row("/a", "claude-sonnet-5-5"), row("/b")]
  const menu = (folder: string) =>
    modelRows(providerIn(provider, { folder }, rows).models, "").map(
      ({ value, label }) => [value, label],
    )
  expect(menu("/a")).toEqual([
    ["", "Sonnet 5.5"],
    ["claude-opus-5-5", "Opus 5.5"],
    ["claude-fable-5-2", "Fable 5.2"],
    ["claude-haiku-5-5", "Haiku 5.5"],
  ])
  for (const folder of ["/b", "/unknown"]) {
    expect(menu(folder)[0]).toEqual(["", "Default"])
    expect(menu(folder)).toHaveLength(5)
  }
  // A thread with no folder loads the settings of the user only.
  expect(providerIn(provider, {}, rows)).toBe(provider)
})

// Bug: after `/model claude-opus-5-6` the chip, the menu and the panel showed
// the raw id, because the runner sends the id as the label.
test("a label that is the id is no name", () => {
  const rows = [
    { value: "claude-opus-5-6", label: "claude-opus-5-6" },
    { value: "", label: "Default" },
    { value: "qwen3", label: "qwen3" },
    { value: "gpt-6", label: "GPT-6" },
  ]
  expect(modelNameIn(rows, "claude-opus-5-6")).toBe("Opus 5.6")
  expect(modelRows(rows, "").map(({ label }) => label)).toEqual([
    "Opus 5.6",
    "Default",
    "qwen3",
    "GPT-6",
  ])
})

// The bug: Settings names the default model of one folder, and a new thread in
// another folder runs another model.
test("a page with no folder names the default model only when each folder has it", () => {
  const row = (folder: string, model: string) => ({
    folder,
    defaults: { claude: { model } },
  })
  const provider = {
    ...CLAUDE_PROVIDER,
    defaultModel: "",
    models: [
      { value: "", label: "Opus 5.5", efforts: [] },
      ...CLAUDE_PROVIDER.models,
    ],
  }
  const nameOf = (rows: Parameters<typeof providerAnywhere>[1]) =>
    modelNameIn(providerAnywhere(provider, rows).models, "")
  const same = row("/a", "claude-opus-5-5")

  expect(nameOf([same])).toBe("Opus 5.5")
  expect(nameOf([same, row("/b", "claude-sonnet-5-5")])).toBe("Default")
  // The folders are not known.
  expect(nameOf(null)).toBe("Default")
})
