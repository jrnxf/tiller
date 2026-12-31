// The paths of the programs that the runner itself runs, outside the
// sandbox of an agent. Bun finds a bare program name in the `PATH` that the
// runner started with, or in the `PATH` of `env` when a call passes one
// (measured with Bun 1.4.3). The runner puts the `PATH` of the owner's login
// shell in its environment (`runner/main.ts`), and a start from a terminal
// keeps the `PATH` of that terminal. Such a `PATH` names folders that an
// agent can write: an agent runs as the runner user, and a thread with no
// place folder runs in the home folder. So a `git` that an agent put in
// `~/.local/bin` would run as the runner, with no sandbox.
//
// A program that comes with the system runs from `SYSTEM_PATH` only. A
// program that the owner installs, such as git or gh, runs from a trusted
// folder of the `PATH` only (`trustedPath`): one whose real path is outside
// the home folder, the temp folders and the data folder, and no folder above
// it can be written by others. The owner may need
// a newer git than the one of the system, as for a repository in the
// reftable format. The limit of this rule: a program outside those folders
// that the runner user owns, such as one in `/opt/homebrew/bin`, is trusted
// as much as the runner user is.
import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join } from "node:path"

import { defaultDataFolder } from "../launchd/paths"

/** The folders of the programs that come with macOS and Linux. */
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

const found = new Map<string, string>()

/**
 * The absolute path of a program that comes with the system, found in
 * `SYSTEM_PATH` only. When it is not there, a path in /usr/bin that does not
 * exist, so a start fails as for a missing program.
 */
export function systemTool(name: string): string {
  const known = found.get(name)
  if (known !== undefined) return known
  const path = Bun.which(name, { PATH: SYSTEM_PATH })
  if (path === null) return join("/usr/bin", name)
  found.set(name, path)
  return path
}

function real(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** `path` for a text, with its real path after it when a link leads elsewhere. */
export function shownPath(path: string, file = real(path)): string {
  return file === null || file === path ? path : `${path} (real path ${file})`
}

/**
 * The real paths of the folders that an agent can write: the home folder,
 * the temp folders (with `/var/tmp`), `/Users/Shared`, `$XDG_RUNTIME_DIR`
 * and the data folder. On macOS `/tmp` and `/var` are links to `/private`,
 * so each one is a real path, as is each path it is compared with. This list
 * is a fast path: the real guard is the rule on the folders above a folder
 * in `trustedFolder`, which also covers a shared folder that is not listed.
 */
function writable(): string[] {
  const folders = [
    homedir(),
    tmpdir(),
    process.env.TMPDIR,
    "/tmp",
    "/private/tmp",
    "/var/folders",
    "/var/tmp",
    "/Users/Shared",
    process.env.XDG_RUNTIME_DIR,
    process.env.TILLER_RUNNER_DATA ?? defaultDataFolder(),
  ]
  return folders.flatMap((folder) => {
    if (folder === undefined || folder === "") return []
    const path = real(folder) ?? folder
    // A home folder of `/` would hold each folder, so it counts as none.
    return path === "/" ? [] : [path]
  })
}

/** Whether `path` is `folder` or in it, by whole path segments. */
function inside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`)
}

/**
 * The real path of a folder that no agent can write, else null: absolute,
 * owned by root or by the runner user, and outside each folder of
 * `writable()`. Neither the folder nor any folder above its real path may be
 * writable by others, with or without the sticky bit. In a shared folder
 * such as `/Library/Caches` or `/dev/shm`, an agent can make a folder of its
 * own, and a link from the home folder can point there.
 *
 * It does not check group write, on purpose, nor the owner of a tool file
 * (`trustedTool`): a file that another local user owns is trusted, the same
 * kind of gap. Homebrew makes the `bin`, `Cellar`, `Caskroom` and `opt`
 * folders of `/opt/homebrew` mode 775 (`/opt/homebrew` itself is 755), owned
 * by the runner user and the admin group. Measured on one Mac on 2026-12-23: a
 * group check refused 7 of the 9 owner tools found there (gh, codex, claude,
 * bun, git-lfs, opencode, docker), and git fell back to the one of the
 * system. On a Mac with no Homebrew, it refuses each link in `/usr/local/bin`
 * that points into `/Applications` (root:admin 775), such as docker. `/cores`
 * (root:admin 1775) is the same case. Such a check guards only against the
 * other members of the group, not against an agent: an agent runs as the
 * runner user, which can already write a folder that it owns. On Linux, a
 * folder such as `/nix/store` (root:nixbld 1775) is writable by a group that
 * the runner user is not in. Issue 26 of the runner spec names these folders.
 */
function trustedFolder(folder: string, out: string[]): string | null {
  if (!isAbsolute(folder)) return null
  const path = real(folder)
  if (path === null || out.some((root) => inside(path, root))) return null
  try {
    for (let above = path; ; above = dirname(above)) {
      if ((statSync(above).mode & 0o002) !== 0) return null
      if (above === dirname(above)) break
    }
    const info = statSync(path)
    const owner = info.uid === 0 || info.uid === process.getuid?.()
    return info.isDirectory() && owner && (info.mode & 0o002) === 0
      ? path
      : null
  } catch {
    return null
  }
}

/**
 * Whether `file`, a real path, is a program that no agent can write: its
 * folder is trusted (`trustedFolder`), and others cannot write the file
 * itself. A file that others can write in a trusted folder could be changed
 * by any user, the agent among them.
 */
function trustedTool(file: string, out: string[]): boolean {
  if (trustedFolder(dirname(file), out) === null) return false
  try {
    return (statSync(file).mode & 0o002) === 0
  } catch {
    return false
  }
}

/**
 * The trusted folders of `path`, as real paths, then the system folders. The
 * `PATH` of each git and gh call, so a program that git or gh runs, such as
 * ssh or a credential helper, comes from a trusted folder too.
 */
export function trustedPath(path = process.env.PATH): string {
  const out = writable()
  const folders = [...(path ?? "").split(":"), ...SYSTEM_PATH.split(":")]
  const kept = new Set<string>()
  for (const folder of folders) {
    const trusted = trustedFolder(folder, out)
    if (trusted !== null) kept.add(trusted)
  }
  return [...kept].join(":")
}

const told = new Set<string>()

/**
 * The real path of a program that the owner installs, such as git, gh or an
 * agent, in a trusted folder of `path`, else null. Others must not be able to
 * write the file itself (`trustedTool`). The file is checked by
 * its real path, and that path is the one to run, so a link that an agent
 * points elsewhere later does not change what runs. It looks again at each
 * call, as the owner can install a program while the runner runs. When the
 * program is only in a folder that an agent can write, it logs that once.
 */
export function findOwnerTool(
  name: string,
  path = process.env.PATH,
): string | null {
  if (name.includes("/")) return null
  const out = writable()
  for (const folder of trustedPath(path).split(":")) {
    if (folder === "") continue
    const hit = Bun.which(name, { PATH: folder })
    const file = hit === null ? null : real(hit)
    if (file !== null && trustedTool(file, out)) return file
  }
  const skipped = Bun.which(name, { PATH: path ?? "" })
  if (skipped !== null && !told.has(skipped)) {
    told.add(skipped)
    console.warn(
      `runner: ${refusedReason(name)} So the runner does not run the one at ${skipped}.`,
    )
  }
  return null
}

/**
 * Why no trusted program was found for `subject`, then where to install it.
 * The first sentence holds for each case that `trustedFolder`, `trustedTool`
 * and `findOwnerTool` refuse. `other` adds one more way out at the end.
 */
export function refusedReason(subject: string, other?: string): string {
  const way = other === undefined ? "" : `, ${other}`
  return `${subject} was not found on the PATH as a program that the runner trusts. Install it in a folder such as /usr/local/bin or /opt/homebrew/bin, outside your home folder and the temp folders, that you or root own and that other users cannot write, nor any folder above it, as a file that other users cannot write${way}.`
}

/** The error of `ownerTool` when no trusted program has the name. */
export class MissingTool extends Error {}

/**
 * `findOwnerTool`, or a `MissingTool` with the reason when it finds none.
 * No fallback path: one in /usr/bin could be the file that it refused.
 */
export function ownerTool(name: string): string {
  const found = findOwnerTool(name)
  if (found === null) throw new MissingTool(refusedReason(`\`${name}\``))
  return found
}

/**
 * The real path of `path` when its real folder is trusted and others cannot
 * write the file (`trustedTool`), else null. The caller runs that real path,
 * so a link that an agent points elsewhere later does not change what runs.
 */
export function trustedFile(path: string): string | null {
  if (!isAbsolute(path)) return null
  const file = real(path)
  if (file === null) return null
  return trustedTool(file, writable()) ? file : null
}

/** The most interpreters in a row, as in Linux. */
const MAX_INTERPRETERS = 4

/** The `#!` line of a file, with no `#!`, else null. */
function shebang(file: string): string | null {
  let fd: number
  try {
    fd = openSync(file, "r")
  } catch {
    return null
  }
  try {
    const head = Buffer.alloc(256)
    const size = readSync(fd, head, 0, head.length, 0)
    if (size < 2 || head[0] !== 0x23 || head[1] !== 0x21) return null
    const text = head.subarray(2, size).toString("utf8")
    const end = text.indexOf("\n")
    return (end === -1 ? text : text.slice(0, end)).trim()
  } finally {
    closeSync(fd)
  }
}

/**
 * How the owner starts this copy of a program in a terminal: its name when the
 * PATH finds the same file, else its path. Another copy can work where this
 * one fails.
 */
export function terminalCommand(name: string, file: string): string {
  const first = Bun.which(name, { PATH: process.env.PATH ?? "" })
  if (first !== null && real(first) === real(file)) return name
  return /^[\w./-]+$/.test(file) ? file : `'${file.replaceAll("'", `'\\''`)}'`
}

/**
 * The command that runs `file`, the real path of a program that the owner
 * installs. The caller checks that its folder is trusted (`findOwnerTool`,
 * `trustedFile`). A script that starts with `#!` names its interpreter, and
 * the system looks up a name after `/usr/bin/env` on the `PATH` of the
 * child, which can name a folder that an agent writes. So the runner finds
 * the interpreter itself:
 * - `#!/usr/bin/env [-S] name ...`: `name` from a trusted folder of `path`
 *   (`findOwnerTool`), with its words after it
 * - `#!/abs/interpreter word`: the interpreter must be in a trusted folder,
 *   and the rest of the line is one word, as in Linux
 *
 * The `#!` line comes from `file` itself, and the command names that same
 * path and the real path of each interpreter. So a link that an agent swaps
 * after the check does not change what runs. A program that does not exist
 * has no `#!` line, so it gives `[file]`, and a start fails as for a missing
 * program. Any other case throws, with the reason for the owner.
 */
export function scriptCommand(file: string, path = process.env.PATH): string[] {
  return resolveScript(file, path, writable(), 0)
}

function resolveScript(
  file: string,
  path: string | undefined,
  out: string[],
  depth: number,
): string[] {
  // The caller gives the real path of the program, already checked, so it
  // is read and run as it is. Each interpreter is checked here.
  const found = depth === 0 ? file : isAbsolute(file) ? real(file) : null
  // Only an interpreter can be null here. One that does not exist yet could
  // be made after the check.
  if (found === null) {
    throw new Error(
      `The interpreter ${file} was not found, so the runner does not run it.`,
    )
  }
  if (depth > 0 && !trustedTool(found, out)) {
    throw new Error(
      `${shownPath(file, found)} is in a folder that the runner does not trust, such as your home folder, a temp folder or its data folder, or other users can write the file, so the runner does not run it.`,
    )
  }
  const line = shebang(found)
  if (line === null) return [found]
  if (depth >= MAX_INTERPRETERS) {
    throw new Error(`${file} names too many interpreters in a row.`)
  }
  const [interpreter = "", ...words] = line.split(/[ \t]+/)
  if (!isAbsolute(interpreter)) {
    throw new Error(
      `The interpreter of ${file} is not an absolute path, so the runner does not run it.`,
    )
  }
  if (basename(interpreter) !== "env") {
    const rest = line.slice(interpreter.length).trim()
    return [
      ...resolveScript(interpreter, path, out, depth + 1),
      ...(rest === "" ? [] : [rest]),
      found,
    ]
  }
  // The env program is checked, then left out: the runner does its look-up.
  resolveScript(interpreter, path, out, depth + 1)
  const args = words[0] === "-S" ? words.slice(1) : words
  const [name = "", ...flags] = args
  if (name === "" || name.startsWith("-") || name.includes("=")) {
    throw new Error(
      `The #! line of ${file} uses an env option that the runner does not know, so the runner does not run it.`,
    )
  }
  const named = isAbsolute(name) ? name : findOwnerTool(name, path)
  if (named === null) {
    throw new Error(refusedReason(`The interpreter ${name} of ${file}`))
  }
  return [...resolveScript(named, path, out, depth + 1), ...flags, found]
}
