// Where a lasting grant of Codex can hold (more drivers spec, issue 07).
// Codex keeps the grant for the text of the command and of the folder, and
// looks at neither again. So the folder must be one in which the agent, in
// its sandbox, cannot change where a push goes or what git runs with it.
import { lstatSync } from "node:fs"
import { lstat, readdir, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"

import { git, HOOK_LIST, hooksPath } from "../../github/git"
import {
  findRepository,
  localPath,
  submodulePaths,
} from "../../repositories/git-config"
import { covers, follow } from "../../repositories/path"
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
 *
 * `env` holds the variables of the command (`holdsEnvironment`). Each git call
 * gets them too, so it reads the config that the command will read.
 */
export async function holdsGrant(
  folder: string,
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    if (!holdsCommand(command)) return false
    if (!holdsEnvironment(folder, env)) return false
    if ((await realpath(folder)) !== folder) return false
    const found = findRepository(folder)
    if (found === null || found === "none" || found.top !== folder) return false
    const modules = submodulePaths(folder, found.gitDir)
    if (modules === null || modules.length > 0) return false
    if (!(await holdsNoKey(folder, SUBMODULE_KEYS, env))) return false
    if (!(await holdsConfig(folder, env))) return false
    if (!(await holdsNoInnerRemote(folder, GIT.test(command), env)))
      return false
    // Git 2.54 runs a hook of the config beside those of the hooks folder.
    if (!(await holdsNoKey(folder, HOOK_LIST, env))) return false
    const named = await hooksPath(folder, env)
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
async function holdsNoKey(
  folder: string,
  list: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  return (await git(folder, list, { env })).code === 1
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
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const names = new Set<string>()
  const addresses: string[] = []
  const list = await textOf(folder, ["remote", "-v"], env)
  if (list.code !== 0) return false
  for (const line of list.text.split("\n")) {
    if (line === "") continue
    const [, name, address] = REMOTE_LINE.exec(line) ?? []
    if (name === undefined || address === undefined) return false
    names.add(name)
    addresses.push(address)
  }
  if (origin && !names.has("origin")) return false
  const targets = await textOf(folder, TARGET_KEYS, env)
  if (targets.code !== 0 && targets.code !== 1) return false
  for (const entry of targets.text.split("\0")) {
    const target = entry.slice(entry.indexOf("\n") + 1)
    if (target !== "" && !names.has(target)) addresses.push(target)
  }
  return addresses.every((address) => {
    const path = localPath(address, env["HOME"] || homedir())
    if (path === false) return false
    // `.` is the checkout itself, whose hooks the rule reads.
    return (
      path === null ||
      resolve(folder, path) === folder ||
      !inWorkTree(folder, path)
    )
  })
}

/** Every entry of the git config that a command sees, after its file. */
const WHOLE_CONFIG = [
  "config",
  "--includes",
  "--show-origin",
  "--null",
  "--list",
]

/**
 * The config keys that say nothing about a program or a file for a push.
 * `holdsNoInnerRemote` reads the addresses. The first two name the checkout.
 */
const QUIET_KEYS =
  /^(?:safe\.directory$|maintenance\.repo$|(?:alias|branch|url)\.|remote\..*\.(?:url|pushurl|fetch|push)$)/

/** The config keys that name a program that a fetch or a push can run. */
const PROGRAM_KEYS =
  /(?:command|helper|askpass|gitproxy|program|pack|fsmonitor)$/

/**
 * True when no file of the git config is in the work tree, and no value names
 * a path there. The config of the owner can come from the thread folder, as in
 * a repository of dotfiles, and the agent then picks the program of a push.
 */
async function holdsConfig(
  folder: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const home = env["HOME"] || homedir()
  const list = await textOf(folder, WHOLE_CONFIG, env)
  if (list.code !== 0) return false
  const parts = list.text.split("\0")
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const origin = parts[index] ?? ""
    const entry = parts[index + 1] ?? ""
    const file = origin.startsWith("file:") ? origin.slice(5) : null
    if (file !== null && inWorkTree(folder, file)) return false
    const end = entry.indexOf("\n")
    if (end === -1) continue
    const key = entry.slice(0, end)
    const value = entry.slice(end + 1)
    if (QUIET_KEYS.test(key)) continue
    if (PROGRAM_KEYS.test(key) && runsInside(folder, home, value, env)) {
      return false
    }
    if (value.includes(folder + sep)) return false
    // A plain word is no path here: `main` can be a branch and a folder.
    const paths = [value, ...value.split(WORDS)].filter((w) => w.includes("/"))
    if (paths.some((w) => /^[/~]/.test(w) && leadsInside(folder, home, w))) {
      return false
    }
    // Git skips a file that is not there yet, so the list does not show it.
    const included = /^include(?:if\..*)?\.path$/.test(key)
    if (included && file !== null && !/^[/~]/.test(value)) {
      if (inWorkTree(folder, `${dirname(file)}/${value}`)) return false
    }
  }
  return true
}

/** The whole output of one git call: a checkout can have many branches. */
async function textOf(
  folder: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let text = ""
  const { code } = await git(folder, args, {
    env,
    onStdout: (chunk) => {
      text += decoder.decode(chunk, { stream: true })
    },
  })
  return { code, text: text + decoder.decode() }
}

/**
 * The variables that name a folder that the agent can write by design, or
 * that say where the runner started. No program loads code by them.
 */
const PLAIN = new Set(["TMPDIR", "PWD", "OLDPWD"])

/**
 * The variables that hold a list of folders or files, such as `PATH`,
 * `LD_LIBRARY_PATH` and `PERL5LIB`. An empty or a relative entry counts from
 * the folder of the command, and the agent can make a file that is not there
 * yet. No program loads code by the four after them. Homebrew and Nix put
 * such an entry in the first three, and a Linux desktop puts the number of a
 * virtual terminal in `WINDOWPATH`.
 */
const PATH_LIST = /(?:PATH|LIB)$|^(?:LD|DYLD)_|^BASH_ENV$/
const HARMLESS_LIST = new Set(["MANPATH", "INFOPATH", "NIX_PATH", "WINDOWPATH"])

/** The variables that name a program for git, ssh or the shell. */
const PROGRAM = /^(?:GIT|SSH)_|(?:EDITOR|PAGER|VISUAL|SHELL|ASKPASS)$|^ENV$/

/** A value that a shell turns into another text, such as `$PWD/ssh`. */
const EXPANDS = /\$\{?(?:OLD)?PWD|\$\(|`/

/** The files in the home folder that a login shell, `git` or `ssh` reads. */
const HOME_FILES = [
  ".gitconfig",
  ".profile",
  ".bash_profile",
  ".bash_login",
  ".bashrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".zshrc",
  join(".ssh", "config"),
]

/** The programs of `PATH` that a push starts by their plain name. */
const PUSH_PROGRAMS = ["git", "ssh", "sh", "bash", "zsh"]

/**
 * True when no variable of a command, no start file of its shell, of `git` or
 * of `ssh`, and none of these programs on `PATH`, leads to a path that the
 * agent can write. Else the agent could write the program that the variable
 * names (`GIT_SSH_COMMAND`, `PATH`, `BASH_ENV`), and a granted command would
 * run it outside the sandbox. Each variable counts, so a new one needs no line
 * here. Known limits: the text of a start file is not read, so it can load
 * another file or change `PATH`, and no other program on `PATH` is followed.
 */
function holdsEnvironment(folder: string, env: NodeJS.ProcessEnv): boolean {
  const home = env["HOME"] || homedir()
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || PLAIN.has(name)) continue
    if (EXPANDS.test(value) || value.includes(folder + sep)) return false
    const listed = value.split(":")
    // An empty value is no list, but an empty `PATH` is the folder itself.
    const list = PATH_LIST.test(name) && !HARMLESS_LIST.has(name)
    const none = value === "" && name !== "PATH"
    if (list && !none && !listed.every((one) => isAbsolute(one))) return false
    if (PROGRAM.test(name) && runsInside(folder, home, value, env)) return false
    const words = value.split(WORDS)
    for (const word of new Set([...listed, ...words])) {
      if (word !== "" && leadsInside(folder, home, word)) return false
    }
  }
  const folders = (env["PATH"] ?? "").split(":").filter((one) => one !== "")
  const programs = [...PUSH_PROGRAMS, basename(env["SHELL"] || "sh")]
  for (const from of folders) {
    for (const name of programs) {
      if (inWorkTree(folder, join(from, name))) return false
    }
  }
  const configs = env["XDG_CONFIG_HOME"] || join(home, ".config")
  if (inWorkTree(folder, join(configs, "git", "config"))) return false
  return [home, env["ZDOTDIR"] || home].every((from) =>
    HOME_FILES.every((name) => !inWorkTree(folder, join(from, name))),
  )
}

/** What ends a word in a value: an address or a shell can hold each of them. */
const WORDS = /[\s:;,="'|&()<>!]+/

/** The text that a shell can take for a variable: `${X:-text}`, `${X+text}`. */
const GIVEN = /\$\{\w+:?[-=+]([^{}]*)\}/g

/**
 * True when the text that names a program leads to a path that the agent can
 * write: in the work tree, a relative path, since the agent can make a file
 * there, or a path with a variable that can lead there. `$HOME` is known. The
 * same rule holds for the text that `${X:-text}` gives, and for the value that
 * `env` has for a variable in the text. A shell expands that value no further.
 * A variable such as `$1` gets its value from another word, which has its own
 * check.
 */
function runsInside(
  folder: string,
  home: string,
  value: string,
  env: NodeJS.ProcessEnv,
): boolean {
  const text = value.replace(/\$HOME\b|\$\{HOME\}/g, () => home)
  if (text.includes("`") || text.includes(folder + sep)) return true
  // Each command or expression in the text becomes a plain `$`.
  const flat = text
    .replace(/\$\([^()]*\)/g, () => "$")
    .replace(/\$\{[^{}]*\}/g, () => "$")
  if (/\$[({]/.test(flat)) return true
  for (const [, given = ""] of text.matchAll(GIVEN)) {
    if (runsInside(folder, home, given, env)) return true
  }
  for (const [, name = ""] of text.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
    if (runsInside(folder, home, env[name] ?? "", {})) return true
  }
  const pathsOf = (from: string) =>
    from
      .split(WORDS)
      .filter((word) => word.includes("/"))
      .map((word) => (word.startsWith("~/") ? home + word.slice(1) : word))
  const inside = (path: string) => isAbsolute(path) && inWorkTree(folder, path)
  if (pathsOf(text).some(inside)) return true
  return pathsOf(flat).some((path) => {
    if (!isAbsolute(path) || inside(path)) return true
    const [known = "", ...open] = path.split("$")
    const from = known.slice(0, known.lastIndexOf(sep) + 1)
    return (
      open.length > 0 && follow(from).ways.some((one) => covers(one, folder))
    )
  })
}

/**
 * True when the word of a variable is a path that the agent can write. A
 * relative one is a path only when it starts with `./` or `../` or when the
 * folder holds it: most words name no file.
 */
function leadsInside(folder: string, home: string, word: string): boolean {
  if (word === "~" || word.startsWith("~/")) {
    return inWorkTree(folder, home + word.slice(1))
  }
  if (isAbsolute(word)) return inWorkTree(folder, word)
  if (/^\.\.?(?:\/|$)/.test(word)) return true
  return lstatSync(join(folder, word), { throwIfNoEntry: false }) !== undefined
}

/**
 * True when the agent can write the path, or a link on the way to it: in the
 * folder, not in its `.git`.
 */
function inWorkTree(folder: string, path: string): boolean {
  const own = join(folder, ".git")
  // No `resolve`: it drops `<link>/..` as text.
  return follow(isAbsolute(path) ? path : folder + sep + path).ways.some(
    (one) => covers(folder, one) && !covers(own, one),
  )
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
