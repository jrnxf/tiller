// The git hooks of a checkout: the folder that git runs them from, and
// whether a push runs one. Codex and Claude read them before a lasting
// answer to a push (`drivers/codex/steady.ts`, `drivers/claude/driver.ts`).
import { access, constants } from "node:fs/promises"
import { isAbsolute, join, sep } from "node:path"

import { git, gitFolders, hooksPath } from "./git"

/**
 * The folder that git runs the hooks of a checkout from, or null when it is
 * not known (`hooksPath`). `top` is the root of the work tree, where a
 * relative `core.hooksPath` starts, and `common` is the shared git folder. An
 * `:(optional)` path with nothing at it gives null too: git takes it as soon
 * as it exists. `env` goes over the environment of the runner.
 */
export async function hooksFolder(
  top: string,
  common: string,
  env?: NodeJS.ProcessEnv,
): Promise<string | null> {
  const named = await hooksPath(top, env)
  if (!named.read || named.path?.startsWith(":(optional)")) return null
  if (named.path === null) return join(common, "hooks")
  // No `join`: it drops `<link>/..` as text.
  return isAbsolute(named.path) ? named.path : top + sep + named.path
}

/**
 * Finds the config keys that take git into a submodule. A push with
 * `push.recurseSubmodules` or `submodule.recurse` also pushes the submodules,
 * and each one runs its own hooks.
 */
export const SUBMODULE_KEYS = [
  "config",
  "--name-only",
  "--get-regexp",
  String.raw`^(submodule\..*|push\.recursesubmodules)$`,
]

/** The hooks that a push runs on the side that pushes. */
const PUSH_HOOKS = ["pre-push", "reference-transaction"]

/** Finds a hook of the config (git 2.54) that runs at a push. */
const PUSH_HOOK_LIST = [
  "config",
  "--null",
  "--get-regexp",
  String.raw`^hook\..*\.event$`,
  `^(${PUSH_HOOKS.join("|")})$`,
]

/**
 * True when `git push` in `folder` runs a hook, or when git does not say. As
 * for git, a hook is a file with the exact name that the user can execute, so
 * a sample is none. A hook of the config counts when it is turned off too, and
 * so does each key of a submodule, whatever its value.
 */
export async function runsPushHook(folder: string): Promise<boolean> {
  const [found, ...listed] = await Promise.all([
    gitFolders(folder),
    git(folder, PUSH_HOOK_LIST).catch(() => null),
    git(folder, SUBMODULE_KEYS).catch(() => null),
  ])
  // The code 1 says that no key matches.
  if (found === null || listed.some((list) => list?.code !== 1)) return true
  const hooks = await hooksFolder(found.top, found.common)
  if (hooks === null) return true
  // No `join`, as in `hooksFolder`.
  const active = await Promise.all(
    PUSH_HOOKS.map((name) =>
      access(hooks + sep + name, constants.X_OK).then(
        () => true,
        () => false,
      ),
    ),
  )
  return active.includes(true)
}
