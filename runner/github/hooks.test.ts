import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { runsPushHook } from "./hooks"

const root = realpathSync(mkdtempSync(join(tmpdir(), "hooks-")))
const globalConfig = join(root, "gitconfig")
const before = process.env.GIT_CONFIG_GLOBAL

// No test reads the git config of the person who runs it.
beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = globalConfig
})
afterAll(() => {
  if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = before
  rmSync(root, { recursive: true })
})

function git(folder: string, ...args: string[]) {
  const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
  const run = Bun.spawnSync(["git", "-C", folder, ...who, ...args], {
    env: process.env,
  })
  if (!run.success) throw new Error(run.stderr.toString())
}

function hook(folder: string, name: string, mode = 0o755) {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, name), "#!/bin/sh\n")
  chmodSync(join(folder, name), mode)
}

// Bug: a push hook that this rule misses runs a script that Claude changed,
// with no card. A repository that it takes for one with a push hook loses the
// "Always allow" button for nothing.
test.each<[string, boolean, (own: string) => string | void]>([
  [
    "a sample",
    false,
    (own) => hook(join(own, ".git/hooks"), "pre-push.sample"),
  ],
  [
    "a file that is not executable",
    false,
    (own) => hook(join(own, ".git/hooks"), "pre-push", 0o644),
  ],
  [
    "a hook of another command",
    false,
    (own) => hook(join(own, ".git/hooks"), "pre-commit"),
  ],
  ["a pre-push hook", true, (own) => hook(join(own, ".git/hooks"), "pre-push")],
  [
    "a hook of each ref that a push writes",
    true,
    (own) => hook(join(own, ".git/hooks"), "reference-transaction"),
  ],
  [
    "a hook in the main checkout of a linked worktree",
    true,
    (own) => {
      hook(join(own, ".git/hooks"), "pre-push")
      git(own, "worktree", "add", "-q", `${own}-tree`)
      return `${own}-tree`
    },
  ],
  [
    "a relative hooks path, from a folder below the root",
    true,
    (own) => {
      hook(join(own, ".husky/_"), "pre-push")
      git(own, "config", "core.hooksPath", ".husky/_")
      mkdirSync(join(own, "web"))
      return join(own, "web")
    },
  ],
  [
    "a hooks path that git reads in place of the hooks folder",
    false,
    (own) => {
      hook(join(own, ".git/hooks"), "pre-push")
      git(own, "config", "core.hooksPath", ".githooks")
    },
  ],
  [
    "a global hooks path",
    true,
    (own) => {
      hook(`${own}-hooks`, "pre-push")
      git(own, "config", "--global", "core.hooksPath", `${own}-hooks`)
    },
  ],
  [
    "a hooks path that goes up from a link",
    true,
    (own) => {
      hook(`${own}-far/hooks`, "pre-push")
      mkdirSync(`${own}-far/deep`)
      symlinkSync(`${own}-far/deep`, join(own, "link"))
      git(own, "config", "core.hooksPath", "link/../hooks")
    },
  ],
  [
    "a config that pushes the submodules too",
    true,
    (own) => git(own, "config", "push.recurseSubmodules", "on-demand"),
  ],
  ["no repository", true, () => root],
])("a push runs a hook with %s", async (_, runs, folderOf) => {
  writeFileSync(globalConfig, "")
  const own = mkdtempSync(join(root, "own-"))
  git(own, "init", "-q", "-b", "main")
  git(own, "commit", "-q", "--allow-empty", "-m", "first")

  expect(await runsPushHook(folderOf(own) ?? own)).toBe(runs)
})
