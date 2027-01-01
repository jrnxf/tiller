// The config and the login of the `gh` calls of the runner.
import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { findOwnerTool } from "../system/tools"
import { makeGithubClient } from "./client"
import { networkEnv } from "./network-env"

const undo: (() => void)[] = []

afterEach(() => {
  for (const step of undo.splice(0).toReversed()) step()
})

function setEnv(name: string, value: string | undefined) {
  const before = process.env[name]
  undo.push(() => {
    if (before === undefined) delete process.env[name]
    else process.env[name] = before
  })
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

/** A temp folder, and the config folder of the owner's `gh` in it. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "runner-login-"))
  undo.push(() => rmSync(root, { recursive: true, force: true }))
  const owner = join(root, "owner-gh")
  mkdirSync(owner)
  setEnv("GH_CONFIG_DIR", owner)
  setEnv("GH_TOKEN", undefined)
  setEnv("GITHUB_TOKEN", undefined)
  return { root, owner }
}

// Bug: the `gh` calls and the pushes of the runner read the config of the
// owner's own `gh`, so each setting in it changed what the runner did.
test("a gh call and a push read no setting of the owner's gh", async () => {
  const { root, owner } = setup()
  writeFileSync(join(owner, "config.yml"), "editor: of-the-owner\n")
  const seen = join(root, "seen")
  const gh = join(root, "gh")
  writeFileSync(
    gh,
    `#!/bin/sh\ncat "$GH_CONFIG_DIR/config.yml" > ${JSON.stringify(seen)}\n`,
  )
  chmodSync(gh, 0o755)

  await makeGithubClient({ dataFolder: root, gh }).signIn()

  expect(readFileSync(seen, "utf8")).toContain("version: 1")
  expect(readFileSync(seen, "utf8")).not.toContain("of-the-owner")
  // Nothing stays in the data folder after the call.
  expect(readdirSync(join(root, "network-git"))).toEqual([])
  if (findOwnerTool("gh") === null) return
  const env = networkEnv(join(root, "push"), "github")
  expect(env.GH_CONFIG_DIR).toStartWith(join(root, "push"))
})

// Bug to catch: with a config of its own, `gh` no longer finds the login of
// the owner, or keeps the old account after `gh auth switch`.
test.skipIf(findOwnerTool("gh") === null)(
  "a push signs in with the plain-text login of the owner, also after an account switch",
  () => {
    const { root, owner } = setup()
    const signIn = (user: string) =>
      writeFileSync(
        join(owner, "hosts.yml"),
        `github.com:\n    users:\n        ${user}:\n            oauth_token: fake-${user}\n    user: ${user}\n    oauth_token: fake-${user}\n`,
      )
    const password = (name: string) => {
      const dir = join(root, name)
      const env = { ...process.env, ...networkEnv(dir, "github") }
      const files = readdirSync(join(dir, "gh"))
      const kept = files.map((file) => readFileSync(join(dir, "gh", file)))
      expect(kept.join("\n")).not.toContain("fake-")
      const run = Bun.spawnSync(["git", "credential", "fill"], {
        cwd: root,
        env: { ...env, GIT_DIR: undefined, GIT_TERMINAL_PROMPT: "0" },
        stdin: Buffer.from("protocol=https\nhost=github.com\n\n"),
      })
      return /^password=(.*)$/m.exec(run.stdout.toString())?.[1]
    }

    signIn("one")
    expect(password("first")).toBe("fake-one")
    signIn("two")
    expect(password("second")).toBe("fake-two")
  },
)
