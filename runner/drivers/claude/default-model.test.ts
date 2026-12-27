// The default row of the model list names the model that Claude Code runs.
// A wrong reading shows the owner a model that the thread will not run.
import { describe, expect, test } from "bun:test"

import { claudeDefaultOf, claudeModelChoices } from "./default-model"

describe("claudeDefaultOf", () => {
  test.each([
    [
      "an id",
      { model: "claude-sonnet-5-5" },
      {},
      null,
      { model: "claude-sonnet-5-5" },
    ],
    ["an alias", { model: "opus" }, {}, null, { model: "claude-opus-5-5" }],
    [
      "an id with [1m]",
      { model: "claude-opus-5-5[1m]" },
      {},
      null,
      { model: "claude-opus-5-5" },
    ],
    [
      "the env over the settings",
      { model: "haiku" },
      { ANTHROPIC_MODEL: "fable" },
      null,
      { model: "claude-fable-5-2" },
    ],
    [
      "the last init frame",
      {},
      {},
      "claude-haiku-5-5-20261001",
      { model: "claude-haiku-5-5" },
    ],
    [
      "an unknown alias, then the frame",
      { model: "opusplan" },
      {},
      "claude-opus-5-5",
      { model: "claude-opus-5-5" },
    ],
    ["nothing known", { model: "default" }, {}, null, null],
  ])("%s", (_name, settings, env, reported, expected) => {
    expect(claudeDefaultOf({ env, settings, reported })).toEqual(expected)
  })

  test("the effort comes only from what the owner set", () => {
    const settings = {
      model: "opus",
      effortLevel: "low",
      modelSettings: { "claude-opus-5-5": { effortLevel: "high" } },
    }
    expect(claudeDefaultOf({ env: {}, settings, reported: null })).toEqual({
      model: "claude-opus-5-5",
      effort: "high",
    })
    expect(
      claudeDefaultOf({
        env: { CLAUDE_CODE_EFFORT_LEVEL: "max" },
        settings,
        reported: null,
      })?.effort,
    ).toBe("max")
    // `max` is session-only: a settings file never holds it.
    expect(
      claudeDefaultOf({
        env: {},
        settings: { model: "opus", effortLevel: "max" },
        reported: null,
      }),
    ).toEqual({ model: "claude-opus-5-5" })
  })
})

test("the default row keeps the empty value and takes the name", () => {
  const rows = claudeModelChoices({ model: "claude-opus-5-5", effort: "high" })
  expect(rows[0]).toMatchObject({
    value: "",
    label: "Opus 5.5",
    defaultEffort: "high",
  })
  expect(claudeModelChoices(null)[0]).toMatchObject({
    value: "",
    label: "Default",
  })
})
