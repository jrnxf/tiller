// The path rule of the trust mark (runner spec 5.11). The store's first-start
// step and the repository list share it.
import { quotedName } from "@jrnxf/tiller/chat/protocol"
import { createHash } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path"

import {
  configPaths,
  configWorkTree,
  findRepository,
  readConfig,
  submodulePaths,
  type Setting,
  type ShellSetting,
} from "./git-config"
import { aclWrite, ownedAlone, stickyKeeps, type Seen } from "./owner"

import type { CommandPin } from "../store/approved-commands"

/**
 * True when a mark on `mark` covers `path`: the same folder, or a folder
 * below it. A folder above is a whole part of the path, so `/a/b` covers
 * `/a/b/c` and not `/a/bc`. Both are real paths.
 */
export function covers(mark: string, path: string): boolean {
  if (path === mark) return true
  const prefix = mark.endsWith(sep) ? mark : mark + sep
  return path.startsWith(prefix)
}

/**
 * The real path of an absolute path of a folder that exists, or null. It
 * follows each link and `..`, and gives the case of the names on the disk.
 */
export function realFolder(folder: string): string | null {
  if (!isAbsolute(folder)) return null
  try {
    const real = realpathSync.native(folder)
    return statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

/** The home folder, at its real path. */
export function realHome(): string {
  return realFolder(homedir()) ?? homedir()
}

/**
 * The most entries that the rule reads below the `.claude` folders, the git
 * hooks, a `core.hooksPath`, each `.git` that git goes past and each folder
 * that a command names, in one check. A tree with more is not
 * trusted: the check runs before each turn, and a mark is for a repository,
 * not a disk.
 */
export const LOADED_LIMIT = 3000

/** The most links that one path may pass, as the limit of the kernel. */
const MAX_HOPS = 40

/**
 * Why the trust rule refuses a folder, with the path that failed. `home`: a
 * mark there would cover the home folder. `outside`: the first start marks
 * only a folder below the home folder, and not in `~/Library`,
 * `~/Downloads` or a dot folder. `temp`: the path is in the temp folder or
 * holds it. `owner`: another user owns the path. `writable`: another user
 * can write it by its mode bits. `acl`: an ACL lets another user write the
 * folder, a folder above it or a file that the check read. `unreadable`:
 * the runner cannot read the path, or a link there loops or leads nowhere.
 * `name`: a name is not valid UTF-8. `many`: the folder holds more entries
 * that Claude Code or git loads than the check reads (`LOADED_LIMIT`).
 * `git`: another part of the git setup failed, such as a pointer file.
 */
export type Failure = {
  reason:
    | "home"
    | "outside"
    | "temp"
    | "owner"
    | "writable"
    | "acl"
    | "unreadable"
    | "name"
    | "many"
    | "shared"
    | "slow"
    | "config"
    | "git"
  path: string
}

/** The cause of a refusal, as the text of the owner gives it. */
export function failureText(failure: Failure): string {
  // A name in the path can hold a line break or a bidi control.
  const path = quotedName(failure.path)
  switch (failure.reason) {
    case "home":
      return `${path} is the home folder or a folder above it, and a mark there trusts too much. Trust the folder of one project.`
    case "outside":
      return `${path} is not a folder of the owner's work below the home folder.`
    case "temp":
      return `${path} is in the temp folder or holds it, and each sandboxed agent can write there. Move the project out of the temp folder.`
    case "owner":
      return `another user owns ${path}. Move the project to a folder that the runner's user owns, or make that user its owner, then try again.`
    case "writable":
      return `another user can write ${path}. Remove the write bits of the group and of others, such as with chmod go-w, then try again.`
    case "shared":
      return `another user can write ${path}, a folder of root that is shared on purpose. Move the project to a folder that only the runner's user can write.`
    case "acl":
      return `an ACL lets another user write ${path}, a folder above it or a file in it. Remove that ACL entry, then try again.`
    case "unreadable":
      return `the runner cannot read ${path}, or a link there loops or leads nowhere.`
    case "name":
      return `${path} holds a name that is not valid UTF-8. Rename it, then try again.`
    case "many":
      return `${path} holds more than ${LOADED_LIMIT} entries that Claude Code or git loads, and the check reads no more.`
    case "slow":
      return `the check of the submodules of ${path} took more than ${SUBMODULE_MS / 1000}s and stopped.`
    case "config":
      return `the runner cannot read the git config of ${path}, or it holds a key that the check does not take.`
    case "git":
      return `a part of the git setup of ${path} failed the check, or took too long, such as a git folder or a pointer file.`
  }
}

/**
 * Keeps the first cause of a refusal in the check, and gives false. The
 * first one is the cause: each check stops at its first false.
 */
function fail(check: Check, reason: Failure["reason"], path: string): false {
  check.failed ??= { reason, path }
  return false
}

/**
 * `ownedAlone` for the path `path`, which keeps the cause when it is false:
 * another user owns it, or can write it.
 */
function alone(
  path: string,
  stat: Stats,
  root: boolean,
  check: Check,
): boolean {
  if (ownedAlone(stat, root)) return true
  const uid = process.getuid?.()
  const owner =
    uid !== undefined && stat.uid !== uid && !(root && stat.uid === 0)
  if (owner) return fail(check, "owner", path)
  // The owner takes the write bits only of a folder of its own: a folder
  // of root that each user can write, such as /private/tmp, is shared on
  // purpose.
  return fail(check, stat.uid === uid ? "writable" : "shared", path)
}

/**
 * The state of one check: each path that it read, for the ACL read
 * (`aclWrite`), how many entries it may still read (`LOADED_LIMIT`), and
 * each real folder that it found the owner's alone with each folder above,
 * and the temp folder as the disk spells it, with its device and inode, or
 * null for them when the check cannot read them. `writerOf` gives the
 * folder of a thread whose agent can write a real path (`WriterOf`), and
 * `writer` keeps the first one that the git check found, with `settings`,
 * each config key in a file that no thread can write that names a path
 * that it can write, with its file, or
 * null when it can write a path of the git folder, and `file`, the old
 * remote file that names a remote with no key, or null.
 * `root` is the root of the work tree of the repository of the thread,
 * from which the refusal names that file, or null. `main` is the work tree
 * that `core.worktree` of the common git folder of a linked worktree names
 * (`configWorkTree`), or null. `asks` gives each shell setting of each
 * config that the check read (`ConfigPaths`), with its state (`Ask`), and
 * `approved` gives the pins of an approval of the owner (`Approvals`).
 * `failed` keeps the first cause of a refusal (`fail`).
 */
type Check = {
  seen: Seen[]
  left: number
  chains: Set<string>
  temp: string
  tempId: Id | null
  writerOf: WriterOf
  writer: string | null
  settings: Setting[] | null
  file: string | null
  root: string | null
  main: string | null
  asks: Ask[]
  approved: Approvals
  failed: Failure | null
}

/**
 * The pins of the approval of one text of one key in one config file, at
 * its real path, or null when the owner did not approve it.
 */
export type Approvals = (
  file: string,
  key: string,
  value: string,
) => readonly CommandPin[] | null

const noApprovals: Approvals = () => null

/**
 * One path that a shell setting names, from one folder where it runs:
 * `kind` is what it is now, with the SHA-256 of a file as `hash`, which is
 * null for a path that no thread can write (`watched` false). `changed` is
 * true when a watched file or folder matches no pin of the approval.
 */
export type AskFile = {
  word: string
  path: string
  kind: "absent" | "file" | "folder" | "other"
  hash: string | null
  watched: boolean
  changed: boolean
}

/**
 * A shell setting with what the check found: `real`, the real path of its
 * config file, or null when it is not absolute or not there, `files`, and
 * `state`: `new` with no approval of the text, `changed` when a watched
 * path changed after it, `approved`, or `blocked` when no approval can
 * take it (`ShellSetting.blocked`, a path that is not a file, a folder or
 * absent, or no real path).
 */
export type Ask = ShellSetting & {
  real: string | null
  files: AskFile[]
  state: "new" | "changed" | "approved" | "blocked"
}

/**
 * The folder of a thread whose agent can write the real path `path`, or
 * null (`writerOf` in `thread-folders.ts`).
 */
export type WriterOf = (path: string) => string | null

const noWriter: WriterOf = () => null

/** The device and the inode of a folder, which name it in each spelling. */
type Id = { dev: bigint; ino: bigint }

function newCheck(
  writerOf: WriterOf = noWriter,
  approved: Approvals = noApprovals,
): Check {
  return {
    seen: [],
    left: LOADED_LIMIT,
    chains: new Set(),
    temp: spelled(resolve(tmpdir())),
    tempId: idOf(resolve(tmpdir())),
    writerOf,
    writer: null,
    settings: [],
    file: null,
    root: null,
    main: null,
    asks: [],
    failed: null,
    approved,
  }
}

/** The device and the inode of the path `path`, or null. */
function idOf(path: string): Id | null {
  try {
    const stats = statSync(path, { bigint: true })
    return { dev: stats.dev, ino: stats.ino }
  } catch {
    return null
  }
}

/**
 * True when the path `path` is in the temp folder, or on macOS in
 * `/private/var/folders`, the temp folders of the users (for a runner with
 * no `TMPDIR`, whose `tmpdir()` is `/tmp`). A sandbox that lets an agent
 * write the temp folder guards only a `.git` at its top, so the agent can
 * write each git folder, config, hook and program there, and git then runs
 * it outside the sandbox. It compares the paths as the disk spells them
 * (`spelled`): the macOS disk takes a name in another case, with a long s
 * or in another Unicode form, and `/var/folders` is `/private/var/folders`.
 * macOS gives no real path for a folder with no read bit, so the check also
 * finds the temp folder by its device and inode in each folder above the
 * path. When it cannot read them, the path counts as in the temp folder.
 */
function inTemp(path: string, check: Check): boolean {
  if (check.tempId === null) return true
  const real = spelled(path)
  if (covers(check.temp, real)) return true
  if (process.platform === "darwin" && covers("/private/var/folders", real)) {
    return true
  }
  return holdsId(real, check.tempId)
}

/**
 * True when the absolute path `real` or a folder above it has the device
 * and inode `id`, or when a folder on the way cannot be read. A missing
 * name at the end (`spelled`) is not a folder yet, so the walk goes past it.
 */
function holdsId(real: string, id: Id): boolean {
  for (let at = real; ; at = dirname(at)) {
    try {
      const stats = statSync(at, { bigint: true })
      if (stats.dev === id.dev && stats.ino === id.ino) return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "ENOENT" && code !== "ENOTDIR") return true
    }
    if (dirname(at) === at) return false
  }
}

/**
 * The absolute path `path` as the disk spells it: the real path of its
 * deepest folder that exists, with the names below it that are missing.
 */
function spelled(path: string): string {
  const missing: string[] = []
  let head = path
  for (;;) {
    try {
      return join(realpathSync.native(head), ...missing)
    } catch {
      const up = dirname(head)
      if (up === head) return path
      missing.unshift(basename(head))
      head = up
    }
  }
}

/**
 * True when the runner's user owns the real folder `real` and no other user
 * can write to it by its mode bits. Another user who could write it could
 * put a hook or a `CLAUDE.md` in it, or remove a folder in it and make it
 * again. It adds the folder to the ACL read.
 */
function ownFolder(real: string, check: Check): boolean {
  try {
    const stat = lstatSync(real)
    check.seen.push({ path: real, stat })
    if (!stat.isDirectory()) return fail(check, "unreadable", real)
    return alone(real, stat, false, check)
  } catch {
    return fail(check, "unreadable", real)
  }
}

/**
 * True when the real folder `real` and each folder above it are the
 * owner's alone: the runner's user or root owns each one, and no other user
 * can write it. Another user who could write one could swap a link or a
 * folder in it. A folder that others can write counts only when it keeps
 * the entry on the way from them (`stickyKeeps`): a root folder with the
 * sticky bit, and a root entry in it, as a home-manager link into
 * `/nix/store`. `below` is the entry in `real` that the check reads, when
 * there is one. It adds each folder to the ACL read. The cache holds only
 * folders that count on their own.
 */
function ownChain(
  real: string,
  check: Check,
  below: Stats | null = null,
): boolean {
  const walked: string[] = []
  let folder = real
  let entry = below
  for (;;) {
    if (check.chains.has(folder)) break
    let stat: Stats
    try {
      stat = lstatSync(folder)
    } catch {
      return fail(check, "unreadable", folder)
    }
    check.seen.push({ path: folder, stat })
    if (!stat.isDirectory()) return fail(check, "unreadable", folder)
    if (ownedAlone(stat, true)) walked.push(folder)
    else if (!stickyKeeps(stat, entry)) return alone(folder, stat, true, check)
    entry = stat
    const up = dirname(folder)
    if (up === folder) break
    folder = up
  }
  for (const one of walked) check.chains.add(one)
  return true
}

/**
 * Follows the parts `names` from the real folder `from`, one link at a
 * time, as the kernel does. Each folder that holds a link on the way, and
 * the folder of the end, must be the owner's alone with each folder above
 * it (`ownChain`): else another user could swap a link or the end, and the
 * next read would get their file. "missing" when nothing is at the path, no
 * link led there, and the last folder that the walk reached is the owner's
 * alone, so no other user can make the path. Null when a link leads nowhere
 * or a folder on the way is not the owner's, or when the walk reads a path
 * in the temp folder (`inTemp`): the git folder, a file that points to it,
 * an include, a hook folder or a program there, even a missing one, is one
 * that a sandboxed agent can write. Else the real path of the end and its
 * facts.
 */
function walk(
  from: string,
  names: string[],
  check: Check,
): Seen | "missing" | null {
  let folder = from
  let stat: Stats | null = null
  let hops = 0
  const left = names.filter((name) => name !== "")
  while (left.length > 0) {
    const name = left.shift() ?? ""
    if (name === ".") continue
    if (name === "..") {
      // The walk leaves a folder that it entered: another user who can
      // write it could swap the folder on the way out.
      if (!ownChain(folder, check)) return null
      folder = dirname(folder)
      stat = null
      continue
    }
    const next = join(folder, name)
    if (inTemp(next, check)) return fail(check, "temp", next) || null
    let found: Stats
    try {
      found = lstatSync(next)
    } catch {
      if (hops === 0) return ownChain(folder, check) ? "missing" : null
      return fail(check, "unreadable", next) || null
    }
    if (found.isSymbolicLink()) {
      hops += 1
      if (hops > MAX_HOPS) return fail(check, "unreadable", next) || null
      if (!ownChain(folder, check, found)) return null
      let to: string
      try {
        to = readlinkSync(next)
      } catch {
        return fail(check, "unreadable", next) || null
      }
      if (isAbsolute(to)) folder = sep
      left.unshift(...to.split(sep).filter((part) => part !== ""))
      continue
    }
    if (left.length > 0 && !found.isDirectory()) {
      return fail(check, "unreadable", next) || null
    }
    folder = next
    stat = found
  }
  if (stat === null) {
    try {
      stat = lstatSync(folder)
    } catch {
      return fail(check, "unreadable", folder) || null
    }
  }
  if (!ownChain(dirname(folder), check, stat)) return null
  return { path: folder, stat }
}

/**
 * The file or folder at `path`, by its target when it is a link (`walk`).
 * The folder of `path` is a real path that the check holds.
 */
function target(path: string, check: Check): Seen | "missing" | null {
  return walk(dirname(path), [basename(path)], check)
}

/**
 * The file or folder that the path `named` gives, absolute or relative to
 * the real folder `from` (`walk`).
 */
function targetOf(
  from: string,
  named: string,
  check: Check,
): Seen | "missing" | null {
  return walk(isAbsolute(named) ? sep : from, named.split(sep), check)
}

/**
 * True when the path, if it exists, is the owner's alone: the runner's user
 * or root owns its target, no other user can write it, and no other user
 * can swap a link on the way (`target`). It adds the target to the ACL
 * read.
 */
function ownIfThere(path: string, check: Check): boolean {
  return ownFound(target(path, check), check)
}

/** `ownIfThere` for a path that `walk` already followed. */
function ownFound(found: Seen | "missing" | null, check: Check): boolean {
  if (found === "missing") return true
  if (found === null) return false
  check.seen.push(found)
  return alone(found.path, found.stat, true, check)
}

/**
 * True when each entry below the real folder `root` is the owner's alone
 * (`ownIfThere`), at any depth, past links to folders, but not in `skip`.
 * False when the walk reads more entries than the check may still read.
 */
function ownTree(
  root: string,
  check: Check,
  skip: ReadonlySet<string> = new Set(),
  walked: Set<string> = new Set([root]),
): boolean {
  let dir
  try {
    dir = opendirSync(root)
  } catch {
    return fail(check, "unreadable", root)
  }
  try {
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      // Bun decodes a bad byte to U+FFFD, so the path would find nothing.
      if (entry.name.includes("\uFFFD")) return fail(check, "name", root)
      const path = join(root, entry.name)
      if (skip.has(path)) continue
      check.left -= 1
      if (check.left < 0) return fail(check, "many", root)
      const found = target(path, check)
      if (found === "missing") continue
      if (found === null) return false
      check.seen.push(found)
      if (!alone(found.path, found.stat, true, check)) return false
      if (!found.stat.isDirectory() || walked.has(found.path)) continue
      walked.add(found.path)
      if (!ownTree(found.path, check, skip, walked)) return false
    }
    return true
  } catch {
    return fail(check, "unreadable", root)
  } finally {
    dir.closeSync()
  }
}

/**
 * True when the folder that `found` gives, if it exists, is the owner's
 * alone with each entry below it (`ownTree`).
 */
function ownFoundTree(found: Seen | "missing" | null, check: Check): boolean {
  if (found === "missing") return true
  if (found === null || !ownFound(found, check)) return false
  return !found.stat.isDirectory() || ownTree(found.path, check)
}

/**
 * The real path of the folder at the absolute path `path` that git named,
 * when it is the owner's alone with each folder above it and no other user
 * can swap a link on the way (`walk`). Null when it is not, or is missing.
 */
function ownGitFolder(path: string, check: Check): string | null {
  const found = targetOf(sep, path, check)
  if (found === "missing" || found === null || !found.stat.isDirectory()) {
    return null
  }
  return ownFound(found, check) ? found.path : null
}

/**
 * True when the program word `program`, relative to the real folder `from`,
 * names nothing that another user can change: a file of the owner's alone,
 * a folder of the owner's alone with each entry below it (`python3 <folder>`
 * runs its `__main__.py`), or nothing. A word that names a device
 * (`-F /dev/null`) runs nothing.
 */
function ownProgram(from: string, program: string, check: Check): boolean {
  const run = targetOf(from, program, check)
  if (run === null || run === "missing") return ownFound(run, check)
  if (run.stat.isDirectory()) return ownFoundTree(run, check)
  if (!run.stat.isFile()) return true
  return ownFound(run, check)
}

/** A `.git` file that git took, and the real folder that holds it. */
type GitFile = { folder: string; file: Seen }

/**
 * The search of git from the real folder `real`, when each `.git` on it is
 * the owner's alone. Git looks for a `.git` in the folder and in each folder
 * above it, and in a bare repository it takes the folder itself after its
 * `.git`. It takes a `.git` file (a work tree whose git folder is
 * elsewhere), or the `.git` folder that is the git folder `own` that git
 * named. It goes past a `.git` folder that is not a repository, so that
 * folder must be the owner's alone with each entry below it: another user
 * who could write it could make it the repository that git finds first. It
 * also goes past a `.git` that is not a file or a folder (a FIFO), and past
 * each `.git` when it found no repository (`own` null). The search ends at
 * the `.git` that git takes, at `own` in a bare repository, or at `/`.
 * The `.git` file that git took, or null when git took none. False when a
 * `.git` is not the owner's alone.
 */
function ownSearch(
  real: string,
  own: string | null,
  bare: boolean,
  check: Check,
): GitFile | null | false {
  for (let folder = real; ;) {
    const found = target(join(folder, ".git"), check)
    if (found === null) return false
    if (found !== "missing") {
      if (found.path === own) return ownFound(found, check) ? null : false
      if (found.stat.isDirectory()) {
        if (!ownFoundTree(found, check)) return false
      } else {
        if (!ownFound(found, check)) return false
        if (own !== null && found.stat.isFile()) return { folder, file: found }
      }
    }
    if (bare && folder === own) return null
    const up = dirname(folder)
    if (up === folder) return null
    folder = up
  }
}

/** The longest pointer file (`.git`, `commondir`) that the rule reads. */
const POINTER_LIMIT = 4096

/**
 * The path that the pointer file `file` names after `prefix`, with no line
 * end and up to a NUL, as git reads it. It is null when the text does not
 * start with `prefix` or names no path: git stops there. It is false when
 * the rule cannot read the file (`readPointer`, or text that is not valid
 * UTF-8 or holds U+FFFD): git can still follow it.
 */
function pointerText(file: Seen, prefix: string): string | null | false {
  const text = readPointer(file.path)
  if (text === false) return false
  if (text.includes("\uFFFD")) return false
  if (!text.startsWith(prefix)) return null
  // Git drops each CR and LF at the end, then reads a C string.
  const line = text.slice(prefix.length).replace(/[\r\n]+$/, "")
  const named = line.split("\0")[0] ?? ""
  return named === "" ? null : named
}

/**
 * The text of the file at `path`, or false when it is not a file of
 * `POINTER_LIMIT` bytes or less, or the rule cannot read it. It opens the
 * file with O_NONBLOCK and checks the open file, not a stat from before:
 * an agent can swap a FIFO or a larger file there, and the read of a FIFO
 * with no writer blocks the runner.
 */
function readPointer(path: string): string | false {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch {
    return false
  }
  try {
    if (!fstatSync(fd).isFile()) return false
    const buffer = Buffer.alloc(POINTER_LIMIT + 1)
    const size = readSync(fd, buffer, 0, buffer.length, 0)
    if (size > POINTER_LIMIT) return false
    return buffer.toString("utf8", 0, size)
  } catch {
    return false
  } finally {
    closeSync(fd)
  }
}

/**
 * True when the pointer file `file` leads to the real folder `to` by a way
 * that no other user can change: git reads its text (after `prefix`, with
 * no line end), a path absolute or relative to the real folder `from`, and
 * follows each link in it (`walk`). Another user who can write a folder
 * that holds a link on the way could swap the link after the check. Git
 * takes the real path of the text, so the check of the folder that git
 * named does not see such a link.
 */
function ownPointer(
  from: string,
  file: Seen,
  prefix: string,
  to: string,
  check: Check,
): boolean {
  const named = pointerText(file, prefix)
  if (typeof named !== "string") return false
  const found = targetOf(from, named, check)
  if (found === null || found === "missing" || !found.stat.isDirectory()) {
    return false
  }
  return found.path === to && ownFound(found, check)
}

/** The longest time that the check of the submodules of a repository takes. */
const SUBMODULE_MS = 2_000

/**
 * The submodule part of one check: each git folder that it went into, as
 * git names it, with the real top of its work tree, each folder that the
 * walk of the git folders of the submodules read (`ownModules`), each git
 * folder whose config it read, the git folders of submodules whose config
 * it has still to read, and when it ends.
 */
type Modules = {
  done: Map<string, string | null>
  walked: Set<string>
  configured: Set<string>
  pending: string[]
  until: number
}

function newModules(): Modules {
  return {
    done: new Map(),
    walked: new Set(),
    configured: new Set(),
    pending: [],
    until: Date.now() + SUBMODULE_MS,
  }
}

/**
 * True when the submodule part of the check ran past its time, with the
 * cause kept for the folder `path`.
 */
function late(modules: Modules, check: Check, path: string): boolean {
  if (Date.now() <= modules.until) return false
  fail(check, "slow", path)
  return true
}

/**
 * True when the folder `folder` of the git folders of the submodules
 * (`<common>/modules`, or `<own>/modules` of a linked worktree), if it
 * exists, is the owner's alone with each entry below it, but the objects of
 * each git folder: a later `git submodule update` takes the git folder that
 * is there, with its config and hooks. The objects run nothing, and a clone
 * holds thousands. Each git folder gets its own count of entries
 * (`LOADED_LIMIT`), so the number of submodules alone refuses nothing: the
 * time limit bounds the walk of all of them. Each git folder waits for the
 * check of its config (`Modules.pending`). A folder with no `HEAD` is a part
 * of a name with a `/` (`vendor/lib`). False when the check runs past its
 * time.
 */
function ownModules(folder: string, check: Check, modules: Modules): boolean {
  if (late(modules, check, folder)) return false
  const found = target(folder, check)
  if (found === "missing") return true
  if (found === null || !ownFound(found, check)) return false
  if (!found.stat.isDirectory() || modules.walked.has(found.path)) return true
  const root = found.path
  modules.walked.add(root)
  const head = target(join(root, "HEAD"), check)
  if (head === null) return false
  if (head !== "missing") {
    modules.pending.push(root)
    const objects = join(root, "objects")
    const nested = join(root, "modules")
    const left = check.left
    check.left = LOADED_LIMIT
    const alone =
      ownTree(root, check, new Set([objects, nested])) &&
      ownIfThere(objects, check)
    check.left = left
    return alone && ownModules(nested, check, modules)
  }
  let dir
  try {
    dir = opendirSync(root)
  } catch {
    return false
  }
  try {
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (late(modules, check, root)) return false
      // Bun decodes a bad byte to U+FFFD, so the path would find nothing.
      if (entry.name.includes("\uFFFD")) return false
      check.left -= 1
      if (check.left < 0) return false
      if (!ownModules(join(root, entry.name), check, modules)) return false
    }
    return true
  } catch {
    return false
  } finally {
    dir.closeSync()
  }
}

/**
 * True when each submodule in the index of the work tree `top` that is
 * there is the owner's alone: its folder, where another user who could
 * write it could put a `.git` of their own, even in a folder that is empty
 * now; its git setup (`ownGit`), as a `git status` in the work tree runs
 * the monitor of each one; and each folder from it up to the root, which
 * the search of git checks (`ownSearch`). The git folder of each one must
 * be in `<own>/modules` or `<common>/modules` of the work tree: a `.git`
 * file that names a git folder elsewhere can lead outside each folder that
 * the check read when the work tree moves. False when the check runs past
 * its time.
 */
function ownSubmodules(
  top: string,
  gitDir: string,
  own: string,
  common: string,
  check: Check,
  modules: Modules,
): boolean {
  const paths = submodulePaths(top, gitDir)
  if (paths === null) return false
  const inside = [join(own, "modules"), join(common, "modules")]
  for (const path of paths) {
    if (late(modules, check, top)) return false
    const found = targetOf(top, path, check)
    if (found === null) return false
    // A path that is not valid UTF-8 fails `submodulePaths`, not here.
    if (found === "missing") continue
    if (!ownFound(found, check)) return false
    if (!found.stat.isDirectory()) continue
    if (!ownGit(found.path, check, modules, inside)) return false
  }
  return true
}

/** True when the path `path` is relative and can go up a folder (`..`). */
function climbs(path: string): boolean {
  return !path.startsWith("/") && path.includes("..")
}

/**
 * The thread folder that holds the real path `path`, its top `.git`
 * included: the writer of the path, or of the nearest folder above it that
 * has one, as `writerOf` leaves out the `.git` of a thread folder.
 */
function threadOf(path: string, check: Check): string | null {
  for (let at = path; ; at = dirname(at)) {
    const writer = check.writerOf(at)
    if (writer !== null || dirname(at) === at) return writer
  }
}

/** The path `path` with its stat, which follows a link, or null. */
function statOf(path: string): Seen | null {
  try {
    return { path, stat: statSync(path) }
  } catch {
    return null
  }
}

/**
 * The paths whose hooks git can run when it takes the absolute path `path`
 * as a repository (`enter_repo`): the first of `<path>/.git`, `<path>`,
 * `<path>.git/.git` and `<path>.git` that is a file or a git folder, the git
 * folder that a `gitdir:` file there names, and the common git folder that
 * the `commondir` of that git folder names. Each of the four counts, as an
 * agent can make one that comes first later. A file that names no git
 * folder adds nothing: git stops there. It is null when the rule cannot
 * read a pointer file there (`pointerText`), as git can still follow it.
 */
function repositoryWays(path: string): string[] | null {
  const ways: string[] = []
  // No `join` or `resolve`: they drop `<link>/..` as text, and git takes
  // `..` from the folder that the link leads to.
  for (const way of [
    `${path}${sep}.git`,
    path,
    `${path}.git/.git`,
    `${path}.git`,
  ]) {
    ways.push(way)
    const found = statOf(way)
    if (found === null) continue
    let gitDir = way
    if (found.stat.isFile()) {
      const named = pointerText(found, "gitdir: ")
      if (named === false) return null
      if (named === null) continue
      gitDir = isAbsolute(named) ? named : `${dirname(way)}${sep}${named}`
      ways.push(gitDir)
    } else if (!found.stat.isDirectory()) continue
    // The `commondir` file counts as a way: a link there leads git on.
    const commondir = `${gitDir}${sep}commondir`
    ways.push(commondir)
    const pointer = statOf(commondir)
    const common = pointer === null ? null : pointerText(pointer, "")
    if (common === false) return null
    if (common !== null) {
      ways.push(isAbsolute(common) ? common : `${gitDir}${sep}${common}`)
    }
  }
  return ways
}

/**
 * The ways to the absolute path `path`, one name at a time, as `walk` goes:
 * its spelling on the disk, the place of each link on the way and of each
 * link that a link leads to, and the path past a missing name. `dangling`
 * holds each link whose target is not all there, or each link of a loop.
 */
export function follow(path: string): { ways: string[]; dangling: string[] } {
  const ways = [spelled(path)]
  const left = path.split(sep).filter((part) => part !== "")
  // Each link whose target the walk is still in, with the count of the
  // names after that target.
  let open: { place: string; after: number }[] = []
  let folder: string = sep
  let hops = 0
  while (left.length > 0) {
    const part = left.shift() ?? ""
    open = open.filter((link) => left.length >= link.after)
    // `folder` holds no link, so `join` takes `.` and `..` as the disk does.
    const next = join(folder, part)
    let to: string
    try {
      if (!lstatSync(next).isSymbolicLink()) {
        folder = next
        continue
      }
      to = readlinkSync(next)
    } catch {
      ways.push(join(spelled(folder), part, ...left))
      return { ways, dangling: open.map((link) => link.place) }
    }
    const place = join(spelled(folder), part)
    ways.push(place)
    open.push({ place, after: left.length })
    hops += 1
    if (hops > MAX_HOPS) {
      return { ways, dangling: open.map((link) => link.place) }
    }
    if (isAbsolute(to)) folder = sep
    left.unshift(...to.split(sep).filter((part) => part !== ""))
  }
  return { ways, dangling: [] }
}

/** The text of the line `line` with no space at its end, up to a NUL. */
function cString(line: string): string {
  return line.replace(/[\t\n\r ]+$/, "").split("\0")[0] ?? ""
}

/** True when the path `path` is a link. */
function linkAt(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/** The most entries of an old remote folder that the rule reads. */
const LEGACY_LIMIT = 64

/**
 * The old remote files of the common git folder `common` (`files`), and
 * each address in them with its file, as git 2.54 reads them (remote.c):
 * each `URL:` line of `remotes/<name>`, and the first line of
 * `branches/<name>` up to a `#`. Git reads them for a remote that has no
 * URL in the config, also when the config names that remote with another
 * key (`remote.<name>.fetch`). Git reads a line up to a NUL, and trims only
 * space, tab, CR and LF. Null when a folder holds more than `LEGACY_LIMIT`
 * entries, when the rule cannot read one, or for a link to no path: an
 * agent can make its target later.
 */
function legacyRemotes(
  common: string,
): { files: string[]; addresses: [string, string][] } | null {
  const files: string[] = []
  const addresses: [string, string][] = []
  for (const kind of ["remotes", "branches"]) {
    const folder = join(common, kind)
    let names: string[]
    try {
      names = readdirSync(folder)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null
      // A link to no folder fails closed.
      if (!linkAt(folder)) continue
      return null
    }
    if (names.length > LEGACY_LIMIT) return null
    for (const name of names) {
      const file = join(folder, name)
      files.push(file)
      let text: string
      try {
        const stat = statSync(file)
        // Git reads nothing from a folder. A FIFO, a socket or a device goes
        // to `readPointer`, which refuses it with no wait.
        if (stat.isDirectory()) continue
        const read = readPointer(file)
        if (read === false) return null
        text = read
      } catch {
        // A link to no file (ENOENT) fails closed too.
        return null
      }
      // Text that is not UTF-8 names a path that the rule cannot spell.
      if (text.includes("\uFFFD")) return null
      // Git trims the line (`isspace` of git: space, tab, CR, LF), and
      // then reads it as a C string, which ends at a NUL.
      const lines = text.split("\n")
      if (kind === "branches") {
        const line = cString((lines[0] ?? "").replaceAll(/^[\t\n\r ]+/g, ""))
        const address = line.split("#")[0] ?? ""
        if (address !== "") addresses.push([address, file])
        continue
      }
      for (const line of lines) {
        const url = /^URL:[\t\n\r ]*([^]*)$/.exec(cString(line))?.[1]
        if (url !== undefined) addresses.push([url, file])
      }
    }
  }
  return { files, addresses }
}

/**
 * True when git finds, from the folder of the path `way`, the repository
 * whose common git folder is `common` or a superproject of it (a repository
 * whose common git folder holds `common`), or when git fails there.
 */
function inRepository(way: string, common: string): boolean {
  const found = findRepository(dirname(way))
  if (found === "none") return false
  return found === null || covers(spelled(found.common), spelled(common))
}

/** The largest file that a pin reads. A larger one cannot be approved. */
export const PIN_LIMIT = 64 * 1024 * 1024

/**
 * The SHA-256 of each file that `fingerprint` read, by its device and inode,
 * with its size, modify time and change time then. A thread can grow a
 * watched file to near `PIN_LIMIT`, and each check reads it again.
 */
const HASHES = new Map<string, { seen: string; hash: string }>()
const HASHES_KEPT = 4096

/**
 * What the path `path` is now, with the SHA-256 of a file, through each
 * link. It opens with `O_NONBLOCK` and reads only a regular file, so a FIFO
 * that a thread puts there does not hold the check. A path that is not
 * there is absent. A FIFO, a device, a socket, a file that the runner
 * cannot read and a file over `PIN_LIMIT` are `other`.
 */
function fingerprint(path: string): Pick<AskFile, "kind" | "hash"> {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === "ENOENT" || code === "ENOTDIR"
      ? { kind: "absent", hash: null }
      : { kind: "other", hash: null }
  }
  try {
    const stat = fstatSync(fd, { bigint: true })
    if (stat.isDirectory()) return { kind: "folder", hash: null }
    if (!stat.isFile() || stat.size > BigInt(PIN_LIMIT)) {
      return { kind: "other", hash: null }
    }
    // No process of the user can set the change time of a file, so a file
    // with the same one holds the same bytes.
    const id = `${stat.dev}:${stat.ino}`
    const seen = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
    const known = HASHES.get(id)
    if (known?.seen === seen) return { kind: "file", hash: known.hash }
    const hash = createHash("sha256")
    const chunk = Buffer.alloc(1024 * 1024)
    let read = 0
    for (;;) {
      const got = readSync(fd, chunk, 0, chunk.length, null)
      if (got === 0) break
      read += got
      // The file grew after the stat.
      if (read > PIN_LIMIT) return { kind: "other", hash: null }
      hash.update(chunk.subarray(0, got))
    }
    const digest = hash.digest("hex")
    if (HASHES.size >= HASHES_KEPT) HASHES.clear()
    HASHES.set(id, { seen, hash: digest })
    return { kind: "file", hash: digest }
  } catch {
    return { kind: "other", hash: null }
  } finally {
    closeSync(fd)
  }
}

/** The kind of a path that no thread can write, with no hash. */
function kindOf(path: string): AskFile["kind"] {
  try {
    const stat = statSync(path)
    if (stat.isDirectory()) return "folder"
    return stat.isFile() ? "file" : "other"
  } catch {
    return "absent"
  }
}

/** The real path of an absolute config file, or null. */
function realFile(file: string): string | null {
  if (!isAbsolute(file)) return null
  try {
    return realpathSync(file)
  } catch {
    return null
  }
}

/** The states of an ask, the worst first. */
const STATES: Ask["state"][] = ["blocked", "changed", "new", "approved"]

/**
 * The shell setting `one` with what the check finds (`Ask`), on each use
 * (runner spec 5.11). Each path of its words counts from each folder in
 * `from`. A path that no thread can write keeps the rule of a program
 * (`ownProgram`): the owner's alone, or nothing. A path that a thread can
 * write is watched: an approval pins it, and it must match a pin of the
 * approval of this text now. A word that names nothing passes, as it runs
 * no file, so a word that is not a path (`feature/x`) asks nothing more.
 * Null when a path fails the rule of a program, which no approval lifts.
 */
function askOf(
  one: ShellSetting,
  from: ReadonlySet<string>,
  check: Check,
): Ask | null {
  const files: AskFile[] = []
  for (const word of one.paths) {
    for (const folder of from) {
      // No `resolve`, as in `exposed`: `..` counts from the target of a link.
      const path = isAbsolute(word) ? word : `${folder}${sep}${word}`
      if (files.some((file) => file.path === path)) continue
      const watched = follow(path).ways.some(
        (way) => check.writerOf(way) !== null,
      )
      if (!watched) {
        if (!ownProgram(folder, word, check)) return null
        files.push({
          word,
          path,
          kind: kindOf(path),
          hash: null,
          watched,
          changed: false,
        })
        continue
      }
      files.push({ word, path, ...fingerprint(path), watched, changed: false })
    }
  }
  const real = realFile(one.file)
  // A file that a thread can write and that the command runs loads more
  // files that no pin covers: a script imports its neighbours (`json.py`
  // beside a Python script), and a folder runs what it holds. A program
  // that reads code from the folder where it runs (`make`) reads it from a
  // folder that a thread can write. A path that is not a file or a folder
  // (a pipe, a device) has no content to pin: it blocks where a thread can
  // write it or where the command runs it, and the owner's `/dev/null`
  // passes.
  const watchedFolder = (folder: string) =>
    follow(folder).ways.some((way) => check.writerOf(way) !== null)
  const blocked =
    one.blocked ||
    real === null ||
    (one.cwdCode && [...from].some(watchedFolder)) ||
    files.some(
      (file) =>
        (file.kind === "other" &&
          (file.watched || one.runs.includes(file.word))) ||
        (file.watched &&
          file.kind !== "absent" &&
          one.runs.includes(file.word)),
    )
  const pins = real === null ? null : check.approved(real, one.key, one.value)
  if (pins !== null) {
    for (const file of files) {
      if (!file.watched || file.kind === "absent") continue
      file.changed = !pins.some(
        (pin) =>
          pin.word === file.word &&
          pin.kind === file.kind &&
          (pin.kind === "folder" || pin.hash === file.hash),
      )
    }
  }
  const state = blocked
    ? "blocked"
    : pins === null
      ? "new"
      : files.some((file) => file.changed)
        ? "changed"
        : "approved"
  return { ...one, real, files, state }
}

/**
 * True when each file and folder that the config of the git folder `gitDir`
 * names, read with git in the folder `base`, is the owner's alone: each
 * config file that git reads, each included file, each entry below
 * `core.hooksPath`, and each program that a command of a known tool names
 * by its path. Each shell setting goes to `check.asks` with its state
 * (`askOf`): a path that no thread can write keeps the rule of a program,
 * and a path that a thread can write must match the approval. No thread
 * can write a local repository that a remote names
 * (each path that git can take there, `repositoryWays`) or an old remote
 * file of the common git folder `common` (`legacyRemotes`). A link to no
 * path on the way to such a repository, outside the work tree, fails closed.
 * A relative program word counts from each folder in `from`. A program of
 * a known tool in a git folder of the repository, in a work tree of the
 * repository or of a superproject of it (`inRepository`, `root`), or in the
 * work tree that `core.worktree` names (`main`) is a shell setting.
 * In the config of a git folder that no work tree uses (`unused`), git
 * reads a relative `core.hooksPath` in the work tree that a later `git
 * submodule update` makes, which can be any path of the work tree, so a
 * relative path with `..` (of the hooks or of a remote) is refused: it can
 * lead out of the work tree that the mark trusts. Each command is refused
 * there too: a command can leave that work tree before its words run (`cd
 * ..`, `cd ~`, `cd {.,}{.,}`), and
 * git writes no command to the config of a submodule. False when git fails,
 * or when the config holds a path that the rule cannot read (`ConfigPaths`).
 */
function ownConfig(
  base: string,
  gitDir: string,
  common: string,
  from: ReadonlySet<string>,
  check: Check,
  unused = false,
): boolean {
  const text = readConfig(base, gitDir)
  if (text === null) return fail(check, "config", base)
  const legacy = legacyRemotes(common)
  if (legacy === null) return fail(check, "config", base)
  const named = configPaths(text, homedir(), legacy.addresses)
  if (named.unsafe) return fail(check, "config", base)
  // A setting that two configs read (a superproject and a submodule) runs
  // from the folders of each, so its ask holds the files of both, and the
  // worst state.
  const ask = (one: ShellSetting): boolean => {
    const found = askOf(one, from, check)
    if (found === null) return false
    const at = check.asks.findIndex(
      (it) =>
        it.key === one.key && it.file === one.file && it.value === one.value,
    )
    const had = check.asks[at]
    if (had === undefined) {
      check.asks.push(found)
      return true
    }
    const files = [
      ...had.files,
      ...found.files.filter(
        (file) => !had.files.some((it) => it.path === file.path),
      ),
    ]
    const state = STATES.find(
      (state) => had.state === state || found.state === state,
    )
    check.asks[at] = { ...had, files, state: state ?? had.state }
    return true
  }
  for (const one of named.asks) if (!ask(one)) return false
  const folders = [base, gitDir, common, check.root, check.main]
    .filter((one) => one !== null)
    .map(spelled)
  for (const [program, settings] of named.tools) {
    const inside = (way: string) =>
      folders.some((folder) => covers(folder, way)) || inRepository(way, common)
    if (follow(program).ways.some(inside)) {
      for (const one of settings) {
        const setting = {
          ...one,
          paths: [program],
          runs: [program],
          cwdCode: false,
          unread: false,
          placeholders: [],
          blocked: false,
        }
        if (!ask(setting)) return false
      }
    }
  }
  if (
    unused &&
    (named.commands || named.hooks.some(climbs) || named.remotes.some(climbs))
  ) {
    return false
  }
  // The agent of a thread can write each path in the folder of that thread
  // (`writerOf`), and git reads or runs what the config names outside the
  // sandbox. A path counts by its spelling on the disk, and so does each
  // link that `follow` meets: an agent can swap a link in its folder.
  // A hooks folder below `base` (the work tree, or a git folder that the
  // check of the git folder read) counts as that check says: the threads
  // write the work tree by design (`core.hooksPath=.husky`), and each git
  // call of the runner that can run a hook turns off the hooks of a hooks
  // folder. An included file or a program there does not: it can name any
  // command after the check, and the runner turns off only some of them.
  const work = spelled(base)
  // Each path that a thread can write counts, so the refusal names each key
  // of the first such thread, and the owner clears them all at once.
  let hit = false
  // The refusal names no line of a file that a thread can write: the agent
  // of that thread picks its keys and the names of the files it includes.
  // The line that includes the first such file is in a file that no thread
  // can write, and it is a hit of its own, so the list is never empty, and
  // to remove that line clears the lines of the file.
  const writableFiles = new Map<string, boolean>()
  const writable = (file: string): boolean => {
    let is = writableFiles.get(file)
    if (is === undefined) {
      is = follow(file).ways.some((way) => check.writerOf(way) !== null)
      writableFiles.set(file, is)
    }
    return is
  }
  const exposed = (
    from: string,
    name: string,
    hooks = false,
    anyGit = false,
    keyed = name,
  ): boolean => {
    // No `resolve`: it drops `<link>/..` as text, and git and `follow` take
    // `..` from the folder that the link leads to.
    const ways = follow(isAbsolute(name) ? name : `${from}${sep}${name}`).ways
    for (const way of ways) {
      if (hooks && covers(work, way)) continue
      const writer = anyGit ? threadOf(way, check) : check.writerOf(way)
      if (writer === null) continue
      hit = true
      check.writer ??= writer
      if (writer !== check.writer) return true
      // A path that no key names (a config file, the git folder) makes the
      // refusal name the git folder: no line to remove clears it.
      const settings = named.keys.get(keyed)
      const file = anyGit ? named.legacy.get(keyed) : undefined
      if (settings !== undefined) {
        for (const one of settings) {
          if (writable(one.file)) continue
          const has = check.settings?.some(
            (it) => it.key === one.key && it.file === one.file,
          )
          if (has === false) check.settings?.push(one)
        }
      } else if (file !== undefined) {
        const root = check.root
        check.file ??=
          root !== null && covers(root, file) ? relative(root, file) : file
      } else {
        check.settings = null
      }
      return true
    }
    return false
  }
  // A link to no path, or of a loop, outside the work tree can lead into
  // the folder of a thread once an agent makes its target, also when a link
  // in the work tree leads to it.
  const dangles = (path: string): boolean =>
    follow(path).dangling.some((link) => !covers(work, link))
  for (const file of named.files) {
    if (exposed(base, file)) continue
    if (!ownFound(targetOf(base, file, check), check)) return false
  }
  for (const hooks of named.hooks) {
    if (exposed(base, hooks, true)) continue
    if (!ownFoundTree(targetOf(base, hooks, check), check)) return false
  }
  // Git reads an old remote file as it reads the config.
  for (const kind of ["remotes", "branches"]) exposed(base, join(common, kind))
  for (const file of legacy.files) exposed(base, file)
  // The owner's push to a local remote runs the hooks of the repository
  // that git takes there, which no option of the push turns off
  // (`--no-verify`, `-c core.hooksPath`). A thread folder must hold none of
  // the paths that git can take (`repositoryWays`), its top `.git` included:
  // the sandbox guards that `.git` only once it exists. A remote counts as a
  // hooks folder: one in the work tree is the threads' by design.
  for (const remote of named.remotes) {
    // Git drops each `/` at the end before it adds `.git` (`enter_repo`).
    const path = (
      isAbsolute(remote) ? remote : `${base}${sep}${remote}`
    ).replace(/(?<=[^/])\/+$/, "")
    const ways = repositoryWays(path)
    if (ways === null) return false
    for (const way of ways) {
      if (dangles(way)) return false
      if (exposed(base, way, true, true, remote)) break
    }
  }
  for (const program of named.programs) {
    for (const folder of from) {
      if (exposed(folder, program)) continue
      if (!ownProgram(folder, program, check)) return false
    }
  }
  return !hit
}

/**
 * True when each `.git` that git passes or takes from the real folder
 * `real` up to the git folder `own` is the owner's alone (`ownSearch`),
 * and a `.git` file that it takes leads to `own` (`ownPointer`).
 */
function ownWay(
  real: string,
  own: string,
  bare: boolean,
  check: Check,
): boolean {
  const taken = ownSearch(real, own, bare, check)
  if (taken === false) return false
  if (taken === null) return true
  return ownPointer(taken.folder, taken.file, "gitdir: ", own, check)
}

/**
 * True when the git setup of the repository that git finds from the real
 * folder `real` is the owner's alone (`findRepository`). Git looks in the
 * folder and in each folder above it, and goes past a `.git` that is not a
 * repository, so the rule asks git which repository it takes and checks
 * that one: a repository above a mark on `R/sub`, and a bare repository. It
 * checks the root of the work tree and its `.git`, the git folder and the
 * common one, each file that points git to them (the `.git` file and
 * `commondir`, with each link that their text passes, and `gitdir`), the
 * config, the worktree config, the index and each hook, the git folders of
 * the submodules (`ownModules`), each submodule that is there
 * (`ownSubmodules`), and the config of each git folder of a submodule
 * (`ownConfig`). A `git status` runs `core.fsmonitor` of the config, a
 * commit of the agent runs the hooks, and a `git submodule update` runs
 * the config of the git folder that it takes. `inside` holds the folders
 * where the git folder of a submodule must be, or null for the repository
 * of the mark. Each path that it reads in the temp folder is refused
 * (`walk`). False when git fails, or when a config holds a path that the
 * rule cannot read (`ConfigPaths`).
 */
function ownGit(
  real: string,
  check: Check,
  modules: Modules = newModules(),
  inside: readonly string[] | null = null,
): boolean {
  const repository = findRepository(real)
  if (repository === null) return false
  if (repository === "none") return ownSearch(real, null, false, check) === null
  const own = ownGitFolder(repository.gitDir, check)
  const top =
    repository.top === null ? null : ownGitFolder(repository.top, check)
  if (own === null || (repository.top !== null && top === null)) return false
  // A submodule that is not there finds a repository that the check read
  // already, past each `.git` in its folder and the folders above it, which
  // another user could fill later. Git takes the folder of a `.git` file
  // that it finds as the work tree, from which a relative path of the
  // config counts, so the work tree must be the one that the check read:
  // git writes no other `.git` file that leads to this git folder.
  if (modules.done.has(repository.gitDir)) {
    if (modules.done.get(repository.gitDir) !== top) return false
    return ownWay(real, own, top === null, check)
  }
  modules.done.set(repository.gitDir, top)
  const common = ownGitFolder(repository.common, check)
  if (common === null) return false
  if (inside !== null && !inside.some((folder) => covers(folder, own))) {
    return false
  }
  // A sandbox guards only the `.git` at the top of the folder of a thread,
  // so the agent of a thread whose folder holds the git folder, the common
  // git folder or the `.git` of the work tree below it can write a config
  // that git runs outside the sandbox. The git folder of a submodule is
  // below the `modules` folder of these two (`inside`).
  if (inside === null) {
    check.root = top
    const paths = [own, common, ...(top === null ? [] : [join(top, ".git")])]
    for (const path of paths) {
      // The thread folders are real paths, as the disk spells them. Git
      // keeps the spelling that it was given (`--separate-git-dir=/A/x`
      // on a disk that spells the folder `a`), so the path counts as the
      // disk spells it too (`spelled`).
      check.writer = check.writerOf(spelled(path))
      if (check.writer === null) continue
      check.settings = null
      check.file = null
      return false
    }
    if (repository.gitDir !== repository.common) {
      const main = configWorkTree(common)
      if (main === null) return false
      if (main !== "") check.main = resolve(common, main)
    }
  }
  if (!ownWay(real, own, top === null, check)) return false
  const pointer = target(join(own, "commondir"), check)
  if (!ownFound(pointer, check)) return false
  if (pointer !== "missing" && pointer !== null) {
    if (!ownPointer(own, pointer, "", common, check)) return false
  }
  for (const name of ["gitdir", "config.worktree", "index"]) {
    if (!ownIfThere(join(own, name), check)) return false
  }
  // The walk of the git folders of the submodules read the git folder of a
  // submodule with its config, hooks and submodules already.
  if (!modules.walked.has(common)) {
    if (!ownIfThere(join(common, "config"), check)) return false
    const hooks = target(join(common, "hooks"), check)
    if (!ownFoundTree(hooks, check)) return false
    if (!ownModules(join(common, "modules"), check, modules)) return false
  }
  if (own !== common && !ownModules(join(own, "modules"), check, modules)) {
    return false
  }
  // Git runs the hooks, and reads a relative `core.hooksPath`, at the root
  // of the work tree, or in the git folder of a bare repository. A command
  // runs in the folder of the agent, or at the root of the work tree (an
  // alias with `!`), so a relative word counts from both.
  const base = top ?? own
  if (late(modules, check, base)) return false
  if (
    !ownConfig(base, repository.gitDir, common, new Set([real, base]), check)
  ) {
    return false
  }
  modules.configured.add(own)
  if (top !== null) {
    if (late(modules, check, top)) return false
    if (!ownSubmodules(top, repository.gitDir, own, common, check, modules)) {
      return false
    }
  }
  if (inside !== null) return true
  // The git folder of a submodule that no work tree uses now. Its work tree
  // will be in this one, whose files the mark trusts, so a relative word
  // with no `..` counts from here and from the git folder (`ownConfig`).
  for (let root = modules.pending.pop(); root !== undefined;) {
    if (!modules.configured.has(root)) {
      if (late(modules, check, root)) return false
      modules.configured.add(root)
      if (
        !ownConfig(root, root, root, new Set([real, base, root]), check, true)
      ) {
        return false
      }
    }
    root = modules.pending.pop()
  }
  return true
}

/** The memory files that Claude Code loads from a folder and each one above it. */
const MEMORY = ["CLAUDE.md", "CLAUDE.local.md"]

/**
 * True when each file and folder that Claude Code loads and runs from in the
 * folder `real` is the owner's alone: `.mcp.json`, the memory files, and
 * each entry below `.claude` but its `worktrees` (settings with hooks, the
 * hook scripts, agents, skills, commands). The folder can be the owner's,
 * while a file in it that another user can write puts a hook in the next
 * turn.
 */
function ownLoaded(real: string, check: Check): boolean {
  for (const name of [".mcp.json", ...MEMORY]) {
    if (!ownIfThere(join(real, name), check)) return false
  }
  const claude = target(join(real, ".claude"), check)
  if (claude === null) return false
  if (claude !== "missing") {
    check.seen.push(claude)
    if (!alone(claude.path, claude.stat, true, check)) return false
    const skip = new Set([join(claude.path, "worktrees")])
    if (claude.stat.isDirectory() && !ownTree(claude.path, check, skip)) {
      return false
    }
  }
  return true
}

/**
 * True when each folder above `real` is the owner's alone (`ownChain`), and
 * each memory file in each one (`ownIfThere`). Claude Code loads a
 * `CLAUDE.md` from each folder above its working folder, so a
 * world-writable `/tmp` lets each local user put one above a mark on
 * `/tmp/x`.
 */
function ownAbove(real: string, check: Check): boolean {
  if (!ownChain(dirname(real), check)) return false
  let folder = dirname(real)
  for (;;) {
    for (const name of MEMORY) {
      if (!ownIfThere(join(folder, name), check)) return false
    }
    const up = dirname(folder)
    if (up === folder) return true
    folder = up
  }
}

/**
 * What `ownPath` says: the mark trusts the folder, or it does not. `writer`
 * is the folder of the thread whose agent can write the git setup, when
 * that is why, and `settings` each config key that names a path it can
 * write, with its file, or none for a path of the git folder. `file` is the
 * old remote file that names such a path, when no key does.
 */
export type Owned =
  /** `asks`: each shell setting of the repository, each one approved. */
  | { own: true; asks?: Ask[] }
  | {
      own: false
      writer: string | null
      settings: Setting[]
      file?: string
      /**
       * Each shell setting of the repository with its state, when each
       * check passes but one that the owner has not approved: the thread is
       * refused with their keys and files.
       */
      asks?: Ask[]
      /**
       * The cause, when a check of the folders or the git setup failed
       * and no thread writes the git folder (`Failure`).
       */
      failed?: Failure
    }

/**
 * Whether the mark on `mark` still trusts the real folder `real` below
 * it: the owner alone owns and can write each folder from `real` up to the
 * mark and what Claude Code loads from them (`ownLoaded`), each folder
 * above the mark with its memory files (`ownAbove`), and the git setup of
 * the repository that git finds from `real` (`ownGit`), with no ACL
 * that lets another user write one (`aclWrite`), and no thread whose agent
 * can write its git folder (`writerOf`). The rule reads the disk at each
 * check, so a folder that another user opened or made again after the mark
 * is not trusted.
 */
export function ownPath(
  real: string,
  mark: string,
  writerOf: WriterOf = noWriter,
  approved: Approvals = noApprovals,
): Owned {
  const no: Owned = { own: false, writer: null, settings: [] }
  if (!covers(mark, real)) return no
  const check = newCheck(writerOf, approved)
  const refused = (failed: Failure): Owned => ({ ...no, failed })
  let folder = real
  for (;;) {
    if (!ownFolder(folder, check) || !ownLoaded(folder, check)) {
      return refused(check.failed ?? { reason: "unreadable", path: folder })
    }
    if (folder === mark) break
    const up = dirname(folder)
    if (up === folder) return no
    folder = up
  }
  const failed = refusalOf(real, mark, check)
  if (failed === null) {
    if (check.asks.every((one) => one.state === "approved")) {
      return check.asks.length === 0
        ? { own: true }
        : { own: true, asks: check.asks }
    }
    return { own: false, writer: null, settings: [], asks: check.asks }
  }
  if (check.writer === null) return refused(failed)
  return {
    own: false,
    writer: check.writer,
    settings: check.settings ?? [],
    ...(check.file === null || check.settings?.length !== 0
      ? {}
      : { file: check.file }),
  }
}

/**
 * The cause when the folders above `above`, the git setup of `real` or an
 * ACL fail the check, or null when they pass.
 */
function refusalOf(real: string, above: string, check: Check): Failure | null {
  if (!ownAbove(above, check)) {
    return check.failed ?? { reason: "unreadable", path: dirname(above) }
  }
  if (!ownGit(real, check)) return check.failed ?? { reason: "git", path: real }
  if (aclWrite(check.seen)) return { reason: "acl", path: real }
  return null
}

/**
 * The folders directly below the home folder that the first start never
 * marks: the owner did not put repositories there, and an app or a browser
 * writes them.
 */
const NOT_FIRST = new Set(["Library", "Downloads"])

/**
 * True when a mark on the real folder `real` trusts no more than the owner
 * meant (runner spec 5.11). A mark covers each folder below it, so the rule
 * refuses `/`, the home folder and each folder above it. It refuses the
 * temp folder, each folder that holds it and each folder in it (`inTemp`),
 * as the disk spells them (`/var` is a link to `/private/var` on macOS): a
 * sandbox that lets an agent write the temp folder guards only a `.git` at
 * its top, so the agent could write the git config of a repository below
 * it. It
 * refuses a folder that another user owns or can write (`ownFolder`,
 * `aclWrite`), a folder with a file that Claude Code or git loads that is
 * not the owner's alone (`ownLoaded`, `ownGit`), and a folder below one
 * that is not the owner's alone (`ownAbove`), so no folder in `/tmp` or
 * `/Users/Shared` holds a mark.
 * With `underHome`, for the first start, the folder must also be strictly
 * below the home folder, and not in `~/Library`, `~/Downloads` or a dot
 * folder directly below home: the first start marks a folder that the owner
 * did not name, so it keeps to the owner's own work. The socket leaves it
 * out, so a repository on a volume that the owner owns stays allowed.
 * It gives the cause of a refusal, or null when the folder can hold a mark.
 */
export function canHoldMark(
  real: string,
  rule: { underHome: boolean },
): Failure | null {
  const home = realHome()
  if (covers(real, home)) return { reason: "home", path: real }
  if (rule.underHome) {
    const first = real.slice(home.length + 1).split(sep)[0] ?? ""
    if (!covers(home, real) || NOT_FIRST.has(first) || first.startsWith(".")) {
      return { reason: "outside", path: real }
    }
  }
  const check = newCheck()
  // The callers pass real paths (`list.ts`, `migrate.ts`).
  if (covers(real, check.temp) || inTemp(real, check)) {
    return { reason: "temp", path: real }
  }
  if (!ownFolder(real, check) || !ownLoaded(real, check)) {
    return check.failed ?? { reason: "unreadable", path: real }
  }
  return refusalOf(real, real, check)
}
