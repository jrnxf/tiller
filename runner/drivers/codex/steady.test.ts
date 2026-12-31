import { expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { holdsGrant } from "./steady"

const root = realpathSync(mkdtempSync(join(tmpdir(), "steady-")))

// No test reads the git config of the person who runs it.
const HOME = {
  HOME: root,
  XDG_CONFIG_HOME: undefined,
  GIT_CONFIG_GLOBAL: undefined,
  GIT_CONFIG_NOSYSTEM: "1",
}

function git(folder: string, ...args: string[]) {
  const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
  const run = Bun.spawnSync(["git", "-C", folder, ...who, ...args], {
    env: { ...process.env, ...HOME },
  })
  if (!run.success) throw new Error(run.stderr.toString())
}

const PUSH = "git push origin main"

let count = 0
/** A new repository with one commit and the hook samples of git. */
function repository() {
  const own = join(root, `own-${++count}`)
  mkdirSync(join(own, "web"), { recursive: true })
  git(own, "init", "-q", "-b", "main")
  git(own, "remote", "add", "origin", "../origin.git")
  git(own, "commit", "-q", "--allow-empty", "-m", "first")
  return own
}

// Bug: Codex keeps a grant for the text of the folder, so a thread folder
// that is a link takes the grant to another repository when the link moves.
test("a lasting Codex grant holds in a folder that is a link", async () => {
  const own = repository()
  symlinkSync(own, join(root, "link"))

  expect(await holdsGrant(own, PUSH, HOME)).toBe(true)
  expect(await holdsGrant(join(root, "link"), PUSH, HOME)).toBe(false)
  expect(await holdsGrant(`${own}/`, PUSH, HOME)).toBe(false)
})

// Most threads run in a linked worktree, so it must keep the grant.
test("a lasting Codex grant holds in a linked worktree", async () => {
  const own = repository()
  const tree = join(root, "tree")
  git(own, "worktree", "add", "-q", tree, "-b", "feat")
  // Git names the checkout itself as the remote of a branch from a local one.
  git(own, "config", "branch.main.remote", "origin")
  git(own, "config", "branch.feat.remote", ".")

  expect(await holdsGrant(tree, PUSH, HOME)).toBe(true)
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
  expect(await holdsGrant(folderOf(repository()), PUSH, HOME)).toBe(false)
})

// Bug: a grant of the last three sent a push to another repository or ran a
// program of the agent, though the folder itself was sound.
test("a lasting Codex grant holds for a git command that the agent can redirect", async () => {
  const own = repository()

  expect(await holdsGrant(own, "git fetch origin", HOME)).toBe(true)
  expect(await holdsGrant(own, "bun install", HOME)).toBe(true)
  for (const command of [
    "git -C nested push origin main",
    "git push ./inner.git main",
    "git add -A",
  ]) {
    expect(await holdsGrant(own, command, HOME)).toBe(false)
  }
})

// Bug: with each of these the agent wrote the program that a variable or a
// start file of the shell names, and a granted push ran it outside the
// sandbox. A variable of the owner that names no path of the agent must keep
// the lasting answer.
test.each<[string, boolean, (own: string, home: string) => object]>([
  [
    "a harmless value of the owner",
    true,
    () => ({
      GIT_SSH_COMMAND: "ssh -i ~/.ssh/key -o BatchMode=yes",
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      // As Homebrew and Nix set them.
      MANPATH: ":/opt/homebrew/share/man",
      INFOPATH: "/opt/homebrew/share/info:",
      NIX_PATH: "nixpkgs=flake:nixpkgs:/nix/channels",
      // The number of a virtual terminal, on some Linux desktops.
      WINDOWPATH: "2",
    }),
  ],
  [
    "a program in the work tree",
    false,
    (own) => ({ GIT_SSH_COMMAND: `sh ${own}/ssh` }),
  ],
  [
    "a relative program that is not there yet",
    false,
    () => ({ GIT_SSH_COMMAND: "tools/ssh -4" }),
  ],
  [
    "a program with a variable in its path",
    false,
    (own) => ({ GIT_SSH_COMMAND: `$HOME/../${basename(own)}/tools/ssh` }),
  ],
  [
    "a program with an unknown variable in its path",
    false,
    () => ({ GIT_SSH_COMMAND: "${TMPDIR:-/tmp}/ssh" }),
  ],
  [
    "a relative program as the default of a variable",
    false,
    () => ({ GIT_SSH_COMMAND: "${WRAP:-tools/ssh}" }),
  ],
  [
    "a variable that holds a relative program",
    false,
    () => ({ WRAP: "tools/ssh", GIT_SSH_COMMAND: "$WRAP -4" }),
  ],
  [
    "a git config that names a relative program by a variable",
    false,
    (_own, home) => {
      const config = "[core]\nsshCommand = ${WRAP:-tools/ssh}"
      writeFileSync(join(home, ".gitconfig"), config)
      return {}
    },
  ],
  [
    "a program of the owner by a variable",
    true,
    () => ({
      WRAP: "/usr/bin/ssh",
      GIT_SSH_COMMAND: "${WRAP:-$HOME/bin/ssh} -4",
    }),
  ],
  ["a relative entry of PATH", false, () => ({ PATH: "/usr/bin:tools" })],
  [
    "an empty entry of a library path",
    false,
    () => ({ LD_LIBRARY_PATH: ":/opt/x/lib" }),
  ],
  [
    "a link that leads into the work tree",
    false,
    (own, home) => {
      symlinkSync(own, join(home, "bin"))
      return { PATH: `/usr/bin:${home}/bin/tools` }
    },
  ],
  [
    "a plain git config of the owner",
    true,
    (own, home) => {
      const config = [
        "[credential]\nhelper = !gh auth git-credential",
        // As Nix setups name `gh`.
        `helper = "!f() { for g in \\"/etc/${"$"}{USER:-$(id -un)}/bin/gh\\" \\"$HOME/.nix-profile/bin/gh\\"; do $g auth git-credential \\"$@\\"; done; }; f"`,
        `[safe]\ndirectory = ${own}`,
        "[include]\npath = work.gitconfig",
        "[core]\nexcludesFile = ~/.gitignore\npager = web",
      ]
      writeFileSync(join(home, ".gitconfig"), config.join("\n"))
      return {}
    },
  ],
  [
    "a git config that names a program in the work tree",
    false,
    (own, home) => {
      const config = `[core]\nsshCommand = ${own}/ssh`
      writeFileSync(join(home, ".gitconfig"), config)
      return {}
    },
  ],
  [
    "a git config that names a hooks folder in the work tree",
    false,
    (_own, home) => {
      const config = "[core]\nhooksPath = .githooks"
      writeFileSync(join(home, ".gitconfig"), config)
      return {}
    },
  ],
  [
    "a git config that includes a file of the work tree",
    false,
    (own, home) => {
      const config = `[include]\npath = ../${basename(own)}/later`
      writeFileSync(join(home, ".gitconfig"), config)
      return {}
    },
  ],
  [
    "a program on PATH that is a link into the work tree",
    false,
    (own, home) => {
      symlinkSync(join(own, "ssh"), join(home, "ssh"))
      return { PATH: `/usr/bin:${home}` }
    },
  ],
  [
    "a shell start file in the work tree",
    false,
    (own, home) => {
      symlinkSync(join(own, "zshenv"), join(home, ".zshenv"))
      return {}
    },
  ],
])("a lasting Codex grant holds with %s", async (_, holds, envOf) => {
  const own = repository()
  const home = mkdtempSync(join(root, "home-"))
  const env = { ...HOME, HOME: home, ...envOf(own, home) }
  expect(await holdsGrant(own, PUSH, env)).toBe(holds)
})
