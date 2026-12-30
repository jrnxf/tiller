// The default row of the model list names the model that Claude Code runs.
// A wrong reading shows the owner a model that the thread will not run.
import { afterAll, describe, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  claudeDefault,
  claudeDefaultOf,
  claudeModelChoices,
  defaultKey,
  defaultModelName,
  reportDefaultModel,
} from "./default-model"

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
    [
      "the env of the settings over the env of the process",
      { model: "opus", env: { ANTHROPIC_MODEL: "haiku" } },
      { ANTHROPIC_MODEL: "fable" },
      null,
      { model: "claude-haiku-5-5" },
    ],
    [
      "a frame with a model that has no row",
      { model: "opus" },
      {},
      "claude-opus-5-6",
      null,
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

// Bug: one row named "Opus 5.5" ran Sonnet in a folder whose settings name
// Sonnet, and one turn in such a folder named the default of all folders.
describe("the default of a folder", () => {
  const root = mkdtempSync(join(tmpdir(), "tiller-default-model-"))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const put = (folder: string, file: string, settings: unknown) => {
    mkdirSync(join(root, folder), { recursive: true })
    writeFileSync(join(root, folder, file), JSON.stringify(settings))
  }
  const env = { CLAUDE_CONFIG_DIR: join(root, "user") }
  const modelIn = (folder: string | null) =>
    claudeDefault(folder === null ? null : join(root, folder), env)?.model

  // Bug: Claude Code runs the model of a file that an editor saved with a
  // byte order mark, and the menu named the one of the user settings.
  test("comes also from a file with a byte order mark", () => {
    mkdirSync(join(root, "marked/.claude"), { recursive: true })
    writeFileSync(
      join(root, "marked/.claude/settings.json"),
      '\uFEFF{"model":"haiku"}',
    )
    expect(modelIn("marked")).toBe("claude-haiku-5-5")
  })

  test("comes from its own settings, the local file last", () => {
    put("user", "settings.json", {
      model: "claude-opus-5-5",
      effortLevel: "high",
    })
    put("project/.claude", "settings.json", { model: "sonnet" })
    put("local/.claude", "settings.json", { model: "sonnet" })
    put("local/.claude", "settings.local.json", { model: "haiku" })
    expect(modelIn(null)).toBe("claude-opus-5-5")
    expect(modelIn("plain")).toBe("claude-opus-5-5")
    expect(modelIn("project")).toBe("claude-sonnet-5-5")
    expect(modelIn("local")).toBe("claude-haiku-5-5")
    // A resume runs what the row names, with the effort of the user.
    expect(defaultModelName(join(root, "project"), env)).toBe("sonnet")
    expect(claudeDefault(join(root, "project"), env)?.effort).toBe("high")
  })

  test("a report names no other folder, and ends with a new setting", () => {
    put("user", "settings.json", {})
    const started = defaultKey(join(root, "one"), env)
    reportDefaultModel(started, "claude-sonnet-5-5")
    expect(modelIn("one")).toBe("claude-sonnet-5-5")
    expect(modelIn("two")).toBeUndefined()
    expect(modelIn(null)).toBeUndefined()
    put("one/.claude", "settings.json", { model: "haiku" })
    expect(modelIn("one")).toBe("claude-haiku-5-5")
    // The frame of a query that started before the change can come after it.
    reportDefaultModel(started, "claude-sonnet-5-5")
    expect(modelIn("one")).toBe("claude-haiku-5-5")
  })
})

// Bug: a settings file in a listed folder, also one with no trust, stopped
// the runner. A pipe held it, and deep JSON ended the read of all folders.
test("a settings file that is a pipe or deep JSON stops nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "tiller-bad-settings-"))
  try {
    for (const name of ["user", "pipe", "deep", "link"]) {
      mkdirSync(join(root, name, ".claude"), { recursive: true })
    }
    const fileIn = (name: string) => join(root, name, ".claude/settings.json")
    writeFileSync(join(root, "user/settings.json"), '{"model":"opus"}')
    Bun.spawnSync(["mkfifo", fileIn("pipe")])
    const deep = `${'{"a":'.repeat(20_000)}1${"}".repeat(20_000)}`
    writeFileSync(fileIn("deep"), `{"model":"haiku","a":${deep}}`)
    writeFileSync(join(root, "dotfile.json"), '{"model":"sonnet"}')
    symlinkSync(join(root, "dotfile.json"), fileIn("link"))
    // The read of a pipe waits in the kernel, so a timeout of the test
    // cannot end it: another process reads.
    const read = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `const { claudeDefault } = await import(${JSON.stringify(join(import.meta.dir, "default-model.ts"))})
         const [root, ...names] = process.argv.slice(1)
         const env = { CLAUDE_CONFIG_DIR: root + "/user" }
         console.log(names.map((one) => claudeDefault(root + "/" + one, env)?.model).join())`,
        root,
        "pipe",
        "deep",
        "link",
      ],
      timeout: 10_000,
    })
    expect(read.stdout.toString().trim()).toBe(
      "claude-opus-5-5,claude-haiku-5-5,claude-sonnet-5-5",
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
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
