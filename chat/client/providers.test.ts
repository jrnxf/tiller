import { describe, expect, test } from "bun:test"

import {
  modelIdOf,
  modelLabel,
  modelLabelOf,
  modelRows,
  readProviders,
} from "./providers"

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
