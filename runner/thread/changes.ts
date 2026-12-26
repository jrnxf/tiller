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
  PLACE_FILES_CAP,
  type PlaceChanges,
  type PlaceFile,
} from "@jrnxf/tiller/chat/protocol"
import { constants, watch, type FSWatcher } from "node:fs"
import {
  access,
  copyFile,
  lstat,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  utimes,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { scheduler } from "node:timers/promises"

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
import { MissingTool, trustedPath } from "../system/tools"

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

/** Skip line counts if the new file or its old blob exceeds this size. */
const COUNT_LIMIT_BYTES = 8 * 1024 * 1024

/**
 * The most bytes that one read reads to count the lines of new files. The
 * files past it are `uncounted` in this read. A later read counts them, as
 * the counted ones come from the memo.
 */
const COUNT_BUDGET_BYTES = 32 * 1024 * 1024

/** The new files that one read counts at the same time. */
const COUNT_AT_ONCE = 4

/** The tree of no file: what a repository with no commit compares against. */
const EMPTY_TREE_ARGS = ["hash-object", "-t", "tree", "/dev/null"]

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

/** The lines of one new file, or why it has none. */
type Count =
  | { added: number; removed: number }
  | { binary: true }
  | { uncounted: true }

/**
 * What a watch keeps from one read to the next. `refs` holds only while
 * the watchers of the git folders run (`keepRefs`): a change of `HEAD` or
 * a ref clears it. The counts hold while the size and the time of the file
 * stay the same.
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
  } | null
  counts: Map<string, { size: number; mtimeMs: number; count: Count }>
  /** The copy of the index that the diffs read (`indexCopy`), or null. */
  index: IndexCopy | null
}

export function newChangesMemo(): ChangesMemo {
  return {
    keepRefs: false,
    epoch: 0,
    refs: null,
    counts: new Map(),
    index: null,
  }
}

/**
 * The runner's own copy of the index of a place, in a temp folder of the
 * watch. `key` names the index that it copies, by its stat, or is null
 * before the first copy. `stale` says that the last read found a file whose
 * only change is its time, or ran out of time: the next read refreshes the
 * copy first.
 */
type IndexCopy = { dir: string; key: string | null; stale: boolean }

/**
 * Removes the copy of the index of a memo. A read that still runs with the
 * memo can make a new one, so the watch calls it once that read ended.
 */
export async function dropChangesMemo(memo: ChangesMemo): Promise<void> {
  const copy = memo.index
  memo.index = null
  if (copy === null) return
  await rm(copy.dir, { recursive: true, force: true }).catch(() => {})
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
 * no trace2 file. A call that reads files of the work tree takes
 * `noFilters` too, as `config`. A call that prints paths takes `bytes`:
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
    // A program that git runs comes from a trusted folder too.
    PATH: trustedPath(),
    // Git takes no optional lock of the index. `diff.autoRefreshIndex=false`
    // stops the refresh write that `git diff` makes.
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
 * The limit: an agent that adds a hook of the config during a read can run
 * it in a later call of that read, within its time limit, where it had
 * about 2ms before (see `hooksOff` in git.ts). No call of a read writes the
 * index or a ref (git 2.54), so no call of a read fires a hook event.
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
  if (names !== undefined) {
    // The stderr is read at once, so a long one never stops git.
    const err = new Response(child.stderr).text()
    for await (const chunk of child.stdout) names.push(chunk)
    const [code, said] = await Promise.all([child.exited, err])
    if (signal.aborted) throw new ChangesTimeout()
    return { code, out: "", err: said }
  }
  if (written && child.stdin !== undefined) {
    // Git can exit before it reads all of its input. The EPIPE is no crash.
    void Promise.resolve(child.stdin.write(input)).catch(() => {})
    void Promise.resolve(child.stdin.end()).catch(() => {})
  }
  const [out, err, code] = await Promise.all([
    bytes
      ? new Response(child.stdout)
          .arrayBuffer()
          .then((data) => Buffer.from(data).toString("latin1"))
      : new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (signal.aborted) throw new ChangesTimeout()
  return { code, out, err }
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
 * with no prefix and no control character. Uncut, so a match sees all of it.
 */
export function gitSaid(err: string): string {
  const lines = err
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  const line =
    lines.find((each) => /^(fatal|error): /.test(each)) ?? lines[0] ?? ""
  return line.replace(/^(fatal|error): /, "").replace(CONTROL, " ")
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

/** The words that stand for a path outside the folder. */
const OUTSIDE = "a file outside the folder"

/** A path outside the folder: absolute, in the home folder, or above. */
function outside(path: string): boolean {
  return outsideAt(path, 0, path.length) !== -1
}

/** A character that may be part of a file name before a "/" or "~". */
const NAME = /[\w.+-]/

/**
 * Where a path outside the folder starts in `text` from `from` to `to`, or
 * -1: a "/", "~", "../" or drive letter ("C:/") that does not follow a name
 * character. So "in=/home/x", "file:///home/x", "x@/home/x" and
 * "./../x" each hold one, and "src/a.ts" holds none.
 */
function outsideAt(text: string, from: number, to: number): number {
  for (let at = from; at < to; at++) {
    if (at > from && NAME.test(text.charAt(at - 1))) continue
    const rest = text.slice(at, Math.min(to, at + 8))
    if (/^(\.\/)*(\/|~|\.\.(\/|\\|$))|^[A-Za-z]:[/\\]/.test(rest)) return at
  }
  return -1
}

/**
 * A path as the panel may show it: the last two parts of a path in the
 * folder, and no part of a path outside it, which can name the owner's
 * user folder.
 */
function shortPath(path: string): string {
  if (outside(path)) return OUTSIDE
  return path
    .split("/")
    .filter((part) => part !== "")
    .slice(-2)
    .join("/")
}

/** A path in a git message: where it is, and whether it was in quotes. */
type PathAt = { start: number; end: number; path: string; quote: string }

const SPACE = /\s/
/** A character that may end a word before the path or follow a path. */
const BEFORE = /[\s(=[:]/
const AFTER = /[\s:,.;)\]]/
const TRAIL = /[:,.;)\]]/

/**
 * The paths in a git message, in one pass. A quote opens only at the start
 * or after a space, and closes only before a space, a stop or the end, so
 * the apostrophe of "can't" pairs with nothing. A quote with no close is
 * a word break. A path in quotes is one unit, spaces and all. A path
 * outside the folder may start inside a word ("in=/home/x") and is never
 * shown. Git prints a path with a space bare ("not a git repository:
 * /Users/Jane Doe/repo/.git"), so a bare outside path runs to the next
 * ": " (also one right after it), or, with no ": " after it, on over each
 * space that a word with a "/" follows. Other bare words end at a space or
 * a quote.
 */
function findPaths(said: string): PathAt[] {
  const found: PathAt[] = []
  // A quote with no close after one place has none after a later place.
  const noClose = new Set<string>()
  // The next ": " at or after a place, found once for each place it passes.
  let colon = -2
  const colonFrom = (from: number) => {
    if (colon !== -1 && colon < from) colon = said.indexOf(": ", from)
    return colon
  }
  let opensAt = 0
  let at = 0
  while (at < said.length) {
    const char = said.charAt(at)
    const opens = at === opensAt || BEFORE.test(said.charAt(at - 1))
    if (!opens || SPACE.test(char) || BEFORE.test(char)) {
      at++
      continue
    }
    if (char === "'" || char === '"') {
      let close = noClose.has(char) ? -1 : said.indexOf(char, at + 1)
      while (
        close !== -1 &&
        close + 1 < said.length &&
        !AFTER.test(said.charAt(close + 1))
      ) {
        close = said.indexOf(char, close + 1)
      }
      if (close === -1) {
        noClose.add(char)
        at++
        opensAt = at
        continue
      }
      const inner = said.slice(at + 1, close)
      if (inner.includes("/") || outside(inner)) {
        found.push({ start: at, end: close + 1, path: inner, quote: char })
      }
      at = close + 1
      continue
    }
    let end = at
    while (
      end < said.length &&
      !SPACE.test(said.charAt(end)) &&
      said.charAt(end) !== "'" &&
      said.charAt(end) !== '"'
    ) {
      end++
    }
    const start = outsideAt(said, at, end)
    if (start !== -1) {
      const stop = colonFrom(start)
      if (stop !== -1) {
        end = stop
      } else {
        end = start
        for (;;) {
          while (end < said.length && !SPACE.test(said.charAt(end))) end++
          let next = end
          while (next < said.length && SPACE.test(said.charAt(next))) next++
          let word = next
          while (word < said.length && !SPACE.test(said.charAt(word))) word++
          if (next === end || !said.slice(next, word).includes("/")) break
          end = word
        }
      }
      while (end > start && TRAIL.test(said.charAt(end - 1))) end--
      found.push({ start, end, path: said.slice(start, end), quote: "" })
      at = Math.max(end, at + 1)
      continue
    }
    while (end > at && TRAIL.test(said.charAt(end - 1))) end--
    const word = said.slice(at, end)
    if (word.includes("/")) {
      found.push({ start: at, end, path: word, quote: "" })
    }
    at = Math.max(end, at + 1)
  }
  return found
}

/** A git message with each path cut by `shortPath`. */
function shortPaths(said: string): string {
  let out = ""
  let from = 0
  for (const each of findPaths(said)) {
    const short = shortPath(each.path)
    out += said.slice(from, each.start)
    out += short === OUTSIDE ? short : `${each.quote}${short}${each.quote}`
    from = each.end
  }
  return out + said.slice(from)
}

/** The scope of a git config file, as the panel names it. */
function configScope(path: string): string {
  if (/(^|\/)\.git\/(config|config\.worktree)$/.test(path)) {
    return "the git config of this repo"
  }
  if (path.startsWith("/etc/") || path.endsWith("/etc/gitconfig")) {
    return "the system git config"
  }
  if (/(^|\/)\.gitconfig$|(^|\/)git\/config$/.test(path)) {
    return "the global git config"
  }
  const short = shortPath(path)
  return short === OUTSIDE
    ? "a git config file outside the folder"
    : `the git config file ${short}`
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
function knownRefusal(said: string): string | null {
  const config = /^bad config line (\d+) in (file|blob) (.+)$/.exec(said)
  if (config !== null) {
    const where =
      config[2] === "blob" ? "a git config blob" : configScope(config[3] ?? "")
    return `Git cannot read line ${config[1]} of ${where}.`
  }
  if (/index file (smaller than expected|corrupt)|bad index file/.test(said)) {
    return "The git index of this folder is damaged."
  }
  if (said.includes("detected dubious ownership")) {
    return "Git does not trust this folder, because another user owns it."
  }
  if (said.endsWith("Permission denied")) {
    // The last path is the one git could not open ("can't read refs/x
    // from '<path>'").
    const file = findPaths(said).at(-1)?.path
    if (file === undefined) return "Git may not open a file it needs."
    const short = shortPath(file)
    return short === OUTSIDE
      ? `Git may not open ${OUTSIDE}.`
      : `Git may not open ${short}, a file it needs.`
  }
  return null
}

/**
 * Why a read of the changes failed, as one plain sentence for the panel
 * (thread protocol spec 5.3): a known git refusal in plain words, else a
 * short raw cause. Never a stack.
 */
export function readFailure(error: unknown): string {
  if (error instanceof ChangesTimeout) return TOO_LONG
  if (error instanceof GitFailed) {
    const said = error.said.slice(0, MATCH_CAP)
    const known = knownRefusal(said)
    if (known !== null) return known
    return said === ""
      ? error.message
      : cut(`git ${error.what} failed: ${shortPaths(said)}`)
  }
  // A file of the runner's own work, such as its copy of the index.
  if (error instanceof Error && "code" in error && "path" in error) {
    if (error.code === "EACCES" || error.code === "EPERM") {
      return `The runner may not read ${shortPath(String(error.path))}.`
    }
  }
  if (error instanceof Error) {
    const first = error.message.split("\n")[0]?.trim().slice(0, MATCH_CAP)
    if (first !== undefined && first !== "") return cut(shortPaths(first))
  }
  return "The read of the changes failed."
}

/** The keys of a filter driver that turn it off. */
const FILTER_OFF = { clean: "", smudge: "", process: "", required: "false" }

// Every scope of the config counts (`noFilters` reads it with no scope
// option), so the text names no folder.
const DRIVER_NOT_UTF8 = "A filter driver name in the git config is not UTF-8."

/** A config key of a filter driver, with the name of the driver and the key. */
const DRIVER_KEY = /^filter\.(.*)\.(clean|smudge|process|required)$/s

/**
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

/** The file of a path (one char for each byte) in the work tree `top`. */
function fsPath(top: string, raw: string): Buffer {
  return Buffer.concat([Buffer.from(`${top}/`), Buffer.from(raw, "latin1")])
}

/** One record of `git diff --raw --numstat -z`, by path. */
type DiffFile = Omit<PlaceFile, "uncommitted"> & {
  /** The blob of a deleted file, to tell an untracked copy that is the same. */
  before?: string
  /**
   * The old blob of a binary file whose mode is the same and whose new id
   * is all zeros: git did not hash the work tree file. The read hashes it,
   * and drops the row when the two match, as for a text file whose only
   * change is its time.
   */
  binaryFrom?: string
  /**
   * The file is in a folder that the runner cannot search, and the index
   * holds it, so nobody can tell whether it changed. Not on the wire: the
   * uncommitted view leaves the row out, and the branch row of the path
   * gets no `uncommitted` mark.
   */
  unknown?: true
}

/**
 * Reads the output of `git diff --raw --numstat -z --no-renames`: the raw
 * records (`:<modes> <ids> <status>`, then the path) give the marks, and the
 * numstat records (`<added>\t<removed>\t<path>`) give the counts.
 */
export function parseDiff(
  out: string,
  seen?: { statOnly: number },
): Map<string, DiffFile> {
  const files = new Map<string, DiffFile>()
  // A file whose stat changed but whose content did not: git lists a text
  // file whose only change is its time as `M` with no count line, because
  // the index is not refreshed.
  const statOnly = new Set<string>()
  // The old blob of each such file, for a binary file, which has a count line.
  const unhashed = new Map<string, string>()
  const parts = out.split("\0")
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ""
    if (part === "") continue
    if (part.startsWith(":")) {
      const path = parts[++i] ?? ""
      const fields = part.split(" ")
      const status = fields.at(-1) ?? ""
      const file = files.get(path) ?? { path, added: 0, removed: 0 }
      if (status === "M" && fields[0] === `:${fields[1] ?? ""}`) {
        statOnly.add(path)
        if (/^0+$/.test(fields[3] ?? "")) unhashed.set(path, fields[2] ?? "")
      }
      if (status === "A") file.new = true
      if (status === "D") {
        file.deleted = true
        file.before = fields[2] ?? ""
      }
      files.set(path, file)
      continue
    }
    const [added = "", removed = "", ...rest] = part.split("\t")
    const path = rest.join("\t")
    statOnly.delete(path)
    const file = files.get(path) ?? { path, added: 0, removed: 0 }
    if (added === "-" || removed === "-") {
      file.binary = true
      const from = unhashed.get(path)
      if (from !== undefined) file.binaryFrom = from
    } else {
      file.added = Number(added)
      file.removed = Number(removed)
    }
    files.set(path, file)
  }
  for (const path of statOnly) files.delete(path)
  if (seen !== undefined) seen.statOnly += statOnly.size
  return files
}

/**
 * The default pathspec mode, in which `*` also matches `/`, whatever the
 * environment of the runner sets. `GIT_LITERAL_PATHSPECS`,
 * `GIT_GLOB_PATHSPECS` or `GIT_NOGLOB_PATHSPECS` would make the pattern of
 * a nested `.gitattributes` miss it.
 */
const PATHSPEC_DEFAULT = {
  GIT_LITERAL_PATHSPECS: "0",
  GIT_GLOB_PATHSPECS: "0",
  GIT_NOGLOB_PATHSPECS: "0",
  GIT_ICASE_PATHSPECS: "0",
}

/**
 * The size at which git stops reading a `.gitattributes` file of the work
 * tree and reads the index copy instead: `ATTR_MAX_FILE_SIZE` at attr.h:120
 * of git 2.54.0, checked as `st.st_size >= ATTR_MAX_FILE_SIZE` at
 * attr.c:717. Measured on git 2.54.0: a file of 100 MiB falls back, and a
 * file of one byte less does not.
 */
const ATTRIBUTES_LIMIT_BYTES = 100 * 1024 * 1024

/**
 * Drops each binary row whose work tree file hashes to its old blob: its
 * only change is its time. One `git hash-object` call hashes them all, with
 * the conversions (eol, ident, encoding) that the `.gitattributes` files of
 * the work tree name. That call loads no index, so it misses two things
 * that the diff reads there. First, it can turn CRLF into LF where the diff
 * keeps the CR, as for a `text=auto` file whose index copy holds a CR. So a
 * second call hashes the raw bytes of each path that matched, with
 * `--no-filters`, and a row drops only when both hashes match. Second, it
 * misses the attributes of a `.gitattributes` that the index holds, which
 * git reads in place of the work tree file when that file is missing (also
 * for a skip-worktree or sparse entry), is a link, cannot be read, or is
 * `ATTRIBUTES_LIMIT_BYTES` or more, whether the diff lists that file or
 * not. So when a file that `git ls-files` names is in such a state, or is
 * not a plain file or a folder, every row stays. Git reads no attributes
 * from a folder that it can open, and neither does `hash-object`. No
 * filter driver runs, because `config` turns the drivers off, as for the
 * diff. Only plain files at or under `COUNT_LIMIT_BYTES` are hashed,
 * `COUNT_BUDGET_BYTES` in all, so a big file cannot make each read time
 * out. Every other file keeps its row. So does a path that `--stdin-paths`
 * cannot take: one that starts with `"`, holds a line break or ends in a
 * CR. When a git call fails, every row stays.
 */
async function dropSameBinaries(
  top: string,
  diffs: readonly (Map<string, DiffFile> | null)[],
  signal: AbortSignal,
  config: Record<string, string>,
): Promise<void> {
  const paths = new Set<string>()
  for (const diff of diffs) {
    for (const file of diff?.values() ?? []) {
      if (file.binaryFrom === undefined) continue
      const { path } = file
      if (path.startsWith('"') || path.includes("\n") || path.endsWith("\r"))
        continue
      paths.add(path)
    }
  }
  if (paths.size === 0) return
  // As countAll does: plain files only, each within the size limit, and all
  // within the byte budget.
  const infos = await Promise.all(
    [...paths].map((path) => lstat(fsPath(top, path)).catch(() => null)),
  )
  if (signal.aborted) throw new ChangesTimeout()
  const list: string[] = []
  let budget = COUNT_BUDGET_BYTES
  for (const [i, path] of [...paths].entries()) {
    const info = infos[i]
    if (info === null || info === undefined || !info.isFile()) continue
    if (info.size > COUNT_LIMIT_BYTES || info.size > budget) continue
    budget -= info.size
    list.push(path)
  }
  if (list.length === 0) return
  let held: { code: number; out: string }
  try {
    held = await git(
      top,
      ["ls-files", "-z", "--", ".gitattributes", "*/.gitattributes"],
      signal,
      undefined,
      PATHSPEC_DEFAULT,
      { bytes: true },
    )
  } catch (error) {
    if (error instanceof ChangesTimeout) throw error
    return
  }
  if (held.code !== 0) return
  const attributes = held.out.split("\0").filter((path) => path !== "")
  const found = await Promise.all(
    attributes.map(async (path) => {
      // Git reads the index copy when it cannot open the file or folder.
      const full = fsPath(top, path)
      const info = await lstat(full).catch(() => null)
      if (info === null || !(info.isFile() || info.isDirectory())) return info
      const readable = await access(full, constants.R_OK).then(
        () => true,
        () => false,
      )
      return readable ? info : null
    }),
  )
  if (signal.aborted) throw new ChangesTimeout()
  for (const info of found) {
    if (info === null) return
    if (info.isDirectory()) continue
    if (!info.isFile() || info.size >= ATTRIBUTES_LIMIT_BYTES) return
  }
  // The hash of each path, or null when git fails: every row then stays.
  const hashAll = async (
    paths: readonly string[],
    flags: readonly string[],
  ): Promise<Map<string, string> | null> => {
    let hashed: { code: number; out: string }
    try {
      hashed = await git(
        top,
        ["hash-object", ...flags, "--stdin-paths"],
        signal,
        Buffer.from(`${paths.join("\n")}\n`, "latin1"),
        config,
      )
    } catch (error) {
      if (error instanceof ChangesTimeout) throw error
      return null
    }
    if (hashed.code !== 0) return null
    const ids = hashed.out.split("\n")
    return new Map(paths.map((path, i) => [path, ids[i] ?? ""]))
  }
  const sameIn = (hash: Map<string, string>, path: string) =>
    diffs.some((diff) => {
      const from = diff?.get(path)?.binaryFrom
      return from !== undefined && hash.get(path) === from
    })
  const converted = await hashAll(list, [])
  if (converted === null) return
  const matched = list.filter((path) => sameIn(converted, path))
  if (matched.length === 0) return
  const raw = await hashAll(matched, ["--no-filters"])
  if (raw === null) return
  for (const diff of diffs) {
    if (diff === null) continue
    for (const file of diff.values()) {
      const from = file.binaryFrom
      if (from === undefined) continue
      if (converted.get(file.path) === from && raw.get(file.path) === from) {
        diff.delete(file.path)
      }
    }
  }
}

/**
 * The lines of a text file as git counts them: each `\n`, and one more for
 * a last line with no `\n`. A NUL byte in the first 8000 bytes makes it
 * binary, as git checks. `Buffer.indexOf` finds each `\n` in native code,
 * so an 8MB file takes about a millisecond and never blocks the runner.
 *
 * The agent can swap the path, or a folder above it, between the `lstat`
 * of `countAll` and this open. The open follows no link at the end of the
 * path (it throws `ELOOP`), and does not wait for the writer of a FIFO.
 * Only the file that the `lstat` saw is read: the same device and inode,
 * and a regular file, so a folder swapped for a link reaches nothing
 * outside the work tree. No more than the size of both is read, so the
 * byte budget holds. Any other file throws, so the row is uncounted and
 * the memo keeps nothing: the next read counts it again.
 */
async function countFile(
  path: string | Buffer,
  seen: { dev: number; ino: number; size: number },
): Promise<Count> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.dev !== seen.dev || info.ino !== seen.ino) {
      throw new Error("The file changed after its lstat.")
    }
    const size = Math.min(seen.size, info.size)
    const bytes = Buffer.allocUnsafe(size)
    let got = 0
    while (got < size) {
      const { bytesRead } = await handle.read(bytes, got, size - got, got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    const data = bytes.subarray(0, got)
    if (data.subarray(0, 8000).includes(0)) return { binary: true }
    let lines = 0
    for (let at = data.indexOf(10); at !== -1; at = data.indexOf(10, at + 1)) {
      lines++
    }
    if (data.length > 0 && data.at(-1) !== 10) lines++
    return { added: lines, removed: 0 }
  } finally {
    await handle.close()
  }
}

/**
 * A path removed from the index can still share lines with the old blob.
 * Pipe the blob to git so binary data stays intact and no temp file is needed.
 */
async function countAgainstBlob(
  top: string,
  path: string,
  before: string,
  signal: AbortSignal,
  config: Record<string, string>,
): Promise<Count> {
  // Bun cannot pass bytes that are not UTF-8 in an argument of a spawn.
  const name = utf8Of(path)
  if (name === null) return { uncounted: true }
  const size = ok(
    await git(top, ["cat-file", "-s", before], signal),
    "cat-file",
  )
  if (Number(size) > COUNT_LIMIT_BYTES) return { uncounted: true }
  if (signal.aborted) throw new ChangesTimeout()
  const blob = Bun.spawn([...gitStart(), "cat-file", "blob", before], {
    cwd: top,
    signal,
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, PATH: trustedPath(), ...NO_TRACE },
  })
  const [code, diff] = await Promise.all([
    blob.exited,
    git(
      top,
      [
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "--",
        "-",
        `./${name}`,
      ],
      signal,
      blob.stdout,
      config,
    ),
  ])
  if (code !== 0) throw new Error(`git cat-file ended with code ${code}.`)
  if (diff.code === 0) return { added: 0, removed: 0 }
  // With --no-index, 1 means the files differ.
  if (diff.code !== 1) ok(diff, "diff")
  // A file that vanished between lstat and diff can also give code 1,
  // but no numstat record. Never publish invalid counts.
  const [added, removed] = diff.out.split("\t", 2)
  if (removed === undefined) throw new Error("git diff gave no line counts.")
  if (added === "-" || removed === "-") return { binary: true }
  return { added: Number(added), removed: Number(removed) }
}

/**
 * Counts the lines of the new files of a read: a few at a time, within the
 * byte budget, with a check of the time limit between files. A file that
 * has the size and the time of the memo takes its count from it. The memo
 * then holds the files of this read only.
 */
async function countAll(
  top: string,
  rows: readonly Row[],
  memo: ChangesMemo,
  signal: AbortSignal,
  config: Record<string, string>,
): Promise<Map<string, Count>> {
  const counts = new Map<string, Count>()
  const kept: ChangesMemo["counts"] = new Map()
  const queue = new Map(rows.map((row) => [countKey(row), row])).entries()
  let budget = COUNT_BUDGET_BYTES
  async function worker() {
    for (const [key, { path, before }] of queue) {
      if (signal.aborted) throw new ChangesTimeout()
      const full = fsPath(top, path)
      const info = await lstat(full).catch(() => null)
      // A link is one line: the path that it points to.
      if (info?.isSymbolicLink() === true && before === undefined) {
        counts.set(key, { added: 1, removed: 0 })
        continue
      }
      // Gone since git listed it, or no plain file.
      if (info === null || (!info.isFile() && !info.isSymbolicLink())) {
        counts.set(key, { uncounted: true })
        continue
      }
      const known = memo.counts.get(key)
      if (known?.size === info.size && known.mtimeMs === info.mtimeMs) {
        counts.set(key, known.count)
        kept.set(key, known)
        continue
      }
      if (info.size > COUNT_LIMIT_BYTES || info.size > budget) {
        counts.set(key, { uncounted: true })
        continue
      }
      budget -= info.size
      let count: Count
      try {
        count =
          before !== undefined
            ? await countAgainstBlob(top, path, before, signal, config)
            : await countFile(full, info)
      } catch (error) {
        if (error instanceof ChangesTimeout) throw error
        // Retry transient failures on the next read, even if the file is unchanged.
        counts.set(key, { uncounted: true })
        continue
      }
      counts.set(key, count)
      kept.set(key, { size: info.size, mtimeMs: info.mtimeMs, count })
    }
  }
  await Promise.all(Array.from({ length: COUNT_AT_ONCE }, worker))
  memo.counts = kept
  return counts
}

/** Sorts the files by path, and cuts the list at the cap. */
function capped<T extends PlaceFile>(files: Iterable<T>) {
  const all = [...files].toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
  return {
    files: all.slice(0, PLACE_FILES_CAP),
    more: Math.max(0, all.length - PLACE_FILES_CAP),
  }
}

/** One row of a view before its counts: the path is in the work tree only. */
type Row = DiffFile & {
  /** The file is untracked, so the diff lacks its work tree contents. */
  fresh?: true
}

/**
 * The rows of one view: the diff, and the untracked files. Each name is one
 * row, by its bytes (one char for each byte): two names never share a row.
 * An untracked file that the diff deletes was removed from the index (`git
 * rm --cached`): compare the work tree with the blob of each view.
 */
function rowsOf(diff: Map<string, DiffFile>, untracked: readonly string[]) {
  const rows = new Map<string, Row>(diff)
  for (const path of untracked) {
    const known = rows.get(path)
    if (known === undefined) {
      rows.set(path, { path, added: 0, removed: 0, new: true, fresh: true })
    } else if (known.deleted === true) {
      const { deleted: _deleted, ...rest } = known
      rows.set(path, { ...rest, fresh: true })
    }
  }
  return rows
}

/** The count depends on the path and the old blob, if any. */
function countKey(row: Row): string {
  return `${row.path}\0${row.before ?? ""}`
}

/** A row with its counts: the marks and fields of the wire only. */
function finish(row: Row, counts: Map<string, Count>): PlaceFile {
  const {
    before: _before,
    binaryFrom: _binaryFrom,
    unknown: _unknown,
    fresh,
    ...rest
  } = row
  const file = { ...rest, ...wirePath(row.path) }
  if (fresh !== true) return file
  const count = counts.get(countKey(row))
  if (count === undefined) return file
  if ("binary" in count || file.binary === true) {
    return { ...file, added: 0, removed: 0, binary: true }
  }
  if ("uncounted" in count) {
    return { ...file, added: 0, removed: 0, uncounted: true }
  }
  return { ...file, ...count }
}

/** The args of each diff of a view, before `--numstat` and the commit. */
const DIFF_ARGS = [
  "-c",
  "diff.autoRefreshIndex=false",
  "diff",
  "--raw",
  "--no-abbrev",
  "-z",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  // A dirty submodule takes a `git status` in it, with the config of the
  // submodule, which runs its filters.
  "--ignore-submodules=dirty",
]

/**
 * The diff of the work tree against `rev`. `--numstat` reads each changed
 * file, and git stops the whole diff when it cannot read one (`fatal:
 * cannot hash`), as for a file at mode 000, while `git status` warns and
 * goes on (git 2.54.0). So when the diff fails, a `--raw` diff, which reads
 * no file, names the files that git had to read, and each one that the
 * runner cannot open is left out of a second `--numstat` diff. Each such
 * file keeps its row, with no counts (`uncounted`). When no file is
 * unreadable, or the second diff fails too, it throws. A name of the
 * `--raw` diff that a glob can match, and that the second diff lacks, goes
 * to a third `--numstat` diff when it is valid UTF-8. A name that is not
 * keeps a row with no counts, and with its `new` or `deleted` mark.
 * Past 1000 valid names, or past the room that an exec gives, each one
 * keeps a row with no counts as well: there, a file whose only change is
 * its time keeps its row, while under the cap it drops.
 *
 * A deleted row in a folder that the runner cannot search (mode 000 or
 * 644) stays, with no counts and no `deleted` mark: git lists it as
 * deleted, but cannot tell. A commit can change the file, so the row stays
 * here. The row also gets the `unsearchable` mark. When the index holds
 * the file as in HEAD, the state is unknown (the internal `unknown` mark),
 * and the views drop such a row unless a commit of the branch changes it.
 * When the index lacks it (a staged removal) or holds a staged edit, the
 * next commit changes the file, but the work tree state is still unknown:
 * the file may be there, or gone.
 *
 * With `head`, a second diff of the commits `rev` and `head`, which reads
 * no work tree, adds each committed path that the work tree diff lacks,
 * with no counts. Git lists no row for a file that is new in a commit in a
 * folder that it cannot search, yet a push sends the file. Such a row gets
 * the `unsearchable` mark, and `unknown` when the index holds the file as
 * in HEAD. That diff also drops each `unknown` row whose file no commit
 * between `rev` and `head` changes.
 *
 * `seen` counts the files whose only change is their time.
 */
async function readDiff(
  top: string,
  rev: string,
  signal: AbortSignal,
  config: Record<string, string>,
  seen: { statOnly: number },
  head?: string,
): Promise<Map<string, DiffFile>> {
  const run = (more: readonly string[]) =>
    git(top, [...DIFF_ARGS, ...more], signal, undefined, config, {
      bytes: true,
    })
  const counted = await run(["--numstat", rev])
  let files: Map<string, DiffFile>
  if (counted.code === 0) files = parseDiff(counted.out, seen)
  else {
    const raw = ok(await run([rev]), "diff")
    const blocked = await unreadable(top, raw)
    if (signal.aborted) throw new ChangesTimeout()
    if (blocked.length === 0) {
      throw new Error(`git diff ended with code ${counted.code}.`)
    }
    // Bun cannot pass a name that is not UTF-8 in an argument. Its glob
    // takes `?` for each byte that is not ASCII, so it can match more names.
    const globbed = blocked
      .map((file) => file.path)
      .filter((path) => utf8Of(path) === null)
    const rest = await run([
      "--numstat",
      rev,
      "--",
      ...blocked.map((file) => {
        const name = utf8Of(file.path)
        if (name !== null) return `:(exclude,literal,top)${name}`
        const glob = file.path.replaceAll(/[\x80-\xff]|([*?[\\])/g, (c, g) =>
          g === undefined ? "?" : `\\${c}`,
        )
        return `:(exclude,glob,top)${glob}`
      }),
    ])
    files = parseDiff(ok(rest, "diff"), seen)
    // Each name of the raw diff that a glob can match, and that the second
    // diff lacks, keeps its row: a glob drops counts, never a row.
    const near = (path: string) =>
      globbed.some(
        (glob) =>
          (path.length === glob.length || path[glob.length] === "/") &&
          [...glob].every(
            (c, i) => c === path[i] || (c >= "\x80" && path[i] !== "/"),
          ),
      )
    const skipped = new Set(blocked.map((file) => file.path))
    const texts: string[] = []
    const waiting: DiffFile[] = []
    const parts = raw.split("\0")
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const path = parts[i + 1] ?? ""
      if (path === "" || files.has(path) || skipped.has(path)) continue
      if (!near(path)) continue
      const status = (parts[i] ?? "").split(" ").at(-1)
      const row: DiffFile = {
        path,
        added: 0,
        removed: 0,
        uncounted: true,
        ...(status === "A" ? { new: true as const } : {}),
        ...(status === "D" ? { deleted: true as const } : {}),
      }
      const text = utf8Of(path)
      // Bun cannot pass this name to git: no counts, but its marks.
      if (text === null) files.set(path, row)
      else {
        texts.push(`:(literal,top)${text}`)
        waiting.push(row)
      }
    }
    // A valid name gets its counts and marks, and a file whose only change
    // is its time drops, as in the first diff. Git tries each name against
    // each pathspec, so the time grows with the square of the names. Past
    // `cap` names, or past the room that an exec gives, each one keeps its
    // row with no counts.
    const cap = 1000
    let third: Awaited<ReturnType<typeof run>> | null = null
    if (texts.length > 0 && texts.length <= cap) {
      try {
        third = await run(["--numstat", rev, "--", ...texts])
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined
        const code = cause instanceof Error && "code" in cause && cause.code
        if (code !== "E2BIG") throw error
      }
    }
    if (third === null) for (const row of waiting) files.set(row.path, row)
    else {
      for (const [path, file] of parseDiff(ok(third, "diff"), seen)) {
        files.set(path, file)
      }
    }
    for (const file of blocked) files.set(file.path, file)
  }
  const closedFolder = searchCheck(top)
  const inClosedFolder = (paths: readonly string[]) =>
    unsearchable(top, paths, closedFolder, signal, config)
  await uncountUnsearchable(files, inClosedFolder)
  if (head !== undefined) {
    const parts = ok(await run([rev, head]), "diff").split("\0")
    const committed = new Set<string>()
    const added: string[] = []
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const path = parts[i + 1] ?? ""
      if (path === "") continue
      committed.add(path)
      if (!files.has(path)) added.push(path)
    }
    // A row of a closed folder whose file the index holds as in HEAD
    // (`unknown`) is a change of the branch only when its commits change
    // the file. Else git lists it only because it cannot search the folder.
    for (const [path, file] of files) {
      if (file.unknown === true && !committed.has(path)) files.delete(path)
    }
    const closed = await inClosedFolder(added)
    for (const path of added) {
      files.set(path, {
        path,
        added: 0,
        removed: 0,
        uncounted: true,
        ...closedMarks(closed.get(path)),
      })
    }
  }
  if (signal.aborted) throw new ChangesTimeout()
  return files
}

/**
 * The rows of a `--raw -z` diff whose work tree file git has to read, as
 * its new id is all zeros, and that the runner cannot open: each with no
 * counts. A deleted file, a link and a submodule need no read, so only a
 * row with a regular file mode (`10…`) is checked. A path that is no
 * longer a regular file in the work tree (a FIFO, or a link put in its
 * place after git listed it) counts as one that the runner cannot open.
 */
async function unreadable(top: string, out: string): Promise<DiffFile[]> {
  const parts = out.split("\0")
  const read: DiffFile[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const fields = (parts[i] ?? "").split(" ")
    const path = parts[i + 1] ?? ""
    const status = fields.at(-1) ?? ""
    if (status === "D" || !/^0+$/.test(fields[3] ?? "")) continue
    if (!(fields[1] ?? "").startsWith("10")) continue
    read.push({
      path,
      added: 0,
      removed: 0,
      uncounted: true,
      ...(status === "A" ? { new: true as const } : {}),
    })
  }
  const open = await Promise.all(
    read.map(async (file) => {
      const path = fsPath(top, file.path)
      try {
        const stat = await lstat(path)
        if (!stat.isFile()) return false
        await access(path, constants.R_OK)
        return true
      } catch {
        return false
      }
    }),
  )
  return read.filter((_, i) => open[i] === false)
}

/**
 * A check of whether the runner cannot search a folder of the work tree
 * `top` (mode 000 or 644): one check for each folder. A folder that is gone
 * is not closed. The macOS privacy controls block a read of a folder, not
 * `access` or `lstat` (measured on macOS 26 with ~/Library/Mail), so a
 * folder that they block gives git its files and never comes here.
 */
function searchCheck(top: string) {
  const folders = new Map<string, Promise<boolean>>()
  return (folder: string) => {
    let known = folders.get(folder)
    if (known === undefined) {
      known = access(fsPath(top, folder), constants.X_OK).then(
        () => false,
        (error: unknown) =>
          error instanceof Error && "code" in error && error.code === "EACCES",
      )
      folders.set(folder, known)
    }
    return known
  }
}

/**
 * The paths of `paths` (one char for each byte) in a folder of the work
 * tree `top` that the runner cannot search, each with whether its state is
 * unknown: the index holds it, the same as in HEAD. A path that the index
 * lacks is a known change: the next commit removes it (`git rm --cached`).
 * So is a path whose index entry differs from HEAD (a staged edit): the
 * next commit changes it. One `git ls-files` and one `git diff --cached`
 * for all of them, which read only the index and HEAD.
 */
async function unsearchable(
  top: string,
  paths: readonly string[],
  closedFolder: (folder: string) => Promise<boolean>,
  signal: AbortSignal,
  config: Record<string, string>,
): Promise<Map<string, boolean>> {
  const closed = await Promise.all(
    paths.map((path) => closedFolder(dirname(path))),
  )
  const hidden = paths.filter((_, i) => closed[i] === true)
  if (hidden.length === 0) return new Map()
  // A pathspec of each closed folder, or all of the index when Bun cannot
  // pass a folder name (it is not UTF-8).
  const folders = [...new Set(hidden.map((path) => utf8Of(dirname(path))))]
  const specs = folders.every((folder) => folder !== null && folder !== ".")
    ? ["--", ...folders.map((folder) => `:(literal,top)${folder ?? ""}`)]
    : []
  const [listed, staged] = await Promise.all([
    git(top, ["ls-files", "-z", ...specs], signal, undefined, config, {
      bytes: true,
    }),
    // With no HEAD (a new repository), git compares the index with the
    // empty tree.
    git(
      top,
      ["diff", "--cached", "--no-renames", "--name-only", "-z", ...specs],
      signal,
      undefined,
      config,
      { bytes: true },
    ),
  ])
  const indexed = new Set(ok(listed, "ls-files").split("\0"))
  const changed = new Set(ok(staged, "diff --cached").split("\0"))
  return new Map(
    hidden.map((path) => [path, indexed.has(path) && !changed.has(path)]),
  )
}

/**
 * Marks each deleted row in a folder that the runner cannot search as
 * `uncounted`, with no `deleted` mark: git cannot tell whether the file is
 * there, or what it holds. The row stays here, as a commit can change the
 * file. A row gets `unsearchable`, and `unknown` when the index holds its
 * file as in HEAD: the uncommitted view leaves such a row out, and the
 * branch view keeps it only when a commit of the branch changes the file.
 * A row whose file the index lacks (a staged removal) or holds with a
 * staged edit is a known change to the next commit, but its work tree
 * state is still unknown. A folder that is gone stays a deletion.
 */
async function uncountUnsearchable(
  files: Map<string, DiffFile>,
  inClosedFolder: (paths: readonly string[]) => Promise<Map<string, boolean>>,
) {
  const deleted = [...files.values()].filter((file) => file.deleted === true)
  const hidden = await inClosedFolder(deleted.map((file) => file.path))
  for (const file of deleted) {
    const unknown = hidden.get(file.path)
    if (unknown === undefined) continue
    files.set(file.path, {
      path: file.path,
      added: 0,
      removed: 0,
      uncounted: true,
      ...closedMarks(unknown),
    })
  }
}

/**
 * The marks of a row in a closed folder: `unsearchable`, and `unknown`
 * when the index holds the file as in HEAD. None for a row in an open
 * folder.
 */
function closedMarks(
  unknown: boolean | undefined,
): Pick<DiffFile, "unsearchable" | "unknown"> {
  if (unknown === undefined) return {}
  return unknown
    ? { unsearchable: true, unknown: true }
    : { unsearchable: true }
}

/**
 * The path of the runner's own copy of the index of a place, which the
 * diffs of a read take as `GIT_INDEX_FILE`, or null to read the index
 * itself: the place has no index yet, or the runner has `GIT_INDEX_FILE` in
 * its environment.
 *
 * Git hashes each file whose stat is not the one in the index. A read never
 * writes the index (`DIFF_ARGS`), so after a formatter, a `touch` or a copy
 * gave many files a new time, each read hashed and compared each of them
 * again, until a git command of the agent refreshed the index: 2s for
 * 100,000 such files, past the time limit. So the read keeps a copy of the
 * index, and refreshes the copy when the last read found such a file or ran
 * out of time. A refresh writes only the copy, under a lock in the temp
 * folder, so it never stops a git command of the agent. The index of the
 * place gets a new copy each time git writes it.
 */
async function indexCopy(
  place: GitPlace,
  memo: ChangesMemo,
  signal: AbortSignal,
  config: Record<string, string>,
): Promise<string | null> {
  if (process.env.GIT_INDEX_FILE !== undefined) return null
  const real = join(place.gitDir, "index")
  const info = await stat(real).catch(() => null)
  if (info === null || !info.isFile()) return null
  const key = `${real}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  memo.index ??= {
    dir: await mkdtemp(join(tmpdir(), "tiller-index-")),
    key: null,
    stale: false,
  }
  const copy = memo.index
  const path = join(copy.dir, "index")
  if (copy.key !== key || !(await exists(path))) {
    copy.key = null
    const next = join(copy.dir, "next")
    await copyFile(real, next)
    // Git takes an entry whose time is not before the time of the index
    // file as one that may have changed in the same tick (racy git), and
    // hashes it. A copy with a later time would hide such a change. One
    // second before the time of the index, in whole seconds, never is.
    const at = Math.floor(info.mtimeMs / 1000) - 1
    await utimes(next, at, at)
    await rename(next, path)
    copy.key = key
  }
  if (copy.stale) {
    // A refresh that fails leaves the copy as it was, which the diffs read
    // right. It writes a whole index, never a shared index in the git
    // folder.
    await git(
      place.top,
      [
        "-c",
        "core.splitIndex=false",
        "update-index",
        "-q",
        "--ignore-submodules",
        "--refresh",
      ],
      signal,
      undefined,
      { ...config, GIT_INDEX_FILE: path },
    )
  }
  if (signal.aborted) throw new ChangesTimeout()
  return path
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}

/**
 * Reads the changes of a place: null when the folder is in no git work
 * tree. It throws when git fails, and `ChangesTimeout` when the read takes
 * longer than the limit. `memo` keeps the refs, the counts and the copy of
 * the index of a watch.
 */
export async function readChanges(
  folder: string,
  {
    limitMs = CHANGES_LIMIT_MS,
    memo,
  }: { limitMs?: number; memo?: ChangesMemo } = {},
): Promise<PlaceChanges | null> {
  const held = memo ?? newChangesMemo()
  try {
    return await readWith(folder, limitMs, held)
  } catch (error) {
    // A read that ran out of time may have hashed files whose only change
    // is their time: the next read refreshes the copy first.
    if (error instanceof ChangesTimeout && held.index !== null) {
      held.index.stale = true
    }
    throw error
  } finally {
    if (memo === undefined) await dropChangesMemo(held)
  }
}

async function readWith(
  folder: string,
  limitMs: number,
  memo: ChangesMemo,
): Promise<PlaceChanges | null> {
  const signal = AbortSignal.timeout(limitMs)
  const epoch = memo.epoch
  let known = memo.keepRefs && memo.refs?.folder === folder ? memo.refs : null
  if (known === null) {
    const place = await locate(folder, signal)
    if (place === null) return null
    const { base, current, remote } = await refsOf(place.top, signal)
    known = { folder, place, base, current, remote }
    if (memo.keepRefs && memo.epoch === epoch) memo.refs = known
  }
  const { top } = known.place
  const { base, current } = known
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
  const own = head.code === 0 && ownBranch(base, current)
  const { config, drivers } = await noFilters(top, signal)
  const index = await indexCopy(known.place, memo, signal, config)
  const seen = { statOnly: 0 }
  const diffConfig =
    index === null ? config : { ...config, GIT_INDEX_FILE: index }
  const diff = (rev: string, head?: string) =>
    readDiff(top, rev, signal, diffConfig, seen, head)
  const [headDiff, baseDiff, others, ahead] = await Promise.all([
    diff(from),
    // The branch view adds the committed paths: a push sends them.
    mergeBase === null ? null : diff(mergeBase, from),
    git(
      top,
      ["ls-files", "--others", "--exclude-standard", "-z"],
      signal,
      undefined,
      {},
      { bytes: true },
    ),
    own
      ? aheadSince(known, mergeBase, signal).then((since) =>
          aheadOf(top, since, signal),
        )
      : null,
  ])

  if (index !== null) {
    // Git reads a missing index file as an empty index, and would list each
    // file as deleted: a sweep of the temp folder can remove the copy.
    if (!(await exists(index))) {
      throw new Error("The copy of the index went during the read.")
    }
    if (memo.index !== null) memo.index.stale = seen.statOnly > 0
  }

  // The untracked files are in the work tree of both views. A nested
  // repository shows as its folder, with a `/` at the end: it is not a file.
  const untracked = ok(others, "ls-files")
    .split("\0")
    .filter((path) => path !== "" && !path.endsWith("/"))
  await dropSameBinaries(top, [headDiff, baseDiff], signal, config)
  const uncommitted = rowsOf(headDiff, untracked)
  const branch = baseDiff === null ? null : rowsOf(baseDiff, untracked)
  const views = {
    // A row of a closed folder whose file the index holds as in HEAD is no
    // known change (`unknown`): the next commit does not change the file,
    // so the uncommitted view leaves it out. A staged removal or a staged
    // edit stays.
    uncommitted: capped(
      [...uncommitted.values()].filter((row) => row.unknown !== true),
    ),
    branch:
      branch === null
        ? null
        : capped(
            [...branch.values()].map((row) =>
              // A row of a closed folder whose file the index holds as in
              // HEAD is no known change: git lists the file as deleted, as
              // it cannot search the folder. A staged removal or a staged
              // edit is a change.
              uncommitted.has(row.path) &&
              uncommitted.get(row.path)?.unknown !== true
                ? { ...row, uncommitted: true as const }
                : row,
            ),
          ),
  }

  // The same path may have a different old blob in each view.
  const shown = [...views.uncommitted.files, ...(views.branch?.files ?? [])]
  const [counts, filtered] = await Promise.all([
    countAll(
      top,
      shown.filter((row) => row.fresh === true),
      memo,
      signal,
      config,
    ),
    // Only the listed paths of the uncommitted view, so `filtered` never
    // holds more than `PLACE_FILES_CAP` paths.
    filteredPaths(
      top,
      views.uncommitted.files.slice(0, PLACE_FILES_CAP).map((row) => row.path),
      drivers,
      signal,
      {},
      true,
    ),
  ])
  if (signal.aborted) throw new ChangesTimeout()
  const listOf = (view: { files: Row[]; more: number }) => ({
    files: view.files.map((row) => finish(row, counts)),
    more: view.more,
  })
  return {
    uncommitted: listOf(views.uncommitted),
    ...(views.branch === null || base === null
      ? {}
      : { branch: { ...listOf(views.branch), base: base.name } }),
    ...(current === null
      ? {}
      : { current: current.replace(/^refs\/heads\//, "") }),
    ...(filtered.length === 0
      ? {}
      : { filtered: filtered.map((path) => wirePath(path).path) }),
    ...(own && ahead !== null
      ? { head: from, ahead: Number(ok(ahead, "rev-list").trim()) }
      : {}),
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
      failed = readFailure(error)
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
    // A read that still runs can make a copy of the index in the old memo.
    const old = memo
    void Promise.resolve(reading)
      .catch(() => {})
      .then(() => dropChangesMemo(old))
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

  /** `HEAD`, a ref or `packed-refs` moved: the kept refs are old. */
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
      // `HEAD` and the index of this work tree, and `packed-refs` when the
      // git folder is the shared one.
      const data = watch(gitDir, (_event, name) => {
        const file = name === null ? null : String(name)
        if (file === "index") changedPath(top, null)
        if (file === null || file === "HEAD" || file === "packed-refs") {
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
          if (name === null || String(name) === "packed-refs") refsMoved(top)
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
