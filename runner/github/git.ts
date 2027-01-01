// The agent can edit the folder, including its git config and hooks, even
// after a check. Read the origin and branch once, then push a fixed commit
// from a fresh bare repository. Copy only loose objects and packs, never
// the source repository's alternates, config, hooks, refs or promisor
// remotes during network calls. The bare repository reads no global and no
// system config either, as an agent can write those too: a push goes to
// GitHub over https, and signs in with the `gh` login (`networkEnv`).
//
// Disable hooks and lazy fetches even for local reads. Never force a push.
// Git output may contain credentials, so return only the runner's errors.
import { isBranchName, type RepositoryName } from "@jrnxf/tiller/chat/protocol"
import { constants } from "node:fs"
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
} from "node:fs/promises"
import { dirname, isAbsolute, join, sep } from "node:path"

import { MissingTool, ownerTool, trustedPath } from "../system/tools"
import { GithubError, repositoryOfRemote } from "./client"
import {
  RunAborted,
  runLimited,
  TimeLimitReached,
  type LimitedRun,
} from "./limited"
import { githubUrl, networkEnv } from "./network-env"
import { inScratch } from "./scratch"

/** The time limit of a local git call, in ms. */
const LOCAL_LIMIT_MS = 10_000
/** The time limit of a fetch or a push, in ms. */
export const PUSH_LIMIT_MS = 120_000
/** The most output of git that the runner holds: git says little here. */
const OUTPUT_TAIL_BYTES = 65_536
/** The ref of the push copy at the commit to push. */
const PUSH_TIP = "refs/runner/head"

/**
 * Config of each call. It wins over each file of the folder:
 * - no hook of a hooks folder runs (`pre-push`, `reference-transaction`,
 *   `pre-auto-gc`). A hook of the config (`hook.<name>.command`) still
 *   runs, so each call takes `hooksOff` too;
 * - no file system monitor runs;
 * - no `gc` or `maintenance` runs after a fetch;
 * - no missing object is fetched from a promisor remote, as a fetch runs
 *   the `uploadpack` or `core.sshCommand` of the config.
 */
export const SAFE_CONFIG = [
  "--no-lazy-fetch",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
]

/** The lowest git of the runner: git 2.45.0 added `--no-lazy-fetch`. */
const LOWEST_GIT = { major: 2, minor: 45 }

/** Each git path whose version is new enough. */
const goodGits = new Set<string>()

/** The most time that `git --version` may take, as `git-config.ts` gives. */
const VERSION_LIMIT_MS = 2_000

/**
 * Why the git at `path` cannot take `SAFE_CONFIG`, or null. `git --version`
 * reads no config. An output in another form, or a git that takes more
 * than `VERSION_LIMIT_MS`, passes, so the real call still runs under its
 * own limit and fails with its own text.
 */
function gitVersionProblem(path: string): string | null {
  const run = Bun.spawnSync([path, "--version"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, LC_ALL: "C", ...NO_TRACE },
    timeout: VERSION_LIMIT_MS,
  })
  const found = /^git version (\d+)\.(\d+)(\S*)/.exec(run.stdout.toString())
  if (found === null) return null
  const [, major = "0", minor = "0", rest = ""] = found
  const { major: lowMajor, minor: lowMinor } = LOWEST_GIT
  if (
    Number(major) > lowMajor ||
    (Number(major) === lowMajor && Number(minor) >= lowMinor)
  ) {
    return null
  }
  return `The runner needs git ${lowMajor}.${lowMinor} or later, and ${path} is git ${major}.${minor}${rest}. Install a newer git, such as with \`brew install git\`, then try again.`
}

/**
 * The start of each git call of the runner: the owner's git, then
 * `SAFE_CONFIG`. It throws a `MissingTool` when git is older than 2.45,
 * which refuses `--no-lazy-fetch` with code 129. A good git path is read
 * once. An old one is read at each call, so an upgrade in place counts at
 * once.
 */
export function safeGit(): string[] {
  const path = ownerTool("git")
  if (!goodGits.has(path)) {
    const problem = gitVersionProblem(path)
    if (problem !== null) throw new MissingTool(problem)
    goodGits.add(path)
  }
  return [path, ...SAFE_CONFIG]
}

/**
 * The environment keys that turn off each trace2 target. Git reads a
 * target from the global and system config too, and appends each call to
 * that file, so a config line could make git write to any file of the
 * owner. A key of the environment wins over the config.
 */
export const NO_TRACE = {
  GIT_TRACE2: "0",
  GIT_TRACE2_EVENT: "0",
  GIT_TRACE2_PERF: "0",
}

/** The args of git that list each config key of a hook, each after a NUL. */
export const HOOK_LIST = [
  "config",
  "--null",
  "--name-only",
  "--get-regexp",
  String.raw`^hook\..*\.(command|event)$`,
]

/** A config key of a hook, with the name of the hook. */
const HOOK_KEY = /^hook\.(.*)\.(?:command|event)$/s

/**
 * The most bytes of environment that the keys of `hooksOff` may take. The
 * real call gets them in its environment, and an exec refuses a larger
 * one: measured `E2BIG` at about 2 MiB of environment on Linux, where
 * `getconf ARG_MAX` prints 2097152. So a config with more hook names than
 * this cannot have each one turned off, and the call stops. The bound is
 * on the distinct names only: git prints a key each time the config holds
 * it, and a repeat takes no room.
 */
const HOOK_ENV_LIMIT_BYTES = 2 * 1024 * 1024

/**
 * The bytes of environment that the two keys of one name take, past the
 * name itself: `GIT_CONFIG_KEY_<n>=hook.` and `.enabled`, then
 * `GIT_CONFIG_VALUE_<n>=false`, with a count of up to six digits, a NUL
 * after each, and a pointer of 8 bytes to each.
 */
const OFF_KEY_BYTES = 82

/** The refusal when the off keys of the hooks do not fit in one exec. */
export const TOO_MANY_HOOKS =
  "The git config names more hooks, or longer hook names, than the runner can turn off. Remove the `hook.*` keys that you do not need."

/** The refusal when the off keys of the filter drivers cause it. */
export const TOO_MANY_FILTERS =
  "The git config of this folder names more filter drivers, or longer filter driver names, than the runner can turn off. Remove the `filter.*` keys that you do not need."

/** The refusal when the hook and the filter off keys both take room. */
export const TOO_MANY_HOOKS_AND_FILTERS =
  "The git config of this folder names more hooks and filter drivers than the runner can turn off. Remove the `hook.*` and `filter.*` keys that you do not need."

/**
 * The longest single environment entry that Linux takes in an exec
 * (`MAX_ARG_STRLEN`, 32 pages of 4 KiB). One longer entry fails the exec
 * with `E2BIG`, whatever the total.
 */
const ENTRY_LIMIT_BYTES = 128 * 1024

/**
 * The refusal for an exec that failed with `E2BIG` while `env` held the
 * off keys of hooks (`hook.*`) and filter drivers (`filter.*`). It names
 * the set that the owner must shrink: the set of an entry over
 * `ENTRY_LIMIT_BYTES`, else the set that takes nine tenths of the room or
 * more, else both. Each entry is `name=value` and a NUL.
 */
export function offKeysRefusal(env: Record<string, string | undefined>) {
  let hooks = 0
  let filters = 0
  for (const [name, key] of Object.entries(env)) {
    const count = /^GIT_CONFIG_KEY_(\d+)$/.exec(name)?.[1]
    if (count === undefined || key === undefined) continue
    const hook = key.startsWith("hook.")
    if (!hook && !key.startsWith("filter.")) continue
    const entry = name.length + Buffer.byteLength(key) + 2
    if (entry > ENTRY_LIMIT_BYTES)
      return hook ? TOO_MANY_HOOKS : TOO_MANY_FILTERS
    const value = env[`GIT_CONFIG_VALUE_${count}`] ?? ""
    const bytes = entry + name.length + 2 + Buffer.byteLength(value) + 2
    if (hook) hooks += bytes
    else filters += bytes
  }
  if (filters >= 9 * hooks) return TOO_MANY_FILTERS
  if (hooks >= 9 * filters) return TOO_MANY_HOOKS
  return TOO_MANY_HOOKS_AND_FILTERS
}

/**
 * The hook names of the output of `HOOK_LIST`, read chunk by chunk, so the
 * runner holds each distinct name once and never the whole output. `end`
 * gives the names. It throws a `GitError` when the names would take more
 * than `HOOK_ENV_LIMIT_BYTES` in the environment of the real call, or when
 * a name is not UTF-8: the environment of a Bun child is UTF-8 text, so
 * the key that turns such a hook off would name another hook.
 */
export function hookNames() {
  const names = new Set<string>()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let rest = ""
  let bytes = 0
  let failure: string | null = null
  const add = (key: string) => {
    const name = HOOK_KEY.exec(key)?.[1]
    if (name === undefined || names.has(name)) return
    names.add(name)
    bytes += Buffer.byteLength(name) + OFF_KEY_BYTES
    if (bytes > HOOK_ENV_LIMIT_BYTES) failure = TOO_MANY_HOOKS
  }
  const take = (text: string, last: boolean) => {
    const keys = (rest + text).split("\0")
    rest = last ? "" : (keys.pop() ?? "")
    if (rest.length > HOOK_ENV_LIMIT_BYTES) failure = TOO_MANY_HOOKS
    for (const key of keys) if (failure === null) add(key)
  }
  return {
    push(chunk: Uint8Array) {
      if (failure !== null) return
      try {
        take(decoder.decode(chunk, { stream: true }), false)
      } catch {
        failure = "A hook name in the git config is not UTF-8."
      }
    },
    end(): ReadonlySet<string> {
      if (failure === null) {
        try {
          take(decoder.decode(), true)
        } catch {
          failure = "A hook name in the git config is not UTF-8."
        }
      }
      if (failure !== null) throw new GitError(failure)
      return names
    },
  }
}

/**
 * The environment keys that turn off each hook of `names`, as `hookNames`
 * reads them from the output of `HOOK_LIST`. Git 2.54 runs a hook of the
 * config (`hook.<name>.command` with `hook.<name>.event`) despite
 * `core.hooksPath=/dev/null`, and has no key that turns off all of them,
 * so each name gets `hook.<name>.enabled=false`. The keys come after the
 * `GIT_CONFIG_COUNT` keys that `env` holds already. They are in the
 * environment, not in `-c`, as git splits `-c` at the first `=`, and a
 * name can hold one.
 *
 * The limit: git reads the config again in the real call, a median of
 * 1.7ms and a p95 of 2.6ms after the list call ends (200 calls, Linux).
 * An agent that adds a hook in that gap can still run it: a review won the
 * race on the old upstream ref write 40 of 40 times at a 300-700µs delay.
 * So `setUpstream` writes config keys, not a ref, and fires no hook event.
 * The `init` and `fetch` of a temporary bare repo write refs, but they read
 * no config that holds such a hook (`networkEnv`).
 */
export function hooksOff(
  names: ReadonlySet<string>,
  env: Record<string, string | undefined>,
): Record<string, string> {
  if (names.size === 0) return {}
  const start = Number(env.GIT_CONFIG_COUNT) || 0
  const off: Record<string, string> = {}
  let count = start
  for (const name of names) {
    off[`GIT_CONFIG_KEY_${count}`] = `hook.${name}.enabled`
    off[`GIT_CONFIG_VALUE_${count}`] = "false"
    count += 1
  }
  off.GIT_CONFIG_COUNT = String(count)
  return off
}

const MISSING_OBJECTS =
  "The commit of this branch is not in this folder's own objects."

export class GitError extends Error {
  constructor(sentence: string) {
    super(sentence)
    this.name = "GitError"
  }
}

export async function git(
  folder: string,
  args: readonly string[],
  more: {
    limitMs?: number
    signal?: AbortSignal
    /** More environment keys. Undefined takes a key out. */
    env?: Record<string, string | undefined>
    /** Text or bytes for the stdin of git, such as a commit message. */
    input?: string | Uint8Array
    /**
     * The stdout goes here as it comes, with no cap, and the stderr
     * nowhere: for a list of any length that the caller only counts, or
     * a large diff.
     */
    onStdout?: (chunk: Uint8Array) => void
  } = {},
): Promise<LimitedRun> {
  const env = {
    ...process.env,
    // A runner started from another checkout must not inherit its
    // repository or object store.
    GIT_DIR: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
    ...more.env,
    // An inherited `-c hook.<name>.enabled=true` wins over `hooksOff`, and
    // `GIT_CONFIG` points the list call of `git config` at another file.
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_CONFIG: undefined,
    // ssh and a credential helper come from a trusted folder too.
    PATH: trustedPath(),
    GIT_TERMINAL_PROMPT: "0",
    // The Git Credential Manager opens no window.
    GCM_INTERACTIVE: "never",
    LC_ALL: "C",
    ...NO_TRACE,
  }
  // The list call reads no stdin: `input` goes to the real call only. Its
  // output goes to `names` as it comes, so its size has no cap.
  const names = hookNames()
  const listed = await gitOnce(folder, HOOK_LIST, env, {
    ...more,
    input: undefined,
    onStdout: names.push,
  })
  // 1: no hook key.
  if (listed.code !== 0 && listed.code !== 1) {
    throw new GitError("git cannot read the config of this folder.")
  }
  return gitOnce(folder, args, { ...env, ...hooksOff(names.end(), env) }, more)
}

/**
 * One git call, with `SAFE_CONFIG` and the environment `env`. With
 * `onStdout`, the stdout goes there and the stderr nowhere.
 */
async function gitOnce(
  folder: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  more: {
    limitMs?: number
    signal?: AbortSignal
    input?: string | Uint8Array
    onStdout?: (chunk: Uint8Array) => void
  },
): Promise<LimitedRun> {
  const limitMs = more.limitMs ?? LOCAL_LIMIT_MS
  let done: LimitedRun
  try {
    done = await runLimited([...safeGit(), ...args], {
      limitMs,
      cwd: folder,
      output: "pipe",
      tailBytes: OUTPUT_TAIL_BYTES,
      ...(more.signal === undefined ? {} : { signal: more.signal }),
      ...(more.input === undefined ? {} : { input: more.input }),
      ...(more.onStdout === undefined
        ? {}
        : { onStdout: more.onStdout, stderr: "ignore" as const }),
      env,
    })
  } catch (error) {
    if (error instanceof TimeLimitReached) {
      throw new GitError(`git took more than ${limitMs / 1000}s and stopped.`)
    }
    if (error instanceof RunAborted) {
      throw new GitError("The calling turn ended.")
    }
    if (error instanceof MissingTool) throw new GitError(error.message)
    // The off keys of hooks or filter drivers passed the room that an exec
    // gives: 1 MiB on macOS, a quarter of the stack limit on Linux (6 MiB at most).
    if (error instanceof Error && "code" in error && error.code === "E2BIG") {
      throw new GitError(offKeysRefusal(env))
    }
    throw new GitError("git cannot start in the folder of this thread.")
  }
  if (done.cut) throw new GitError("The output of git was too long to check.")
  return done
}

/**
 * The branch that the folder has now, or null on a detached head. It
 * throws a `GitError` for a branch name outside the strict pattern.
 */
export async function currentBranch(folder: string): Promise<string | null> {
  const done = await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  if (done.code !== 0) return null
  const branch = done.out.trim()
  if (!isBranchName(branch)) {
    throw new GitError(
      "This branch name is not supported: use only letters, digits, `.`, `_`, `/`, `+` and `-`. Rename the branch with `git branch -m <name>`, then try again.",
    )
  }
  return branch
}

/**
 * The GitHub repository of `origin`, from the raw URL, before any rewrite. The
 * `url` is the https one, for an ssh remote too, and holds no credentials.
 */
export async function originOf(
  folder: string,
): Promise<{ url: string; repository: RepositoryName } | null> {
  const done = await git(folder, ["config", "--get", "remote.origin.url"])
  if (done.code !== 0) return null
  const repository = repositoryOfRemote(done.out)
  return repository === null ? null : { url: githubUrl(repository), repository }
}

// Keep refusing explicit local redirects so the owner isn't surprised by a
// push to a different destination than a manual push. Isolation, not this
// check, protects the network calls. NUL separates scopes and names, even
// when a URL subsection contains a tab.
async function checkFolderConfig(folder: string) {
  const done = await git(folder, [
    "config",
    "--null",
    "--show-scope",
    "--name-only",
    "--get-regexp",
    "^(remote\\.origin\\.pushurl|url\\..*\\.(push)?insteadof)$",
  ])
  if (done.code === 1) return
  if (done.code !== 0) {
    throw new GitError("git cannot read the config of the folder.")
  }
  const fields = done.out.split("\0")
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] === "local" || fields[i] === "worktree") {
      throw new GitError(
        "The folder redirects git pushes. Push and open the pull request yourself with git and gh.",
      )
    }
  }
}

type Push = {
  folder: string
  /** The data folder of the runner, for the bare repository of the push. */
  data: string
  url: string
  branch: string
  checkedBase: () => Promise<string>
  /**
   * The full id of `HEAD` that the owner saw (owner git spec rule 3). The
   * push throws `HeadMoved` when `HEAD` is another commit, and pushes the
   * commit that it read, never a later one.
   */
  head?: string
  signal?: AbortSignal
}

/** `HEAD` is not the commit that the owner saw (owner git spec rule 3). */
export class HeadMoved extends GitError {
  constructor() {
    super("The branch moved since you looked. Look at the changes again.")
    this.name = "HeadMoved"
  }
}

type Bare = {
  dir: string
  env: Record<string, string | undefined>
  signal?: AbortSignal
}

/** `networkEnv` for GitHub, with a `GitError` when no trusted `gh` is there. */
function githubEnv(dir: string) {
  try {
    return networkEnv(dir, "github")
  } catch (error) {
    if (error instanceof MissingTool) throw new GitError(error.message)
    throw error
  }
}

async function network(bare: Bare, args: string[]) {
  return git(bare.dir, args, {
    env: bare.env,
    signal: bare.signal,
    limitMs: PUSH_LIMIT_MS,
  })
}

/** True when git got no login for an https remote, or one that it refused. */
export function noLogin(said: string): boolean {
  return /could not read (Username|Password)|Authentication failed|returned error: 401/i.test(
    said,
  )
}

/** The way out when `gh` is signed in, but with the wrong account. */
export const OTHER_ACCOUNT =
  "`gh auth switch` changes to another account that is signed in, and `gh auth login` adds one."

/**
 * The error of a network call that failed: how to sign in when git got no
 * login, or one that GitHub refused, else `sentence`.
 */
function networkError(said: string, sentence: string): GitError {
  return new GitError(
    noLogin(said) ? new GithubError("signed_out").message : sentence,
  )
}

async function hasChanges(
  bare: Bare,
  url: string,
  base: string,
  sha: string,
): Promise<boolean> {
  const fetched = await network(bare, [
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-recurse-submodules",
    url,
    `refs/heads/${base}`,
  ])
  if (fetched.code !== 0) {
    throw networkError(
      fetched.err,
      `git could not fetch the branch ${base} from origin. Check that it exists and that the machine that runs the agents can reach the remote.`,
    )
  }
  // Include trees and blobs so a missing object fails here, before Git
  // reports it as a rejection by the remote. Only a zero count matters.
  const counted = await git(
    bare.dir,
    ["rev-list", "--objects", "--count", `FETCH_HEAD..${sha}`],
    bare,
  )
  const count = Number(counted.out.trim())
  if (counted.code !== 0) throw new GitError(MISSING_OBJECTS)
  if (!Number.isSafeInteger(count)) {
    throw new GitError("git could not count the commits of this branch.")
  }
  return count > 0
}

// The agent can set its own upstream. This check prevents accidental
// collisions. Even with a forged upstream the push can only add commits,
// because it never forces.
async function checkRemoteBranch(
  bare: Bare,
  { folder, url, branch, signal }: Push,
  sha: string,
) {
  const ref = `refs/heads/${branch}`
  const listed = await network(bare, [
    "ls-remote",
    "--symref",
    url,
    "HEAD",
    ref,
  ])
  if (listed.code !== 0) {
    throw networkError(
      listed.err,
      `git could not list the branches of origin. Check that the machine that runs the agents can reach the remote, and that its \`gh\` login can see the repository. ${OTHER_ACCOUNT}`,
    )
  }
  const lines = listed.out.split("\n")
  if (lines.includes(`ref: ${ref}\tHEAD`)) {
    throw new GitError(
      `The folder is on ${branch}, the default branch. Make a branch for your work first.`,
    )
  }
  // A retry after an interrupted open may lack an upstream. If the
  // remote is already at our commit there is no branch to move.
  const remote = lines.find((line) => line.endsWith(`\t${ref}`))
  if (remote === undefined || remote === `${sha}\t${ref}`) return
  const upstream = await git(
    folder,
    [
      "for-each-ref",
      "--format=%(upstream:remotename)\t%(upstream:remoteref)",
      ref,
    ],
    { signal },
  )
  if (upstream.code === 0 && upstream.out.trim() === `origin\t${ref}`) return
  throw new GitError(
    `The branch ${branch} exists on origin, and the branch of the folder does not track it, so a push would move a branch of someone else. Make a branch with another name with \`git switch -c <name>\`, then try again.`,
  )
}

async function push(bare: Bare, { url, branch }: Push, sha: string) {
  const done = await network(bare, [
    "push",
    "--porcelain",
    "--no-verify",
    "--no-signed",
    "--no-follow-tags",
    "--recurse-submodules=no",
    url,
    `${sha}:refs/heads/${branch}`,
  ])
  if (done.code === 0) return
  const said = `${done.err}\n${done.out}`
  // The default scopes of `gh auth login` can lack this one.
  if (/without `?workflow`? scope/i.test(said)) {
    throw new GitError(
      "The `gh` login of the machine that runs the agents cannot push a change of a workflow file. Run `gh auth refresh -h github.com -s workflow` there, then try again.",
    )
  }
  if (
    /\[rejected\]|non-fast-forward|fetch first|\[remote rejected\]/i.test(said)
  ) {
    throw new GitError(
      `The remote refused the push of ${branch}: it has commits that this branch lacks, or a rule of the repository blocks it. Pull or rebase, then try again. The runner never forces a push.`,
    )
  }
  throw networkError(
    said,
    `git push failed. Check that the \`gh\` login of the machine that runs the agents can push to the repository. ${OTHER_ACCOUNT}`,
  )
}

// A linked worktree is vouched for by its entry in the outside clone.
// Comparing the resolved target to the literal .git under the real folder
// also rejects a .git symlink to a different checkout.
export async function objectStore(folder: string, paths: string) {
  const lines = paths.split("\n")
  const [gitPath, commonPath] = lines
  if (
    !gitPath ||
    !commonPath ||
    lines.length !== 3 ||
    lines[2] !== "" ||
    !isAbsolute(gitPath) ||
    !isAbsolute(commonPath)
  ) {
    return null
  }
  const root = await realpath(folder)
  const dotGit = join(root, ".git")
  const dir = await realpath(gitPath)
  const common = await realpath(commonPath)
  if (dir === dotGit) {
    if (common !== dir || !(await lstat(dotGit)).isDirectory()) return null
  } else {
    if (
      common === root ||
      common.startsWith(root + sep) ||
      dir === root ||
      dir.startsWith(root + sep) ||
      dirname(dir) !== join(common, "worktrees") ||
      !(await lstat(dotGit)).isFile()
    ) {
      return null
    }
    const back = (await readFile(join(dir, "gitdir"), "utf8")).replace(
      /\r?\n$/,
      "",
    )
    const target = isAbsolute(back) ? back : `${dir}/${back}`
    if ((await realpath(target)) !== dotGit) return null
  }
  const objects = join(common, "objects")
  return (await realpath(objects)) === objects ? objects : null
}

// A rename or symlink swap during the copy changes the containing
// directory. Discard that copy before Git sees it.
async function directoryStamp(path: string) {
  const stat = await lstat(path, { bigint: true })
  return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.ctimeNs}` : null
}

// Never link back into the live store or copy info/alternates. FICLONE
// asks for a copy-on-write clone and falls back to copying the bytes.
async function copyObjects(
  objects: string,
  destination: string,
  signal?: AbortSignal,
) {
  const common = dirname(objects)
  const parent = await directoryStamp(common)
  const store = await directoryStamp(objects)
  if (!parent || !store) throw new GitError(MISSING_OBJECTS)
  for (const name of await readdir(objects)) {
    if (!/^(pack|[0-9a-f]{2})$/.test(name)) continue
    const source = join(objects, name)
    const stamp = await directoryStamp(source)
    if (!stamp) continue
    const target = join(destination, name)
    await mkdir(target, { recursive: true })
    for (const file of await readdir(source)) {
      if (signal?.aborted) throw new GitError("The calling turn ended.")
      const from = join(source, file)
      if (!(await lstat(from)).isFile()) continue
      const to = join(target, file)
      await copyFile(from, to, constants.COPYFILE_FICLONE)
      if (!(await lstat(to)).isFile()) throw new GitError(MISSING_OBJECTS)
    }
    if ((await directoryStamp(source)) !== stamp) {
      throw new GitError(MISSING_OBJECTS)
    }
  }
  if (
    (await directoryStamp(objects)) !== store ||
    (await directoryStamp(common)) !== parent
  ) {
    throw new GitError(MISSING_OBJECTS)
  }
}

/**
 * The last push of the runner of each branch, by the git common dir and the
 * branch: the pushed commit, and the commit of `refs/remotes/origin/<branch>`
 * before the push, or null. A push by URL writes no remote ref (see
 * `setUpstream`), so the changes read counts the commits ahead from the
 * pushed commit until a fetch moves the remote ref. A runner that restarts
 * forgets each push, and counts from the remote ref again.
 */
const pushedHeads = new Map<string, { sha: string; remote: string | null }>()

/**
 * The commit of the last push of `branch` by the runner, while the remote
 * ref is still at `remote` (its commit, or null with no ref), else null.
 */
export function pushedHead(
  commonDir: string,
  branch: string,
  remote: string | null,
): string | null {
  const pushed = pushedHeads.get(`${commonDir}\0${branch}`)
  return pushed !== undefined && pushed.remote === remote ? pushed.sha : null
}

/** Each listener of a runner push, with the common git folder it pushed from. */
const pushListeners = new Set<(commonDir: string) => void>()

/**
 * Calls `listener` after each runner push, with its common git folder. A
 * push writes no ref, so no watcher of the git folder sees it, and the
 * changes view reads its new ahead count through this. Returns the stop.
 */
export function onPush(listener: (commonDir: string) => void): () => void {
  pushListeners.add(listener)
  return () => pushListeners.delete(listener)
}

export async function pushBranch(request: Push) {
  const { folder, branch, signal } = request
  if (!isBranchName(branch)) {
    throw new GitError("The branch name is bad.")
  }
  await checkFolderConfig(folder)
  const head = await git(folder, ["rev-parse", "--verify", "HEAD"], {
    signal,
  })
  const sha = head.out.trim()
  const paths = await git(
    folder,
    ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
    { signal },
  )
  if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha) || paths.code !== 0) {
    throw new GitError(
      "git could not read the commit and object directory of the folder.",
    )
  }
  if (request.head !== undefined && sha !== request.head) throw new HeadMoved()
  const objects = await objectStore(folder, paths.out).catch(() => null)
  if (objects === null) {
    throw new GitError(
      "Use a regular clone or a linked git worktree for this folder.",
    )
  }
  const base = await inScratch(request.data, async (dir) => {
    const bare = { dir, signal, env: githubEnv(dir) }
    const init = await git(dir, ["init", "--bare", "--template="], bare)
    if (init.code !== 0) {
      throw new GitError("git could not prepare a repository for the push.")
    }
    await copyObjects(objects, join(dir, "objects"), signal).catch(
      (error: unknown) => {
        if (error instanceof GitError) throw error
        throw new GitError("git could not copy the objects of the folder.")
      },
    )
    const headInCopy = await git(
      dir,
      ["cat-file", "-e", `${sha}^{commit}`],
      bare,
    )
    if (headInCopy.code !== 0) throw new GitError(MISSING_OBJECTS)
    // A ref at the commit gives the fetch of the base a local tip. With no
    // ref, its connectivity check walks every object of the copy, and when
    // the base tip is not in the copy, it offers the remote no commit, so
    // the remote sends the whole history.
    const pinned = await git(dir, ["update-ref", PUSH_TIP, sha], bare)
    if (pinned.code !== 0) throw new GitError(MISSING_OBJECTS)

    const base = await request.checkedBase()
    if (!isBranchName(base)) {
      throw new GitError("The base is not a branch name.")
    }
    await checkRemoteBranch(bare, request, sha)
    if (!(await hasChanges(bare, request.url, base, sha))) {
      throw new GitError(
        `The branch ${branch} has no commit ahead of ${base}. Commit your work first, then try again.`,
      )
    }
    // The remote ref as the last fetch left it: a fetch that moves it
    // later ends the use of the pushed commit for the count.
    const tracking = await git(
      folder,
      [
        "for-each-ref",
        "--format=%(refname)%09%(objectname)",
        `refs/remotes/origin/${branch}`,
      ],
      { signal },
    )
    await push(bare, request, sha)
    const commonDir = paths.out.split("\n")[1] ?? ""
    if (tracking.code === 0 && commonDir !== "") {
      // The pattern matches the refs below the name too, as the read of
      // the changes does (`refsOf`): only the exact ref counts.
      const exact = tracking.out
        .split("\n")
        .find((line) => line.startsWith(`refs/remotes/origin/${branch}\t`))
      pushedHeads.set(`${commonDir}\0${branch}`, {
        sha,
        remote: exact?.split("\t")[1] ?? null,
      })
      for (const listener of pushListeners) listener(commonDir)
    }
    return base
  })

  const tracked = await setUpstream(folder, branch, signal).catch(
    (error: unknown) => {
      if (!(error instanceof GitError) || signal?.aborted) throw error
      return false
    },
  )
  return { base, tracked }
}

async function setUpstream(
  folder: string,
  branch: string,
  signal?: AbortSignal,
) {
  // Only the config: a ref write fires `reference-transaction`, and a hook
  // added after the list call runs (`hooksOff`). A config write fires no
  // hook. A push by URL leaves no tracking ref, so `git status` says the
  // upstream is gone until the next fetch writes it.
  const remote = await git(
    folder,
    ["config", `branch.${branch}.remote`, "origin"],
    { signal },
  )
  if (remote.code !== 0) return false
  const merge = await git(
    folder,
    ["config", `branch.${branch}.merge`, `refs/heads/${branch}`],
    { signal },
  )
  return merge.code === 0
}

/** The git folders of a checkout, as absolute paths. */
export type GitFolders = {
  /** The top folder of the work tree. */
  top: string
  /** The git folder of this work tree: `.git`, or the folder that a linked worktree's `.git` file names. */
  gitDir: string
  /** The folder that each work tree of the repository shares: its config and hooks. */
  common: string
}

/**
 * The git folders of the checkout that holds `folder`, else null: outside a
 * checkout, in a bare repository, or when git does not run. The Claude
 * driver reads them once as it starts, before the agent can point a `.git`
 * file elsewhere (runner spec 5.9).
 */
export async function gitFolders(folder: string): Promise<GitFolders | null> {
  const done = await git(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--absolute-git-dir",
    "--git-common-dir",
  ]).catch(() => null)
  if (done === null || done.code !== 0) return null
  const [top, gitDir, common] = done.out.split("\n")
  if (!top || !gitDir || !common) return null
  return { top, gitDir, common }
}

/**
 * The values of each `include.path` and `includeIf.<condition>.path` of one
 * config file (`includes`), and of each `core.hooksPath` (`hooks`), as
 * written: git does not follow or expand them in this read. Both lists are
 * empty when the file does not exist or has none. `read` is false when git
 * fails on the file, as on a bad line: its values are then unknown. The
 * caller resolves `~/` and a relative path, and bounds the walk.
 */
export async function includePaths(
  file: string,
  limitMs = LOCAL_LIMIT_MS,
): Promise<{ includes: string[]; hooks: string[]; read: boolean }> {
  // From `/`: git looks for a repository in its cwd and the folders above
  // it first, and a bad `.git` file there fails the read.
  const done = await git(
    "/",
    [
      "config",
      "--file",
      file,
      "--null",
      "--get-regexp",
      String.raw`^(include(if\..*)?\.path|core\.hookspath)$`,
    ],
    {
      limitMs,
      // Only the file itself: git reads the global and system configs as
      // it starts, and an include there that it cannot open stops the read.
      env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    },
  ).catch(() => null)
  const includes: string[] = []
  const hooks: string[] = []
  if (done !== null && done.code > 1) return { includes, hooks, read: false }
  // Exit 1: no key matches. git 2.54.0 also exits 1, with only a warning,
  // for a file that it cannot open, so the caller checks that first.
  if (done === null || done.code !== 0) return { includes, hooks, read: true }
  // `--null` ends each entry with NUL, and puts a newline between the key
  // and its value. A key with no value has no newline. Git prints each key
  // in lower case. An empty `core.hooksPath` stays, so the caller can say
  // that it gets no rule.
  for (const entry of done.out.split("\0")) {
    const end = entry.indexOf("\n")
    if (end === -1) continue
    const value = entry.slice(end + 1)
    if (entry.slice(0, end) === "core.hookspath") hooks.push(value)
    else if (value !== "") includes.push(value)
  }
  return { includes, hooks, read: true }
}

/** The system git config files, and whether git named them itself. */
export type SystemConfig = { paths: string[]; named: boolean }

/**
 * The system git config file that git reads, as `git var GIT_CONFIG_SYSTEM`
 * prints it: "The path to the system configuration file, if one is
 * enabled" (git-var(1)). It follows `$GIT_CONFIG_SYSTEM` and the default
 * that git was built with. When git prints nothing (`GIT_CONFIG_NOSYSTEM`
 * is set, git is older than 2.42, or git does not run), it gives each
 * default path that git may be built with instead (`defaultSystemConfigs`).
 */
export async function systemConfig(folder: string): Promise<SystemConfig> {
  const done = await git(folder, ["var", "GIT_CONFIG_SYSTEM"]).catch(() => null)
  const path = done?.code === 0 ? done.out.split("\n")[0] : undefined
  if (path) return { paths: [path], named: true }
  return { paths: await defaultSystemConfigs(folder), named: false }
}

/**
 * Each path that git may be built to read as its system config:
 * - `/etc/gitconfig`.
 * - `<prefix>/etc/gitconfig`, with the prefix two folders above the first
 *   `git` of `trustedPath()`, the folders that the runner runs git from.
 *   The path is taken before any link: Homebrew's `/opt/homebrew/bin/git`
 *   reads `/opt/homebrew/etc/gitconfig`, while its real path is in the
 *   Cellar. This prefix only adds deny rules, so a wrong prefix cannot
 *   widen what a thread can write.
 * - `$(git --exec-path)/../../etc/gitconfig`, for a git built with a
 *   runtime prefix.
 */
async function defaultSystemConfigs(folder: string): Promise<string[]> {
  const paths = ["/etc/gitconfig"]
  const onPath = Bun.which("git", { PATH: trustedPath() })
  if (onPath !== null) {
    const prefix = dirname(dirname(onPath))
    paths.push(join(prefix, "etc", "gitconfig"))
  }
  const done = await git(folder, ["--exec-path"]).catch(() => null)
  const execPath = done?.code === 0 ? done.out.split("\n")[0] : undefined
  if (execPath) paths.push(join(execPath, "..", "..", "etc", "gitconfig"))
  return [...new Set(paths)]
}

/**
 * The `core.hooksPath` that git uses at a commit, as `hooksPath` reads it.
 * `path` is null when no config file sets it.
 */
export type HooksPath =
  | { read: true; path: string | null }
  | { read: false; why: string }

/**
 * The `core.hooksPath` of the checkout that holds `folder`, as git reads it
 * at a commit there: the last value of the system, global, repository and
 * worktree configs and of each file that they include (`--includes`), with
 * `~/` and `~user/` expanded as git expands them (`--type=path`). A relative
 * path stays relative. The `-c` values of `SAFE_CONFIG` come back with the
 * origin `command line:`, so the read skips each such entry: with no other
 * entry, no config file sets the key. It reads the runner's environment with
 * `env` over it, so without `env` a `HOME` or `GIT_CONFIG_GLOBAL` of the
 * owner's shell that differs from the runner's is not seen.
 *
 * It reports `read: false` when git does not run or fails, and for a value
 * that it cannot pin:
 * - a value that git cannot expand, such as `~user/` of an unknown user;
 * - `%(prefix)/`, which each git expands to its own prefix, while the
 *   owner's commit may run another git;
 * - an empty value, or output too long to keep whole.
 * An `:(optional)` value with nothing at its path comes back as written,
 * with its prefix: git runs the stock hooks until the path exists, and the
 * value from then on, so the caller denies it anyway.
 */
export async function hooksPath(
  folder: string,
  env?: NodeJS.ProcessEnv,
): Promise<HooksPath> {
  const read = (type: string[]) =>
    git(
      folder,
      [
        "config",
        "--includes",
        "--show-origin",
        "--null",
        ...type,
        "--get-all",
        "core.hooksPath",
      ],
      { env },
    ).catch(() => null)
  const [raw, typed] = await Promise.all([read([]), read(["--type=path"])])
  if (raw?.code !== 0) return { read: false, why: "git could not read it" }
  if (typed?.code !== 0) return { read: false, why: "git could not expand it" }
  if (raw.cut || typed.cut) return { read: false, why: "its output was cut" }
  const written = fileValues(raw.out)
  const expanded = fileValues(typed.out)
  const last = written.at(-1)
  if (last === undefined) return { read: true, path: null }
  if (last.replace(/^:\(optional\)/, "").startsWith("%(prefix)/")) {
    return { read: false, why: "each git expands %(prefix)/ in its own way" }
  }
  // git runs the stock hooks while an optional path is missing, and the
  // value once it exists. So the caller gets the value as written.
  if (expanded.length !== written.length && last.startsWith(":(optional)")) {
    return { read: true, path: last }
  }
  const path = expanded.at(-1) ?? ""
  if (path === "") return { read: false, why: "it is empty" }
  return { read: true, path }
}

/** The values of `--show-origin --null` output that a config file sets. */
function fileValues(out: string): string[] {
  const parts = out.split("\0")
  const values: string[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== "command line:") values.push(parts[i + 1] ?? "")
  }
  return values
}

/**
 * The submodule paths that the `.gitmodules` file at the top of a work tree
 * names (`submodule.<name>.path`), relative to the top, with each `.`, `..`
 * and empty part resolved. A path that is absolute, that leaves the work
 * tree, that is the top itself (`.`, `sub/..`), or that is in the top
 * `.git` (`.git/x`, also `.GIT/x`, as a Mac disk ignores case) goes to
 * `refused` as written, and so does a path that is not UTF-8. Both lists
 * are empty when the file is missing or git fails.
 */
export async function submodulePaths(
  top: string,
): Promise<{ paths: string[]; refused: string[] }> {
  const chunks: Uint8Array[] = []
  let size = 0
  const done = await git(
    top,
    [
      "config",
      "--file",
      join(top, ".gitmodules"),
      "--null",
      "--get-regexp",
      "^submodule\\..*\\.path$",
    ],
    {
      onStdout: (chunk) => {
        size += chunk.length
        if (size <= OUTPUT_TAIL_BYTES) chunks.push(chunk)
      },
    },
  ).catch(() => null)
  const paths: string[] = []
  const refused: string[] = []
  // A longer output is cut, as `gitOnce` cuts one, so it counts as a fail.
  if (done?.code !== 0 || size > OUTPUT_TAIL_BYTES) return { paths, refused }
  // A path on disk is bytes. Each value decodes on its own, and one that is
  // not UTF-8 goes to `refused`: decoded with loss, it would name another
  // folder. The key (`submodule.<name>.path`) only labels the entry, so a
  // name that is not UTF-8 keeps a good path.
  // `ignoreBOM` keeps a leading U+FEFF: dropped, the path would name
  // another folder.
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const loose = new TextDecoder("utf-8", { ignoreBOM: true })
  const bytes = Buffer.concat(chunks)
  for (let at = 0; at < bytes.length;) {
    const nul = bytes.indexOf(0, at)
    const raw = bytes.subarray(at, nul === -1 ? bytes.length : nul)
    at = nul === -1 ? bytes.length : nul + 1
    // Each entry is `key\nvalue`, or only `key` for a key with no value.
    const end = raw.indexOf(0x0a)
    if (end === -1 || end === raw.length - 1) continue
    let value: string
    try {
      value = strict.decode(raw.subarray(end + 1))
    } catch {
      refused.push(loose.decode(raw.subarray(end + 1)))
      continue
    }
    const parts: string[] = []
    for (const part of value.split("/")) {
      if (part === "" || part === ".") continue
      if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
        parts.pop()
      } else parts.push(part)
    }
    const first = parts[0]?.toLowerCase()
    const inside =
      !isAbsolute(value) &&
      first !== undefined &&
      first !== ".." &&
      first !== ".git"
    if (inside) paths.push(parts.join("/"))
    else refused.push(value)
  }
  return { paths, refused }
}
