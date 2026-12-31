import { expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { holdsGrant } from "./steady"

const root = realpathSync(mkdtempSync(join(tmpdir(), "steady-")))

function git(folder: string, ...args: string[]) {
  const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
  const run = Bun.spawnSync(["git", "-C", folder, ...who, ...args])
  if (!run.success) throw new Error(run.stderr.toString())
}

let count = 0
/** A new repository with one commit and the hook samples of git. */
function repository() {
  const own = join(root, `own-${++count}`)
  mkdirSync(join(own, "web"), { recursive: true })
  git(own, "init", "-q", "-b", "main")
  git(own, "commit", "-q", "--allow-empty", "-m", "first")
  return own
}

// Bug: Codex keeps a grant for the text of the folder, so a thread folder
// that is a link takes the grant to another repository when the link moves.
test("a lasting Codex grant holds in a folder that is a link", async () => {
  const own = repository()
  symlinkSync(own, join(root, "link"))

  expect(await holdsGrant(own)).toBe(true)
  expect(await holdsGrant(join(root, "link"))).toBe(false)
  expect(await holdsGrant(`${own}/`)).toBe(false)
})

// Most threads run in a linked worktree, so it must keep the grant.
test("a lasting Codex grant holds in a linked worktree", async () => {
  const own = repository()
  const tree = join(root, "tree")
  git(own, "worktree", "add", "-q", tree, "-b", "feat")
  // Git names the checkout itself as the remote of a branch from a local one.
  git(own, "remote", "add", "origin", "../origin.git")
  git(own, "config", "branch.main.remote", "origin")
  git(own, "config", "branch.feat.remote", ".")

  expect(await holdsGrant(tree)).toBe(true)
})

// Bug: in each of these folders the agent, in its sandbox, sent the granted
// push to another repository or ran a program with it, with no card.
test.each<[string, (own: string) => string]>([
  ["a folder below the root", (own) => join(own, "web")],
  [
    "a bare repository",
    (own) => {
      const bare = `${own}-bare`
      git(own, "init", "-q", "--bare", bare)
      return bare
    },
  ],
  [
    "a hooks folder in the work tree",
    (own) => {
      git(own, "config", "core.hooksPath", ".husky")
      return own
    },
  ],
  [
    "a folder with a submodule",
    (own) => {
      const commit = "1".repeat(40)
      git(own, "update-index", "--add", "--cacheinfo", `160000,${commit},mod`)
      return own
    },
  ],
  [
    "a folder with a hook in the git config",
    (own) => {
      git(own, "config", "hook.lint.command", "./check.sh")
      return own
    },
  ],
  [
    "a folder with its remote inside",
    (own) => {
      git(own, "remote", "add", "origin", "https://example.com/own.git")
      git(own, "config", "remote.origin.pushurl", `file://${own}/inner.git`)
      return own
    },
  ],
  [
    "a hook in the git folder",
    (own) => {
      writeFileSync(join(own, ".git/hooks/pre-push"), "#!/bin/sh\n./check\n")
      return own
    },
  ],
])("a lasting Codex grant holds in %s", async (_, folderOf) => {
  expect(await holdsGrant(folderOf(repository()))).toBe(false)
})
