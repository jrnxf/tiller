// Where a lasting grant of Codex can hold (more drivers spec, issue 07).
// Codex keeps the grant for the text of the command and of the folder, and
// looks at neither again. So the folder must be one in which the agent, in
// its sandbox, cannot change where a push goes or what git runs with it.
import { realpathSync } from "node:fs"
import { lstat, readdir, realpath } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"

import { git, HOOK_LIST, hooksPath } from "../../github/git"
import { findRepository, submodulePaths } from "../../repositories/git-config"
import { covers } from "../../repositories/path"

/**
 * True when the folder of a thread is its own real path and the root of its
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
 */
export async function holdsGrant(folder: string): Promise<boolean> {
  try {
    if ((await realpath(folder)) !== folder) return false
    const found = findRepository(folder)
    if (found === null || found === "none" || found.top !== folder) return false
    const modules = submodulePaths(folder, found.gitDir)
    if (modules === null || modules.length > 0) return false
    if (!(await holdsNoKey(folder, SUBMODULE_KEYS))) return false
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
