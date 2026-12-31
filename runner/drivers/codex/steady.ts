// Where a lasting grant of Codex can hold (more drivers spec, issue 07).
// Codex keeps the grant for the text of the command and of the folder, and
// looks at neither again. So the folder must be one in which the agent, in
// its sandbox, cannot change where a push goes or what git runs with it.
import { realpathSync } from "node:fs"
import { lstat, readdir, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"

import { git, HOOK_LIST, hooksPath } from "../../github/git"
import {
  findRepository,
  localPath,
  submodulePaths,
} from "../../repositories/git-config"
import { covers } from "../../repositories/path"
import { grantName } from "../grant"

/** A fetch with no option, of `origin` and of plain branches. */
const FETCH = /^git fetch(?: origin(?: \w[\w./-]*)*)?$/

// A program named `git`, by any path. macOS finds it in any case.
const GIT = /(?:^|[\s/])git(?![\w.])/i

/**
 * True when a lasting grant can name the command. A git command must be a
 * push to `origin` or a plain fetch. The agent can redirect the others in its
 * sandbox: `git -C <folder>` takes the config of a repository in the thread
 * folder, and an address in the command can be a path there. A command such
 * as `git add` or `git pull` can also put a submodule in the index, and its
 * next run then starts a program of the agent.
 */
function holdsCommand(command: string): boolean {
  if (!GIT.test(command)) return true
  return grantName(command) === "git push" || FETCH.test(command)
}

/**
 * True when a lasting grant of `command` holds in the folder of a thread: the
 * command names no other repository (`holdsCommand`), and the folder is its own real path and the root of its
 * checkout, and git runs no hook there. The sandbox of Codex keeps that
 * folder, its `.git` and the git folder of a linked worktree as they are. In
 * a folder below the root, the agent can write the files of a bare
 * repository, which git then takes in place of the checkout. A hook often
 * runs files of the work tree, and it runs outside the sandbox. Measured on
 * Codex CLI 0.172.0. A config file in the work tree needs no check here: the
 * runner starts no turn in such a repository (`git_folder_exposed`).
 *
 * The agent can write the git folder of a submodule, and git runs the
 * programs of its config at a fetch, a push or a status of the checkout. So
 * the index must hold no submodule, and the config must turn none on: with
 * such a key, git also goes into a submodule that only a new commit has.
 *
 * A push to a local repository runs the hooks of that repository, so no
 * remote may be a path that the agent can write.
 */
export async function holdsGrant(
  folder: string,
  command: string,
): Promise<boolean> {
  try {
    if (!holdsCommand(command)) return false
    if ((await realpath(folder)) !== folder) return false
    const found = findRepository(folder)
    if (found === null || found === "none" || found.top !== folder) return false
    const modules = submodulePaths(folder, found.gitDir)
    if (modules === null || modules.length > 0) return false
    if (!(await holdsNoKey(folder, SUBMODULE_KEYS))) return false
    if (!(await holdsNoInnerRemote(folder, GIT.test(command)))) return false
    // Git 2.54 runs a hook of the config beside those of the hooks folder.
    if (!(await holdsNoKey(folder, HOOK_LIST))) return false
    const named = await hooksPath(folder)
    if (!named.read) return false
    if (named.path !== null && !isAbsolute(named.path)) return false
    const hooks = named.path ?? join(found.common, "hooks")
    return !inWorkTree(folder, hooks) && (await holdsNoHook(hooks))
  } catch {
    return false
  }
}

/** The config keys that take git into a submodule outside the index. */
const SUBMODULE_KEYS = [
  "config",
  "--name-only",
  "--get-regexp",
  String.raw`^(submodule\..*|push\.recursesubmodules)$`,
]

/**
 * True when the config, the global one too, holds no key that `list` finds.
 * Git then ends with the code 1.
 */
async function holdsNoKey(folder: string, list: readonly string[]) {
  return (await git(folder, list)).code === 1
}

/** The config keys that name a remote, or give its address in place. */
const TARGET_KEYS = [
  "config",
  "--null",
  "--get-regexp",
  String.raw`^(branch\..*\.(remote|pushremote)|remote\.pushdefault)$`,
]

/** One line of `git remote -v`: a name, a tab, an address and its use. */
const REMOTE_LINE = /^([^\t]+)\t(.*) \((?:fetch|push)\)(?: \[.*\])?$/

/**
 * True when no remote of the checkout is a path that the agent can write.
 * `git remote -v` gives each address as git uses it, with the `insteadOf` and
 * `pushInsteadOf` of each config. A branch can name an address in place of a
 * remote, and git takes a name that no remote has as a path too. So with
 * `origin`, for a git command, there must be a remote of that name.
 */
async function holdsNoInnerRemote(
  folder: string,
  origin: boolean,
): Promise<boolean> {
  const names = new Set<string>()
  const addresses: string[] = []
  const list = await textOf(folder, ["remote", "-v"])
  if (list.code !== 0) return false
  for (const line of list.text.split("\n")) {
    if (line === "") continue
    const [, name, address] = REMOTE_LINE.exec(line) ?? []
    if (name === undefined || address === undefined) return false
    names.add(name)
    addresses.push(address)
  }
  if (origin && !names.has("origin")) return false
  const targets = await textOf(folder, TARGET_KEYS)
  if (targets.code !== 0 && targets.code !== 1) return false
  for (const entry of targets.text.split("\0")) {
    const target = entry.slice(entry.indexOf("\n") + 1)
    if (target !== "" && !names.has(target)) addresses.push(target)
  }
  return addresses.every((address) => {
    const path = localPath(address, homedir())
    if (path === false) return false
    // `.` is the checkout itself, whose hooks the rule reads.
    return (
      path === null ||
      resolve(folder, path) === folder ||
      !inWorkTree(folder, path)
    )
  })
}

/** The whole output of one git call: a checkout can have many branches. */
async function textOf(folder: string, args: readonly string[]) {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let text = ""
  const { code } = await git(folder, args, {
    onStdout: (chunk) => {
      text += decoder.decode(chunk, { stream: true })
    },
  })
  return { code, text: text + decoder.decode() }
}

/** True when the agent can write the path: in the folder, not in its `.git`. */
function inWorkTree(folder: string, path: string): boolean {
  const own = join(folder, ".git")
  const text = resolve(folder, path)
  return [text, realPath(text)].some(
    (one) => covers(folder, one) && !covers(own, one),
  )
}

/** The path with each link followed, or as it is when nothing is there. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/**
 * True when the hooks folder is missing, or holds only the samples of git. A
 * link that leads nowhere holds hooks as soon as its target exists.
 */
async function holdsNoHook(path: string): Promise<boolean> {
  try {
    const names = await readdir(path)
    return names.every((name) => name.endsWith(".sample"))
  } catch {
    return lstat(path).then(
      () => false,
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
    )
  }
}
