// The changes of the place of a thread (thread protocol spec 5.3): the
// runner reads the git work tree of the place, and the `session` frame
// carries the list in its optional `changes` field. Nothing of it goes in
// the log.
//
// The read never holds a turn. It runs beside the lane of the host, has a
// time limit, never overlaps another read of the same place, and the host
// sends a new frame only when the list changed. It reads only while a
// reader has the stream open: when a reader opens it, after a tool result
// (at most once in 500ms), at each turn end, at a change in the work tree,
// `HEAD`, the index or a ref that matters (a file watcher, about 200ms
// after the last change), when another watch of the process closes its
// watchers, and after a read ends as a safety net: 5s, twice as long after
// each safety read that finds no change, up to 60s. With no reader open,
// no watcher or timer runs, and the list is cleared. A folder in no repo
// gets one watcher of the folder itself, without recursion: a `git init` in
// it starts the watchers of the new repo and a read, with no reopen.
//
// The watcher is `fs.watch` of Node, as Bun gives it, in recursive mode: on
// macOS one FSEvents stream covers the whole tree, with no handle per
// folder, and it needs no native module in the compiled runner. Paths that
// git ignores (`node_modules`, build output) and the inside of `.git` start
// no read: `HEAD`, the index and the refs start one through watchers of the
// git folders, which are outside the work tree in a linked worktree.
import {
  type ChangesError,
  type ChangesView,
  PLACE_FILES_CAP,
  type PlaceChanges,
  type PlaceFile,
} from "@jrnxf/tiller/chat/protocol"
import { realpathSync, watch, type FSWatcher } from "node:fs"
import { lstat, realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { scheduler } from "node:timers/promises"

import { repositoryOfRemote } from "../github/client"
import {
  GitError,
  HOOK_LIST,
  hookNames,
  offKeysRefusal,
  hooksOff,
  NO_TRACE,
  onPush,
  pushedHead,
  safeGit,
} from "../github/git"
import { readSmallFile } from "../launchd/starts"
import { MissingTool, trustedPath } from "../system/tools"
import { changedFiles, type FileMemo, type Git, LITERAL } from "./change-files"
import { holdTables, withMoves } from "./renames"

/**
 * The looks again for a `.git` folder that has no `HEAD` yet, one each
 * `maxWaitMs` (`GIT_WAITS` × `maxWaitMs` in all). `git init` and `git
 * clone` write `HEAD` within a few ms of `.git`, so only a slow copy of a
 * `.git` folder waits longer. A look that fails (a time limit or a git
 * fault) also looks again, on the same count. A later change of `.git`, tool
 * result or turn end still finds it after that. Known limit: a file fixed in
 * place inside `.git` after the last look (for example a broken `HEAD`)
 * changes neither the inode nor the mtime of `.git`, so only a tool result,
 * a turn end or a reopen finds that repo.
 */
const GIT_WAITS = 10

/** The `.git` of a folder, as a key that changes with each new entry. */
async function gitKey(folder: string) {
  const info = await lstat(join(folder, ".git")).catch(() => null)
  return info === null ? null : `${info.ino}:${info.mtimeMs}`
}

/** The time limit of one read, in ms. */
export const CHANGES_LIMIT_MS = 2_000

/** The tree of no file: what a repository with no commit compares against. */
const EMPTY_TREE_ARGS = [
  "hash-object",
  "--no-filters",
  "-t",
  "tree",
  "/dev/null",
]

/** The refs that can be the base branch, after the target of `origin/HEAD`. */
const BASE_REFS = [
  "refs/remotes/origin/main",
  "refs/remotes/origin/master",
  "refs/heads/main",
  "refs/heads/master",
]

/** The text of the timeout of a read. */
const TOO_LONG = "The read of the changes took too long."

/** A read that took longer than its limit. */
export class ChangesTimeout extends Error {
  constructor() {
    super(TOO_LONG)
  }
}

/**
 * The work tree of a place, its git folder, and the git folder that its
 * worktrees share (the same folder outside a linked worktree).
 */
export type GitPlace = { top: string; gitDir: string; commonDir: string }

/** The base branch of a place, as a full ref and as the panel names it. */
type Base = { ref: string; name: string }

/**
 * What a watch keeps from one read to the next. `refs` holds only while
 * the watchers of the git folders run (`keepRefs`): a change of `HEAD` or
 * a ref clears it. The counts hold while the size and the time of the file
 * stay the same. `commits` counts from one commit to another, so it holds
 * until one of the two moves.
 */
export type ChangesMemo = {
  keepRefs: boolean
  /** Counts each clear, so a read that a clear overtook keeps nothing. */
  epoch: number
  refs: {
    folder: string
    place: GitPlace
    base: Base | null
    current: string | null
    remote: { ref: string; sha: string | null } | null
    offGithub: boolean
  } | null
  counts: FileMemo
  commits: { from: string; since: string; count: number } | null
}

export function newChangesMemo(): ChangesMemo {
  return {
    keepRefs: false,
    epoch: 0,
    refs: null,
    counts: { rows: new Map() },
    commits: null,
  }
}

/**
 * The start of a git call of the changes view: `safeGit`, with a git older
 * than 2.45 as a `GitError`, so an owner commit gives its text.
 */
function gitStart(): string[] {
  try {
    return safeGit()
  } catch (error) {
    if (error instanceof MissingTool) throw new GitError(error.message)
    throw error
  }
}

/**
 * Runs git, and gives its output. A code that is not 0 is for the caller.
 * It throws when git cannot start, and `ChangesTimeout` when `signal`
 * aborts. Each call takes `SAFE_CONFIG`, so no hook of a hooks folder,
 * file system monitor or lazy fetch of the config of the place runs,
 * `hooksOff`, so no hook of the config runs, and `NO_TRACE`, so git writes
 * no trace2 file. A call that prints paths takes `bytes`:
 * its output is then one char for each byte (latin1), so a name that is not
 * UTF-8 keeps its bytes. The hooks to turn off come from `hookList`, once
 * for each `signal` and repository.
 */
async function git(
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
  input?: string | Uint8Array | ReadableStream<Uint8Array>,
  config: Record<string, string> = {},
  { bytes = false }: { bytes?: boolean } = {},
): Promise<{ code: number; out: string; err: string }> {
  const env = {
    ...process.env,
    // An inherited `-c` wins over `hooksOff` and `noFilters`, and
    // `GIT_CONFIG` points the list call of `git config` at another file.
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_CONFIG: undefined,
    // As `git()` of `github/git.ts`: with the repository of a parent
    // process, `noFilters` would read the drivers of another config.
    GIT_DIR: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_WORK_TREE: undefined,
    // A program that git runs comes from a trusted folder too.
    PATH: trustedPath(),
    // No read writes the index, including an optional refresh.
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
    ...NO_TRACE,
    ...config,
  }
  const off = hooksOff(await hookList(cwd, signal, env), env)
  return gitOnce(cwd, args, signal, input, { ...env, ...off }, undefined, bytes)
}

/**
 * The hook lists of each `signal`: one read, one owner commit check or one
 * ignore check. Each key is a repository, as `git()` names it.
 */
const hookLists = new WeakMap<
  AbortSignal,
  Map<string, Promise<ReadonlySet<string>>>
>()

/**
 * The hook names of `HOOK_LIST` in `cwd`, listed once for each `signal`
 * and repository, not once for each call: the list was 7 of the 14 git
 * spawns of a read, and each spawn costs the runner about 12-16ms of CPU.
 * The filter and pathspec keys of `env` name no hook, so they share the
 * list.
 *
 * No call of a change read writes the index or a ref, or fires a hook
 * event. The list alone cannot protect a call that fires one, since a
 * later Git process can see a different config.
 */
function hookList(
  cwd: string,
  signal: AbortSignal,
  env: Record<string, string | undefined>,
): Promise<ReadonlySet<string>> {
  let lists = hookLists.get(signal)
  if (lists === undefined) {
    lists = new Map()
    hookLists.set(signal, lists)
  }
  const key = [cwd, env.GIT_DIR ?? "", env.GIT_WORK_TREE ?? ""].join("\0")
  let listed = lists.get(key)
  if (listed === undefined) {
    // The output goes to `names` as it comes, so the runner never holds it.
    const names = hookNames()
    listed = gitOnce(cwd, HOOK_LIST, signal, undefined, env, names).then(
      (run) => {
        // 1: no hook key.
        if (run.code !== 0 && run.code !== 1) ok(run, "config")
        return names.end()
      },
    )
    lists.set(key, listed)
  }
  return listed
}

/** How long a git has after SIGTERM before SIGKILL, in ms. */
const KILL_WAIT_MS = 200

/**
 * One git call, with `SAFE_CONFIG` and the environment `env`. With `names`,
 * the stdout goes there, not to `out`. With `bytes`, the stdout is
 * one char for each byte (latin1).
 */
async function gitOnce(
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
  input: string | Uint8Array | ReadableStream<Uint8Array> | undefined,
  env: Record<string, string | undefined>,
  names?: { push: (chunk: Uint8Array) => void },
  bytes = false,
): Promise<{ code: number; out: string; err: string }> {
  if (signal.aborted) throw new ChangesTimeout()
  const written = typeof input === "string" || input instanceof Uint8Array
  const start = () =>
    Bun.spawn([...gitStart(), ...args], {
      cwd,
      signal,
      stdin: written ? "pipe" : (input ?? "ignore"),
      stdout: "pipe",
      stderr: "pipe",
      env,
    })
  let child: ReturnType<typeof start>
  try {
    child = start()
  } catch (error) {
    // The off keys of hooks or filter drivers passed the room that an exec
    // gives: 1 MiB on macOS, a quarter of the stack limit on Linux (6 MiB at most).
    if (error instanceof Error && "code" in error && error.code === "E2BIG") {
      throw new Error(offKeysRefusal(env), { cause: error })
    }
    throw error
  }
  // The signal sends SIGTERM. A git that ignores it, or a child of git that
  // holds its output, must not hold the read.
  const late = Promise.withResolvers<never>()
  const stop = () => {
    late.reject(new ChangesTimeout())
    setTimeout(() => child.kill("SIGKILL"), KILL_WAIT_MS)
  }
  signal.addEventListener("abort", stop, { once: true })
  try {
    return await Promise.race([outputOf(child), late.promise])
  } finally {
    signal.removeEventListener("abort", stop)
  }

  async function outputOf({ stdin, stdout, stderr, exited }: typeof child) {
    if (names !== undefined) {
      // The stderr is read at once, so a long one never stops git.
      const err = new Response(stderr).text()
      for await (const chunk of stdout) names.push(chunk)
      const [code, said] = await Promise.all([exited, err])
      if (signal.aborted) throw new ChangesTimeout()
      return { code, out: "", err: said }
    }
    if (written && stdin !== undefined) {
      // Git can exit before it reads all of its input. The EPIPE is no crash.
      void Promise.resolve(stdin.write(input)).catch(() => {})
      void Promise.resolve(stdin.end()).catch(() => {})
    }
    const [out, err, code] = await Promise.all([
      bytes
        ? new Response(stdout)
            .arrayBuffer()
            .then((data) => Buffer.from(data).toString("latin1"))
        : new Response(stdout).text(),
      new Response(stderr).text(),
      exited,
    ])
    if (signal.aborted) throw new ChangesTimeout()
    return { code, out, err }
  }
}

/** A git command that ended with a code that is not 0, and what git said. */
export class GitFailed extends Error {
  constructor(
    readonly what: string,
    readonly code: number,
    /** The first line of git's message, uncut, or "" for none. */
    readonly said: string,
  ) {
    super(`git ${what} ended with code ${code}.`)
  }
}

/** The most characters of git's message that a failure keeps. */
const SAID_CAP = 160

/** A control character: git prints each byte of a path as it is. */
// oxlint-disable-next-line no-control-regex -- the point is to drop them
const CONTROL = /[\u0000-\u001f\u007f]/g

/**
 * The first `fatal:` or `error:` line of a git stderr, else its first line,
 * with no `fatal:`, `error:` or `warning:` prefix and no control character.
 * Uncut, so a match sees all of it.
 */
export function gitSaid(err: string): string {
  const lines = err
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  const line =
    lines.find((each) => /^(fatal|error): /.test(each)) ?? lines[0] ?? ""
  return line.replace(/^(fatal|error|warning): /, "").replace(CONTROL, " ")
}

/** Text cut to `SAID_CAP` characters. */
function cut(text: string): string {
  return text.length > SAID_CAP ? `${text.slice(0, SAID_CAP - 1)}…` : text
}

/**
 * The most characters of git's message that a match reads. Far above
 * `SAID_CAP`, so a normal line is read whole, and a long one cannot hold up
 * the runner.
 */
const MATCH_CAP = 2048

/**
 * The places that the cause of a failed read must not show as they are:
 * the folder and the home folder of the runner, each by its path and its
 * real path, after links.
 */
export type HiddenRoots = {
  readonly folders: readonly string[]
  readonly homes: readonly string[]
}

/** The home folder of the runner and its real path, found once. */
let runnerHomes: readonly string[] | null = null

/** The roots of the runner, with the folder paths `folders`. Never throws. */
export function runnerRoots(folders: readonly string[] = []): HiddenRoots {
  if (runnerHomes === null) {
    const homes: string[] = []
    try {
      const home = homedir()
      homes.push(home)
      homes.push(realpathSync.native(home))
    } catch {
      // No home, or no real path: the paths found so far.
    }
    runnerHomes = homes
  }
  return { folders, homes: runnerHomes }
}

/** A character that goes on with a file name. */
const NAME_ON = /[\p{L}\p{N}_+-]/u

/** True when a path part ends at `at`: the end, or no name goes on. */
function partEnds(text: string, at: number): boolean {
  const next = text.charAt(at)
  if (next === ".") return !NAME_ON.test(text.charAt(at + 1))
  return next === "" || !NAME_ON.test(next)
}

/**
 * `text` with each exact spelling of `roots` swapped (thread protocol spec
 * 5.3): the folder and a "/" for nothing, so a path in it reads relative
 * ("src/a.ts"), the bare folder for "this folder", and the home folder for
 * "~". The longest spelling wins where two start at one place, and a bare
 * spelling counts only where its last part ends, so "/home/<name>/repo" is
 * not the folder "/home/<name>/r". Plain text compares only, so no path or
 * name can break a pattern, and every other character stays as git printed
 * it.
 */
export function hidePaths(text: string, roots: HiddenRoots): string {
  /** Each spelling, what it gives way to, and whether it is bare. */
  const swaps = new Map<string, { to: string; bare: boolean }>()
  const add = (spelling: string, to: string, bare: boolean) => {
    if (spelling !== "" && !swaps.has(spelling)) {
      swaps.set(spelling, { to, bare })
    }
  }
  for (const folder of roots.folders) {
    const path = folder.replace(/\/+$/, "")
    if (path === "") continue
    add(`${path}/`, "", false)
    add(path, "this folder", true)
  }
  for (const home of roots.homes) add(home.replace(/\/+$/, ""), "~", true)
  const order = [...swaps].toSorted(([a], [b]) => b.length - a.length)
  let out = ""
  let from = 0
  let at = 0
  while (at < text.length) {
    const hit = order.find(
      ([spelling, { bare }]) =>
        text.startsWith(spelling, at) &&
        (!bare || partEnds(text, at + spelling.length)),
    )
    if (hit === undefined) {
      at++
      continue
    }
    out += text.slice(from, at) + hit[1].to
    at += hit[0].length
    from = at
  }
  return out + text.slice(from)
}

/** The scope of a git config file, as the panel names it. */
function configScope(path: string, roots: HiddenRoots): string {
  if (/(^|\/)\.git\/(config|config\.worktree)$/.test(path)) {
    return "the git config of this repo"
  }
  if (path.startsWith("/etc/") || path.endsWith("/etc/gitconfig")) {
    return "the system git config"
  }
  if (/(^|\/)\.gitconfig$|(^|\/)git\/config$/.test(path)) {
    return "the global git config"
  }
  return `the git config file ${hidePaths(path, roots)}`
}

/** Throws when a git command ended with a code that is not 0. */
function ok(
  run: { code: number; out: string; err?: string },
  what: string,
): string {
  if (run.code !== 0)
    throw new GitFailed(what, run.code, gitSaid(run.err ?? ""))
  return run.out
}

/**
 * The known refusals of git, as plain text, or null for another message.
 * Each pattern matches the text of git 2.54.0.
 */
function knownRefusal(said: string, roots: HiddenRoots): string | null {
  const config = /^bad config line (\d+) in (file|blob) (.+)$/.exec(said)
  if (config !== null) {
    const where =
      config[2] === "blob"
        ? "a git config blob"
        : configScope(config[3] ?? "", roots)
    // A config path of any length: cut as every other cause.
    return cut(`Git cannot read line ${config[1]} of ${where}.`)
  }
  if (/index file (smaller than expected|corrupt)|bad index file/.test(said)) {
    return "The git index of this folder is damaged."
  }
  if (said.includes("detected dubious ownership")) {
    return "Git does not trust this folder, because another user owns it."
  }
  if (said.endsWith("Permission denied")) {
    // The plain words go first, so the cut at the end keeps them.
    return cut(`Git may not open a file it needs: ${hidePaths(said, roots)}`)
  }
  return null
}

/** The first line of what `error` says, at most `MATCH_CAP` characters. */
function firstLine(error: unknown): string {
  if (error instanceof GitFailed) return error.said.slice(0, MATCH_CAP)
  if (!(error instanceof Error)) return ""
  return (error.message.split("\n")[0] ?? "").trim().slice(0, MATCH_CAP)
}

/** The cause when no other text is safe. */
const FAILED = "The read of the changes failed."

/** The cause when a git program that the runner found before is gone. */
const NO_GIT = "The runner cannot start git, because the git program is gone."

/** The cause when the folder of the read is gone, whatever git said. */
const NO_FOLDER = "The folder of this thread is gone."

/** The cause of `readFailure`, which may throw. */
function causeOf(error: unknown, roots: HiddenRoots): string {
  if (error instanceof ChangesTimeout) return TOO_LONG
  const said = firstLine(error)
  if (error instanceof GitFailed) {
    const known = knownRefusal(said, roots)
    if (known !== null) return known
    return said === ""
      ? error.message
      : cut(`git ${error.what} failed: ${hidePaths(said, roots)}`)
  }
  // A file that the runner reads directly.
  if (error instanceof Error && "code" in error && "path" in error) {
    if (error.code === "EACCES" || error.code === "EPERM") {
      return cut(
        `The runner may not read ${hidePaths(String(error.path).slice(0, MATCH_CAP), roots)}.`,
      )
    }
    // The folder of the call is there: `failedRead` looks at it first.
    if (
      error.code === "ENOENT" &&
      "syscall" in error &&
      error.syscall === "posix_spawn"
    ) {
      return NO_GIT
    }
  }
  return said === "" ? FAILED : cut(hidePaths(said, roots))
}

/**
 * Why a read of the changes failed, as one plain sentence for the panel
 * (thread protocol spec 5.3): a known git refusal in plain words, else a
 * short raw cause, with the folder and the home folder of `roots` hidden.
 * Never a stack, and never a throw: the watch calls it in a `catch`, where
 * a throw would end the runner.
 */
export function readFailure(error: unknown, roots?: HiddenRoots): string {
  const hidden = roots ?? runnerRoots()
  try {
    return causeOf(error, hidden)
  } catch {
    // The plain line of git with the two swaps, else plain words.
    try {
      const said = firstLine(error)
      return said === "" ? FAILED : cut(hidePaths(said, hidden))
    } catch {
      return FAILED
    }
  }
}

/**
 * Why a read of the changes of `folder` failed: `readFailure`, with a
 * folder that is gone in plain words. A start of git in such a folder gives
 * the same error as a missing git, so the folder decides. It never throws.
 */
export async function failedRead(
  folder: string,
  error: unknown,
): Promise<string> {
  const gone = await stat(folder).then(
    () => false,
    (failed: NodeJS.ErrnoException) => failed.code === "ENOENT",
  )
  if (gone) return NO_FOLDER
  // The folder reads relative, by its path and its real path.
  const real = await realpath(folder).catch(() => folder)
  return readFailure(error, runnerRoots([folder, real]))
}

/** The keys of a filter driver that turn it off. */
const FILTER_OFF = { clean: "", smudge: "", process: "", required: "false" }

// Every scope of the config counts (`noFilters` reads it with no scope
// option), so the text names no folder.
const DRIVER_NOT_UTF8 = "A filter driver name in the git config is not UTF-8."

/** A config key of a filter driver, with the name of the driver and the key. */
const DRIVER_KEY = /^filter\.(.*)\.(clean|smudge|process|required)$/s

/**
 * Owner commits and drafts only. Change counts never rely on this list.
 * The config that turns off each filter driver of the place, as the
 * `GIT_CONFIG_COUNT` keys of the environment of git. A diff of the work
 * tree runs the `clean` command of the driver that `.gitattributes` names,
 * and an agent can write the config of the place and the owner's
 * `~/.gitconfig`. So each driver of each scope is off, `git-lfs` too: an
 * LFS file whose stat changed can then show as changed. The keys are in the
 * environment, not in `-c`, as git splits `-c` at the first `=`, and the
 * name of a driver can hold one.
 *
 * A driver name that is not UTF-8 throws a `GitError`, as no key can turn
 * that driver off exactly.
 *
 * `drivers` holds each driver whose last `clean` or `process` value is a
 * command: an owner commit refuses a path that one of them filters (owner
 * git spec 5.2). A key with no value counts as a command.
 *
 * The limit: git reads the config again in the next call. An agent that
 * adds a driver between the two calls can still run it.
 *
 * `pin` names the repository with `GIT_DIR` and `GIT_WORK_TREE`, as an
 * owner commit does after its check, so a `.git` file that changes reads
 * no other repository. The same holds for `pin` of `filteredPaths` and
 * `refsOf`.
 */
export async function noFilters(
  top: string,
  signal: AbortSignal,
  pin: Record<string, string> = {},
): Promise<{ config: Record<string, string>; drivers: Set<string> }> {
  const found = await git(
    top,
    [
      "config",
      "--null",
      "--get-regexp",
      String.raw`^filter\..*\.(clean|smudge|process|required)$`,
    ],
    signal,
    undefined,
    pin,
  )
  // 1: no such key.
  if (found.code === 1) return { config: {}, drivers: new Set() }
  const names = new Set<string>()
  /** The last `clean` or `process` value of each driver, by its key. */
  const commands = new Map<string, { name: string; value: string | null }>()
  // Each entry is `key\nvalue`, or only `key` for a key with no value.
  for (const entry of ok(found, "config").split("\0")) {
    const end = entry.indexOf("\n")
    const key = end === -1 ? entry : entry.slice(0, end)
    const match = DRIVER_KEY.exec(key)
    if (match === null) continue
    // The name can be empty: `[filter ""]`, which `filter=` names.
    const [, name = "", kind] = match
    // Each invalid UTF-8 sequence becomes U+FFFD, so the off key would name
    // another driver.
    if (name.includes("\uFFFD")) throw new GitError(DRIVER_NOT_UTF8)
    names.add(name)
    if (kind === "clean" || kind === "process") {
      commands.set(key, {
        name,
        value: end === -1 ? null : entry.slice(end + 1),
      })
    }
  }
  const drivers = new Set<string>()
  for (const { name, value } of commands.values()) {
    if (value !== "") drivers.add(name)
  }
  // Keys that the environment of the runner holds already stay first.
  const start = Number(process.env.GIT_CONFIG_COUNT) || 0
  const config: Record<string, string> = {}
  let count = start
  for (const name of names) {
    for (const [key, value] of Object.entries(FILTER_OFF)) {
      config[`GIT_CONFIG_KEY_${count}`] = `filter.${name}.${key}`
      config[`GIT_CONFIG_VALUE_${count}`] = value
      count += 1
    }
  }
  if (count > start) config.GIT_CONFIG_COUNT = String(count)
  return { config, drivers }
}

/**
 * The paths whose git filter is one of `drivers`: a driver that runs a
 * `clean` or `process` command. `git check-attr` reads the attributes and
 * runs no program. A filter that is set with no driver name counts too, so
 * the check fails closed. With `bytes`, each path is one char for each byte
 * (latin1), in and out, as the changes read keeps them. The driver names
 * stay UTF-8.
 */
export async function filteredPaths(
  top: string,
  paths: readonly string[],
  drivers: ReadonlySet<string>,
  signal: AbortSignal,
  pin: Record<string, string> = {},
  bytes = false,
): Promise<string[]> {
  if (drivers.size === 0 || paths.length === 0) return []
  const list = paths.map((path) => `${path}\0`).join("")
  const run = await git(
    top,
    ["check-attr", "-z", "--stdin", "filter"],
    signal,
    bytes ? Buffer.from(list, "latin1") : list,
    pin,
    { bytes },
  )
  // Each answer is three fields: the path, `filter` and the value.
  const fields = ok(run, "check-attr").split("\0")
  const found: string[] = []
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const path = fields[at] ?? ""
    const field = fields[at + 2] ?? ""
    const value = bytes ? Buffer.from(field, "latin1").toString("utf8") : field
    if (drivers.has(value) || value === "set") found.push(path)
  }
  return found
}

/**
 * The work tree and the git folders of a folder. Null only when git says
 * that the folder is in no work tree. Any other failure throws, so the
 * watch keeps the last list.
 */
export async function locate(
  folder: string,
  signal: AbortSignal = AbortSignal.timeout(CHANGES_LIMIT_MS),
): Promise<GitPlace | null> {
  const found = await git(
    folder,
    [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--absolute-git-dir",
      "--git-common-dir",
    ],
    signal,
  )
  if (found.code !== 0) {
    // A folder in no repository, or in the git folder or a bare one.
    if (/not a git repository|must be run in a work tree/i.test(found.err)) {
      return null
    }
    ok(found, "rev-parse")
  }
  const [top = "", gitDir = "", commonDir = ""] = found.out.split("\n")
  if (top === "" || gitDir === "" || commonDir === "") {
    throw new Error("git rev-parse gave no work tree.")
  }
  return { top, gitDir, commonDir: resolve(folder, commonDir) }
}

/**
 * The base branch of a place and its current branch. The base is the
 * target of `origin/HEAD`, else `origin/main`, `origin/master`, `main`,
 * `master`: the remote first, so a stale local `main` never wins. Never the
 * current branch.
 */
export async function refsOf(
  top: string,
  signal: AbortSignal,
  pin: Record<string, string> = {},
): Promise<{
  base: Base | null
  current: string | null
  remote: { ref: string; sha: string | null } | null
}> {
  const [refs, head] = await Promise.all([
    git(
      top,
      [
        "for-each-ref",
        "--format=%(refname)%09%(symref)",
        "refs/remotes/origin/HEAD",
        ...BASE_REFS,
      ],
      signal,
      undefined,
      pin,
    ),
    git(top, ["symbolic-ref", "-q", "HEAD"], signal, undefined, pin),
  ])
  ok(refs, "for-each-ref")
  // 1: `HEAD` is detached, so no branch is current.
  if (head.code > 1) ok(head, "symbolic-ref")
  const current = head.code === 0 ? head.out.trim() : null
  const found = new Map<string, string>()
  for (const line of refs.out.split("\n")) {
    const [ref = "", symref = ""] = line.split("\t")
    if (ref !== "") found.set(ref, symref)
  }
  const target = found.get("refs/remotes/origin/HEAD") ?? ""
  let base: Base | null = null
  for (const ref of [target, ...BASE_REFS]) {
    if (ref === "" || ref === current) continue
    if (ref !== target && !found.has(ref)) continue
    base = { ref, name: ref.replace(/^refs\/(heads|remotes)\//, "") }
    break
  }
  // The remote branch of the current branch, as the last fetch saw it, with
  // its commit or null. A push of the runner writes no ref (`setUpstream`
  // of git.ts): `pushedHead` gives the pushed commit until a fetch moves
  // this ref. A pattern of `for-each-ref` matches a prefix, so only the
  // exact line counts.
  let remote: { ref: string; sha: string | null } | null = null
  if (current !== null) {
    const ref = current.replace(/^refs\/heads\//, "refs/remotes/origin/")
    const has = await git(
      top,
      ["for-each-ref", "--format=%(refname)%09%(objectname)", ref],
      signal,
      undefined,
      pin,
    )
    const line = ok(has, "for-each-ref")
      .split("\n")
      .find((entry) => entry.startsWith(`${ref}\t`))
    remote = { ref, sha: line?.slice(ref.length + 1) ?? null }
  }
  return { base, current, remote }
}

/**
 * The files of a git folder that say what git is in the middle of, and its
 * name. The first that is there counts: a rebase that stops on a conflict
 * can leave a file of a cherry-pick or a merge too.
 */
const OPERATIONS = [
  ["rebase-merge", "rebase"],
  // `git am`, and not `git rebase --apply`, makes `applying`.
  ["rebase-apply/applying", "git am"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
] as const

/** The folder of a cherry-pick or a revert of more than one commit. */
const SEQUENCER = "sequencer"

/** The most bytes of its list, about 10,000 commits. */
const TODO_LIMIT = 1024 * 1024

/** Their names in the git folder itself, for its watcher. */
const OPERATION_FILES: ReadonlySet<string> = new Set([
  ...OPERATIONS.map(([file]) => file),
  SEQUENCER,
])

/**
 * The operation of the commits that wait in the sequencer, or null. A
 * `git commit` that resolves a conflict removes `CHERRY_PICK_HEAD`, and the
 * other commits still wait. The first word of the list says what they are, as
 * `git status` reads it.
 */
function sequenced(gitDir: string): string | null {
  const todo = readSmallFile(join(gitDir, SEQUENCER, "todo"), TODO_LIMIT) ?? ""
  const word = /^\s*(\w+)\s/.exec(todo)?.[1]
  if (word === "pick" || word === "p") return "cherry-pick"
  return word === "revert" ? "revert" : null
}

/**
 * The operation that git is in the middle of in a work tree, such as a merge
 * with conflicts, or null. Until it ends, `git switch` refuses, and a commit
 * of the runner would lose the other side of a merge.
 */
export async function operationOf(gitDir: string): Promise<string | null> {
  const found = await Promise.all(
    OPERATIONS.map(([file]) =>
      lstat(join(gitDir, file)).then(
        () => true,
        () => false,
      ),
    ),
  )
  return OPERATIONS[found.indexOf(true)]?.[1] ?? sequenced(gitDir)
}

/** The most bytes of the file with the branch of a rebase. */
const HEAD_NAME_LIMIT = 4 * 1024

/**
 * The branch that a rebase moves, such as `feat/x`, or null. `HEAD` is
 * detached until the rebase ends. A rebase of a detached `HEAD` has none.
 */
function rebasedBranch(gitDir: string): string | null {
  for (const folder of ["rebase-merge", "rebase-apply"]) {
    const name = readSmallFile(
      join(gitDir, folder, "head-name"),
      HEAD_NAME_LIMIT,
    )?.trim()
    // A file cut after the prefix has no name either.
    if (name?.startsWith("refs/heads/") === true && name !== "refs/heads/")
      return name.slice("refs/heads/".length)
  }
  return null
}

/**
 * The `origin` remote of a place is missing or not on github.com, so no
 * push and no pull request of the app can work (`originOf` of git.ts).
 */
async function offGithubOf(top: string, signal: AbortSignal) {
  const found = await git(top, ["config", "--get", "remote.origin.url"], signal)
  // 1: no such key.
  if (found.code === 1) return true
  return repositoryOfRemote(ok(found, "config")) === null
}

/**
 * A branch that an owner commit may change: a branch is checked out, and
 * it is not the base branch (owner git spec 5.2). A local `main` or
 * `master` always counts as the base.
 */
export function ownBranch(
  base: { name: string } | null,
  current: string | null,
): boolean {
  if (current === null || BASE_REFS.includes(current)) return false
  return (
    base === null ||
    current !== `refs/heads/${base.name.replace(/^origin\//, "")}`
  )
}

/**
 * Where the count of the commits ahead starts: the last push of the runner
 * while the remote ref is still where it was at that push, and while
 * `HEAD` still holds the pushed commit, else the remote ref, else the merge
 * base. A branch made again with the same name does not hold it.
 */
async function aheadSince(
  known: {
    place: GitPlace
    current: string | null
    remote: { ref: string; sha: string | null } | null
  },
  mergeBase: string | null,
  signal: AbortSignal,
): Promise<string | null> {
  const { place, current, remote } = known
  if (current === null || remote === null) return mergeBase
  const fallback = remote.sha === null ? mergeBase : remote.ref
  const pushed = pushedHead(
    place.commonDir,
    current.replace(/^refs\/heads\//, ""),
    remote.sha,
  )
  if (pushed === null) return fallback
  const holds = await git(
    place.top,
    ["merge-base", "--is-ancestor", pushed, "HEAD"],
    signal,
  )
  // 1: not an ancestor. Above 1: git does not have the commit (pruned).
  return holds.code === 0 ? pushed : fallback
}

/** The commits of `HEAD` that `since` lacks, or all of them with none. */
function aheadOf(top: string, since: string | null, signal: AbortSignal) {
  return git(
    top,
    [
      "rev-list",
      "--count",
      "--end-of-options",
      "HEAD",
      ...(since === null ? [] : [`^${since}`]),
    ],
    signal,
  )
}

/** The commits of `from` that `since` lacks. It asks git once for each pair. */
async function commitsSince(
  top: string,
  from: string,
  since: string,
  memo: ChangesMemo,
  signal: AbortSignal,
): Promise<number> {
  const kept = memo.commits
  if (kept?.from === from && kept.since === since) return kept.count
  const found = await git(
    top,
    ["rev-list", "--count", "--end-of-options", from, `^${since}`],
    signal,
  )
  const count = Number(ok(found, "rev-list").trim())
  memo.commits = { from, since, count }
  return count
}

/** Throws on bytes that are not UTF-8. */
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/** The escapes of `quote_c_style` in git (quote.c), by byte. */
const C_ESCAPES: Record<number, string> = {
  7: "a",
  8: "b",
  9: "t",
  10: "n",
  11: "v",
  12: "f",
  13: "r",
  34: '"',
  92: "\\",
}

/**
 * The name of a path on the wire, from its bytes (one char for each byte).
 * A valid UTF-8 name goes as it is. Any other name, and a valid name that
 * starts with `"` or holds a byte below 0x20 or 0x7f, goes as git quotes
 * it with `core.quotePath=true` (`"n\376"`, `"a\tb"`), with the mark
 * `unreadable`. So a quoted path on the wire always starts with `"`, a
 * plain one never does, and two names never share a row.
 */
export function wirePath(raw: string): { path: string; unreadable?: true } {
  const text = utf8Of(raw)
  const control = Buffer.from(raw, "latin1").some((b) => b < 0x20 || b === 0x7f)
  if (text !== null && !text.startsWith('"') && !control) return { path: text }
  let quoted = '"'
  for (const byte of Buffer.from(raw, "latin1")) {
    const escape = C_ESCAPES[byte]
    if (escape !== undefined) quoted += `\\${escape}`
    else if (byte < 0x20 || byte >= 0x7f) {
      quoted += `\\${byte.toString(8).padStart(3, "0")}`
    } else quoted += String.fromCharCode(byte)
  }
  return { path: `${quoted}"`, unreadable: true }
}

/** The text of a name (one char for each byte), or null when it is not UTF-8. */
function utf8Of(raw: string): string | null {
  try {
    return STRICT_UTF8.decode(Buffer.from(raw, "latin1"))
  } catch {
    return null
  }
}

const listOf = (files: PlaceFile[]) => ({
  files: files
    .slice(0, PLACE_FILES_CAP)
    .map((file) => ({ ...file, ...wirePath(file.path) })),
  more: Math.max(0, files.length - PLACE_FILES_CAP),
})

/**
 * Git supplies object IDs and attributes. All work-tree comparisons run here.
 * A `signal` of the caller ends the read, in the place of `limitMs`.
 */
export async function readChanges(
  folder: string,
  {
    limitMs = CHANGES_LIMIT_MS,
    memo,
    signal = AbortSignal.timeout(limitMs),
  }: { limitMs?: number; memo?: ChangesMemo; signal?: AbortSignal } = {},
): Promise<PlaceChanges | null> {
  const held = memo ?? newChangesMemo()
  try {
    return await readWith(folder, signal, held)
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw new ChangesTimeout()
    throw error
  }
}

/**
 * What the two views compare against: `from`, which is `HEAD` or the tree of
 * no file in a repository with no commit (`born` false), and the merge-base
 * with the base branch, or null for no branch view.
 */
export async function comparedCommits(
  top: string,
  base: Base | null,
  signal: AbortSignal,
) {
  const head = await git(
    top,
    ["rev-parse", "-q", "--verify", "HEAD^{commit}"],
    signal,
  )
  if (head.code > 1) ok(head, "rev-parse")
  // A repository with no commit compares against the tree of no file.
  const from =
    head.code === 0
      ? head.out.trim()
      : ok(await git(top, EMPTY_TREE_ARGS, signal), "hash-object").trim()
  let mergeBase: string | null = null
  if (base !== null && head.code === 0) {
    const found = await git(top, ["merge-base", "HEAD", base.ref], signal)
    // 1: no common commit, so no branch view.
    if (found.code > 1) ok(found, "merge-base")
    if (found.code === 0) mergeBase = found.out.trim()
  }
  return { from, born: head.code === 0, mergeBase }
}

/**
 * The git of a comparison: a path is one char for each byte, and a code that
 * is not 0 throws.
 */
export function bytesGit(
  top: string,
  signal: AbortSignal,
  config: Record<string, string> = {},
): Git {
  return async (args, input) => {
    const result = await git(
      top,
      args,
      signal,
      input,
      { GIT_NO_REPLACE_OBJECTS: "1", ...config },
      { bytes: true },
    )
    if (args[0] === "config" && result.code === 1) return ""
    return ok(result, args[0] ?? "")
  }
}

async function readWith(
  folder: string,
  signal: AbortSignal,
  memo: ChangesMemo,
): Promise<PlaceChanges | null> {
  const epoch = memo.epoch
  let known = memo.keepRefs && memo.refs?.folder === folder ? memo.refs : null
  if (known === null) {
    const place = await locate(folder, signal)
    if (place === null) return null
    const [{ base, current, remote }, offGithub] = await Promise.all([
      refsOf(place.top, signal),
      offGithubOf(place.top, signal),
    ])
    known = { folder, place, base, current, remote, offGithub }
    if (memo.keepRefs && memo.epoch === epoch) memo.refs = known
  }
  const { top, gitDir, commonDir } = known.place
  const { base, current } = known
  const { from, born, mergeBase } = await comparedCommits(top, base, signal)
  const own = born && ownBranch(base, current)
  const run = bytesGit(top, signal)
  const [{ head: uncommitted, branch, filtered }, ahead, operation, commits] =
    await Promise.all([
      changedFiles(
        top,
        known.place.gitDir,
        from,
        mergeBase,
        run,
        memo.counts,
        signal,
      ),
      own
        ? aheadSince(known, mergeBase, signal).then((since) =>
            aheadOf(top, since, signal),
          )
        : null,
      operationOf(known.place.gitDir),
      mergeBase === null ? 0 : commitsSince(top, from, mergeBase, memo, signal),
    ])
  if (signal.aborted) throw new ChangesTimeout()
  const rebasing =
    current === null && operation === "rebase" ? rebasedBranch(gitDir) : null
  const lists = {
    uncommitted: listOf(uncommitted),
    branch: listOf(branch),
  }
  const moves = async (view: ChangesView) => {
    const { files: rows, more } = lists[view]
    const shown = { top, gitDir, view, rows, more, from, mergeBase }
    const gitOf = (until: AbortSignal) => bytesGit(top, until, LITERAL)
    return { files: await withMoves(shown, gitOf, signal), more }
  }
  return {
    uncommitted: await moves("uncommitted"),
    ...(mergeBase === null || base === null
      ? {}
      : { branch: { ...(await moves("branch")), base: base.name, commits } }),
    ...(current === null
      ? {}
      : { current: current.replace(/^refs\/heads\//, "") }),
    ...(filtered.length === 0
      ? {}
      : { filtered: filtered.map((path) => wirePath(path).path) }),
    ...(own && ahead !== null
      ? { head: from, ahead: Number(ok(ahead, "rev-list").trim()) }
      : {}),
    ...(operation === null ? {} : { operation }),
    ...(rebasing === null ? {} : { rebasing }),
    ...(born ? {} : { unborn: true as const }),
    ...(known.offGithub ? { offGithub: true as const } : {}),
    ...(gitDir === commonDir ? {} : { linked: true as const }),
  }
}

/** The times of the reads, in ms. A test makes them short. */
export type ChangesTiming = {
  /** The quiet time after a change in the tree before a read. */
  debounceMs: number
  /** The longest wait of a read while the tree keeps changing. */
  maxWaitMs: number
  /** The safety read while a reader is open. */
  safetyMs: number
  /**
   * The longest safety wait. Each read that times out doubles the wait, and
   * so does each safety read that finds no change. A change, or a read that
   * a watcher, a tool result, a turn end or a reader asked for, sets it back
   * to `safetyMs`.
   */
  safetyMaxMs: number
  /** The shortest time between two reads after tool results. */
  toolMs: number
  /** The time limit of one read. */
  limitMs: number
}

export const CHANGES_TIMING: ChangesTiming = {
  debounceMs: 200,
  maxWaitMs: 1_000,
  safetyMs: 5_000,
  safetyMaxMs: 60_000,
  toolMs: 500,
  limitMs: CHANGES_LIMIT_MS,
}

export type ChangesWatch = {
  /**
   * The last list read. `"reading"` while a place with a folder has no
   * read yet, and null for no folder and no git.
   */
  current(): PlaceChanges | "reading" | null
  /**
   * Why the last read failed, while no read since has succeeded, with the
   * time of the next safety read. Null after a successful read.
   */
  failure(): ChangesError | null
  /** A reader opened the stream: a read now. The first starts the watchers. */
  open(): void
  /**
   * A reader left. The last one stops the watchers and the timer, and
   * clears the list, so a later reader never sees an old one.
   */
  leave(): void
  /** A tool result came: a read, at most once in `toolMs`. */
  toolResult(): void
  /** A turn ended: a read now. */
  turnEnded(): void
  /** The host stopped: no read, no watcher and no timer from now on. */
  stop(): void
  /** The watchers that run now, for the tests. */
  readonly watching: number
  /**
   * Resolves when no read runs and no change waits for one: no debounce
   * and no ignore check. For the tests.
   */
  idle(): Promise<void>
}

/**
 * A watcher error (a folder that went away) ends nothing: the safety read
 * still runs.
 */
function ignoreError() {
  return undefined
}

/**
 * The watches that have a reader open, each by its read-again callback. On
 * macOS, a close of an `fs.watch` watcher restarts the one FSEvents stream
 * of the process "since now", so an event in flight for another watch can be
 * lost (in a measure, 5 of 35 writes within 10ms before a close, and 5 of
 * 60 within 10ms after it). So each other watch reads again after a close.
 */
const openWatches = new Set<() => void>()

/** The files of the shared git folder that the kept refs come from. */
const SHARED_FILES: ReadonlySet<string> = new Set(["packed-refs", "config"])

/** The watches that closed watchers in this tick, while a notice waits. */
let closing: Set<() => void> | null = null

/**
 * A watch closed its watchers: each other open watch reads again, once for
 * all the closes of one tick, in a microtask. So a shutdown, which stops
 * every watch in one tick, reads nothing, and a burst reads each watch once.
 */
function watchersClosed(own: () => void) {
  if (closing === null) {
    const closed = new Set<() => void>()
    closing = closed
    queueMicrotask(() => {
      closing = null
      for (const other of openWatches) if (!closed.has(other)) other()
    })
  }
  closing.add(own)
}

/**
 * The watch of the changes of one place. `folder` gives the folder of the
 * place, or undefined for none. `changed` is called after each read whose
 * list differs from the one before, and after the first read of each time
 * a reader opens the stream.
 */
export function makeChangesWatch(options: {
  folder: () => string | undefined
  changed: () => void
  timing?: Partial<ChangesTiming>
  read?: (folder: string, memo: ChangesMemo) => Promise<PlaceChanges | null>
}): ChangesWatch {
  const timing = { ...CHANGES_TIMING, ...options.timing }
  const read =
    options.read ??
    ((folder: string, memo: ChangesMemo) =>
      readChanges(folder, { limitMs: timing.limitMs, memo }))
  let memo = newChangesMemo()
  let current: PlaceChanges | null = null
  /** Why the last read failed, or null when it succeeded. */
  let failed: string | null = null
  /** The failure as the frame carries it, set once the next read is timed. */
  let failure: ChangesError | null = null
  /** A read landed since the first reader opened the stream. */
  let landed = false
  let shown = ""
  let readers = 0
  let stopped = false
  let reading: Promise<void> | null = null
  let again = false
  /** Counts each start and stop, so work that one overtook does nothing. */
  let generation = 0
  let watchers: FSWatcher[] = []
  /** The stops of the push listeners of the watch session (`onPush`). */
  let pushStops: (() => void)[] = []
  /** Frees the rename tables of the place, when the thread closes. */
  let freeTables: (() => void) | null = null
  let safety: ReturnType<typeof setTimeout> | null = null
  let safetyMs = timing.safetyMs
  /** A read was asked for, by other than the safety timer, since one began. */
  let stirred = false
  /**
   * A read failed in a way the frame does not say yet: the first failure, a
   * new reason, or a safety read. A read that a file event or a tool asked
   * for, and that fails for the same reason, keeps the frame and the timer.
   */
  let failNews = false
  let toolTimer: ReturnType<typeof setTimeout> | null = null
  let lastToolRead = Number.NEGATIVE_INFINITY
  // The paths that changed since the last read, for the ignore check.
  let pending = new Set<string>()
  let pendingGit = false
  let quiet: ReturnType<typeof setTimeout> | null = null
  let longest: ReturnType<typeof setTimeout> | null = null
  /**
   * The next check of `.git` in a folder in no repo: a look again, or an
   * `lstat`. Apart from `quiet`, so `idle()` never waits for it.
   */
  let gitTimer: ReturnType<typeof setTimeout> | null = null
  /** The ignore checks that run now. */
  let settling = 0

  function active() {
    return !stopped && readers > 0
  }

  async function readOnce() {
    const folder = options.folder()
    if (folder === undefined) return
    const own = generation
    const asked = stirred
    stirred = false
    let next: PlaceChanges | null
    try {
      next = await read(folder, memo)
    } catch (error) {
      if (!active() || own !== generation) return
      // Keep the last list, or "reading" until the first successful read,
      // and say why (spec 5.3). `request` sends it with the next read time.
      const reason = await failedRead(folder, error)
      if (!active() || own !== generation) return
      failed = reason
      // Only news sends a frame, and a failed safety read (a timeout too)
      // doubles the next wait. So a repo that git refuses for good sends a
      // frame at most once a minute, also while an agent writes files. One
      // pass of the read loop counts once: a pass that a stir adds is no
      // news (`failure` is set only when the loop ends).
      if (
        !failNews &&
        (!asked || failure === null || failure.reason !== failed)
      ) {
        failNews = true
        safetyMs = Math.min(safetyMs * 2, timing.safetyMaxMs)
      }
      return
    }
    if (!active() || own !== generation) return
    failed = null
    failNews = false
    // The panel shows the failure until a read succeeds, so a read that
    // finds the same list still sends the frame that clears it.
    const cleared = failure !== null
    failure = null
    const text = JSON.stringify(next)
    const same = landed && text === shown
    // The watchers see each change but a lost event, so a quiet tree needs
    // the safety read less and less often. A lost event then shows within
    // `safetyMaxMs`, and within `safetyMs` once anything else stirs.
    // The first good read after a failed one resets the wait.
    safetyMs =
      same && !asked && !cleared
        ? Math.min(safetyMs * 2, timing.safetyMaxMs)
        : timing.safetyMs
    // A repo where the look found none (a `git init` in a folder above, or
    // one that the folder watcher missed): start its watchers.
    if (next !== null && !repoWatched) lookForRepo()
    if (same && !cleared) return
    landed = true
    current = next
    shown = text
    options.changed()
  }

  /** Asks for a read. `fromTimer`: the safety timer asks. */
  function request(fromTimer = false) {
    if (!active()) return
    if (!fromTimer) stirred = true
    if (reading !== null) {
      again = true
      return
    }
    if (safety !== null) clearTimeout(safety)
    safety = null
    reading = (async () => {
      do {
        again = false
        await readOnce()
      } while (again && active())
    })().finally(() => {
      reading = null
      const news = failNews
      failNews = false
      // Only a completed read knows the delay for the next safety check.
      if (
        active() &&
        options.folder() !== undefined &&
        // A null list is a folder in no repo, which its watcher covers. Once
        // a repo is found, a read that failed still gets the safety read.
        (!landed || current !== null || repoWatched)
      ) {
        if (failed !== null && failure !== null && !news) {
          // The same failure as the frame says: keep its read time.
          const left = Math.max(0, failure.retryAt - Date.now())
          safety = setTimeout(() => request(true), left)
        } else {
          safety = setTimeout(() => request(true), safetyMs)
          if (failed !== null) {
            failure = { reason: failed, retryAt: Date.now() + safetyMs }
            options.changed()
          }
        }
        safety.unref()
      }
    })
  }

  function clearTimers() {
    for (const timer of [quiet, longest, toolTimer, safety, gitTimer]) {
      if (timer !== null) clearTimeout(timer)
    }
    quiet = null
    longest = null
    gitTimer = null
    toolTimer = null
    safety = null
    safetyMs = timing.safetyMs
    pending = new Set()
    pendingGit = false
  }

  /** Ends the watch session: the watchers, the timers, the list and the memo. */
  function closeWatchers() {
    generation++
    openWatches.delete(readAgain)
    const closed = watchers.length > 0
    for (const watcher of watchers) watcher.close()
    watchers = []
    for (const stop of pushStops) stop()
    pushStops = []
    clearTimers()
    memo = newChangesMemo()
    current = null
    failed = null
    failure = null
    failNews = false
    landed = false
    shown = ""
    if (closed) watchersClosed(readAgain)
  }

  /** The changes since the last read start one, unless git ignores each path. */
  async function settle(top: string) {
    settling++
    try {
      await settleOnce(top)
    } finally {
      settling--
    }
  }

  async function settleOnce(top: string) {
    if (quiet !== null) clearTimeout(quiet)
    if (longest !== null) clearTimeout(longest)
    quiet = null
    longest = null
    const paths = [...pending]
    const fromGit = pendingGit
    pending = new Set()
    pendingGit = false
    if (!active()) return
    if (fromGit || paths.length === 0) {
      request()
      return
    }
    const ignored = await git(
      top,
      ["check-ignore", "--stdin", "-z"],
      AbortSignal.timeout(timing.limitMs),
      `${paths.join("\0")}\0`,
    ).catch(() => null)
    // Exit 1: no path is ignored. A failed check reads, to be safe.
    const count =
      ignored === null || ignored.code > 1
        ? 0
        : ignored.out.split("\0").filter((path) => path !== "").length
    if (count < paths.length) request()
  }

  function changedPath(top: string, path: string | null) {
    if (!active()) return
    if (path === null) pendingGit = true
    else pending.add(path)
    if (quiet !== null) clearTimeout(quiet)
    quiet = setTimeout(() => void settle(top), timing.debounceMs)
    longest ??= setTimeout(() => void settle(top), timing.maxWaitMs)
  }

  /** `HEAD`, a ref, `packed-refs` or the config moved: the kept refs are old. */
  function refsMoved(top: string) {
    memo.epoch++
    memo.refs = null
    changedPath(top, null)
  }

  /** A ref under `refs/` that the list depends on, or any with no read yet. */
  function refMatters(name: string | null) {
    if (name === null) return true
    const ref = `refs/${name}`
    const known = memo.refs
    if (known === null) return true
    return (
      ref === known.current ||
      ref === known.remote?.ref ||
      ref === known.base?.ref ||
      ref === "refs/remotes/origin/HEAD" ||
      BASE_REFS.includes(ref)
    )
  }

  /** The watchers of a repo run, not only the watcher of a plain folder. */
  let repoWatched = false
  /** A look for the repo of the place runs, and one more may wait. */
  let looking: Promise<void> | null = null
  let lookAgain = false
  /** The looks again for a `.git` that has no repo in it yet. */
  let gitWaits = 0
  /** The `.git` that the last look found with no repo in it, if any. */
  let gitSeen: string | null = null
  /** When the last `lstat` of `.git` after another change ran. */
  let lastGitCheck = Number.NEGATIVE_INFINITY

  /** Another watch of the process closed its watchers: read again. */
  function readAgain() {
    if (active()) request()
  }

  /** The first reader opened the stream: a new watch session. */
  function startWatchers() {
    generation++
    openWatches.add(readAgain)
    repoWatched = false
    gitWaits = 0
    gitSeen = null
    lastGitCheck = Number.NEGATIVE_INFINITY
    lookForRepo(true)
  }

  /**
   * Looks for the repo of the place and starts its watchers. Never two
   * looks at once: a look asked for while one runs runs after it, in the
   * watch session of that time. `opening`: the look of `open`, which reads
   * by itself.
   */
  function lookForRepo(opening = false) {
    if (looking !== null) {
      lookAgain = true
      return
    }
    looking = (async () => {
      let first = opening
      do {
        lookAgain = false
        await watchPlace(generation, first)
        first = false
      } while (lookAgain && active() && !repoWatched)
    })().finally(() => {
      looking = null
    })
  }

  async function watchPlace(own: number, opening: boolean) {
    const folder = options.folder()
    if (folder === undefined || repoWatched) return
    const place = await locate(folder).catch(() => undefined)
    if (own !== generation || !active() || repoWatched) return
    // A folder in no repo: watch the folder itself, so a `git init` in it
    // shows at once, as in the source control panel of an editor.
    if (place === null) {
      if (watchers.length === 0) watchFolder(folder, own)
      await waitForHead(folder, own)
      return
    }
    // A failed look (a time limit or a git fault) looks again, as above.
    if (place === undefined) {
      gitSeen = await gitKey(folder)
      if (own !== generation || !active() || repoWatched) return
      if (gitWaits++ >= GIT_WAITS) return
      gitAfter(own, timing.maxWaitMs, () => lookForRepo())
      return
    }
    // The watcher of the plain folder closes: a close for the others too.
    const closed = watchers.length > 0
    for (const watcher of watchers) watcher.close()
    watchers = []
    if (closed) watchersClosed(readAgain)
    repoWatched = true
    // A look that waits is of no use now.
    for (const timer of [gitTimer, quiet]) {
      if (timer !== null) clearTimeout(timer)
    }
    gitTimer = null
    quiet = null
    const { top, gitDir, commonDir } = place
    // The new hold first: the tables stay when the place is the same.
    const free = holdTables(top)
    freeTables?.()
    freeTables = free
    let refsWatched = false
    try {
      const tree = watch(top, { recursive: true }, (_event, name) => {
        const path = name === null ? null : String(name)
        // The inside of `.git` comes through the watchers below. In a
        // linked worktree, `.git` is a file that names the git folder.
        if (path === ".git" || path?.startsWith(".git/")) return
        changedPath(top, path)
      })
      tree.on("error", ignoreError)
      watchers.push(tree)
      // `HEAD`, the index and the operation of this work tree, and
      // `packed-refs` and the config (a new `origin`) when the git folder is
      // the shared one.
      const data = watch(gitDir, (_event, name) => {
        const file = name === null ? null : String(name)
        // A rebase removes its folder after the last move of `HEAD`.
        if (file === "index" || (file !== null && OPERATION_FILES.has(file)))
          changedPath(top, null)
        if (file === null || file === "HEAD" || SHARED_FILES.has(file)) {
          refsMoved(top)
        }
      })
      data.on("error", ignoreError)
      watchers.push(data)
      // A runner push writes no ref: it moves only the ahead count.
      pushStops.push(
        onPush((pushed) => {
          if (pushed === commonDir) changedPath(top, null)
        }),
      )
      if (commonDir !== gitDir) {
        const shared = watch(commonDir, (_event, name) => {
          if (name === null || SHARED_FILES.has(String(name))) refsMoved(top)
        })
        shared.on("error", ignoreError)
        watchers.push(shared)
      }
      // The current branch and the base: a `reset --soft`, an
      // `update-ref` or a fetch that moves the base reads at once.
      const refs = watch(
        join(commonDir, "refs"),
        { recursive: true },
        (_event, name) => {
          if (refMatters(name === null ? null : String(name))) refsMoved(top)
        },
      )
      refs.on("error", ignoreError)
      watchers.push(refs)
      refsWatched = true
    } catch {
      // A tree that cannot be watched still gets the other reads.
    }
    // The refs and the place keep from read to read only while the
    // watchers see each change of them.
    memo.keepRefs = refsWatched
    memo.epoch++
    memo.refs = null
    // A new watch restarts the one FSEvents stream of the process "since
    // now", so a change made just before it can be lost: a read after the
    // watchers start sees it.
    if (!opening) request()
  }

  /**
   * Watches a folder in no repo, without recursion: a new `.git` in it looks
   * for the repo again, after the quiet time. A `git init` in a folder above
   * it comes through the first read that finds a repo.
   */
  function watchFolder(folder: string, own: number) {
    try {
      const plain = watch(folder, (_event, name) => {
        if (own !== generation || !active() || repoWatched) return
        // Only a `.git` can make the folder a repo. Null: the platform gave
        // no name.
        if (name === null || String(name) === ".git") {
          gitWaits = 0
          lookAfter(own, timing.debounceMs)
          return
        }
        // The `.git` event can be lost, when another watcher of the process
        // opens or closes just then. Any other change checks `.git` with no
        // spawn, at most once each `maxWaitMs`.
        if (gitTimer !== null) return
        const wait = lastGitCheck + timing.maxWaitMs - Date.now()
        gitAfter(own, Math.max(0, wait), () => void checkGit(folder, own))
      })
      plain.on("error", ignoreError)
      watchers.push(plain)
    } catch {
      // A folder that cannot be watched still gets the reads at each
      // tool result and turn end.
    }
  }

  /** A look for the repo after `ms`, in place of one that waits. */
  function lookAfter(own: number, ms: number) {
    if (quiet !== null) clearTimeout(quiet)
    quiet = setTimeout(() => {
      quiet = null
      if (own === generation) lookForRepo()
    }, ms)
  }

  /** A check of `.git` after `ms`, in place of one that waits. */
  function gitAfter(own: number, ms: number, check: () => void) {
    if (gitTimer !== null) clearTimeout(gitTimer)
    gitTimer = setTimeout(() => {
      gitTimer = null
      if (own === generation) check()
    }, ms)
  }

  /** Looks for the repo when `.git` is new or changed since the last look. */
  async function checkGit(folder: string, own: number) {
    lastGitCheck = Date.now()
    const key = await gitKey(folder)
    if (own !== generation || !active() || repoWatched) return
    if (key === null || key === gitSeen) return
    gitWaits = 0
    lookForRepo()
  }

  /**
   * A `.git` with no repo in it yet: its `HEAD` comes later, and the watch
   * of the folder sees no write inside `.git`. Looks again each `maxWaitMs`,
   * up to `GIT_WAITS` times.
   */
  async function waitForHead(folder: string, own: number) {
    const key = await gitKey(folder)
    if (own !== generation || !active() || repoWatched) return
    gitSeen = key
    if (key === null || gitWaits >= GIT_WAITS) return
    gitWaits++
    gitAfter(own, timing.maxWaitMs, () => lookForRepo())
  }

  return {
    current: () => {
      if (landed || stopped) return current
      return options.folder() === undefined ? null : "reading"
    },
    failure: () => failure,
    open() {
      if (stopped) return
      readers++
      if (readers === 1) void startWatchers()
      request()
    },
    leave() {
      if (readers === 0) return
      readers--
      if (readers === 0) closeWatchers()
    },
    toolResult() {
      if (!active() || toolTimer !== null) return
      const wait = lastToolRead + timing.toolMs - Date.now()
      if (wait <= 0) {
        lastToolRead = Date.now()
        request()
        return
      }
      toolTimer = setTimeout(() => {
        toolTimer = null
        lastToolRead = Date.now()
        request()
      }, wait)
    },
    turnEnded() {
      request()
    },
    stop() {
      stopped = true
      closeWatchers()
      freeTables?.()
      freeTables = null
    },
    get watching() {
      return watchers.length
    },
    async idle() {
      while (reading !== null || quiet !== null || settling > 0) {
        if (reading !== null) await reading
        else await scheduler.wait(5)
      }
    },
  }
}
