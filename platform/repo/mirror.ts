// The mirror of a repository and the clone from it (M4 6.7, D12). The service
// keeps one bare repository for each repository that runs use, under the data
// folder. It fetches into it from GitHub, with a read token for that one
// repository in the env of that git process only, and gives the sandbox a
// bundle of the base commit. The
// service made the mirror, so its config and hooks are its own. The mirror is
// never checked out, and no git command of the service runs in a workspace.
//
// A fetch and a clone end at their signal: a cancel of the run, or a stop for
// a deploy, does not wait for them.

import { randomUUID } from "node:crypto"
import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"

import {
  ToolError,
  type ChangedFile,
  type FileChange,
  type Received,
  type ToolSandbox,
} from "../define"
import { GitHubError } from "../github/error"
import { SandboxError } from "../sandbox/types"
import { followOrKill, REPO } from "../tools/sandbox"
import { bundleLimits, checkBundle } from "./intake"
import {
  canList,
  parseSkill,
  skillLimits,
  skillsDir,
  type Skill,
} from "./skills"

// The origin of the clone in the sandbox. It does not exist, and the image is
// read-only there, so `git push` and `git fetch` fail.
const NO_ORIGIN = "/nonexistent/origin"

// Where a clone is made. A clone that was cut off leaves them, and the next
// clone replaces them.
const CLONE_DIR = "/work/.clone"
const BUNDLE = "/work/.clone.bundle"

// Made when a clone is in place. The agent owns /work/repo and can remove or
// replace its .git, so only this file tells that a clone was made.
const CLONED = "/work/.repo-cloned"

// No data supports these two limits. The second is the most that one command
// in a sandbox may take (M4 6.9).
const GIT_TIMEOUT_MS = 10 * 60_000
const CLONE_TIMEOUT_SEC = 600

/** What the clone prints when a repository is there. */
const KEPT = "kept"

/** Far more than the `.git/HEAD` of a repository holds. */
const HEAD_BYTES = 4096

/** The most of the output of a failed command that an error holds. */
const ERROR_CHARS = 500

/**
 * The caps of the patches of a card (the review of a pr.open card). The
 * patch of a file holds its whole text, so a file over `fileBytes`, old and
 * new text together, gets no patch, and the patches of one card stop at
 * `totalBytes`. The browser renders each line it gets, and the database row
 * holds all of them. No data supports the two values: a 256 KiB file is
 * about 6000 lines of code.
 */
export const changeLimits = {
  fileBytes: 256 * 1024,
  totalBytes: 2 * 1024 * 1024,
  /** The most paths in one `git diff`, far under the argument limit. */
  pathsPerDiff: 200,
} as const

// The largest file that `pr.open` sends. GitHub refuses a file over 100 MB.
// The service holds each file in memory to send it, and a pack can hold a
// file that is a thousand times larger than its bytes in the bundle.
const MAX_FILE_BYTES = 100 * 1024 * 1024

export type CloneRun = {
  agentId: string
  /** `owner/name` on GitHub. */
  repository: string
  runId: string
  /** The branch of the clone. */
  branch: string
  /** The commit of the first clone of the run. Null before that clone. */
  baseCommit: string | null
}

/** The base commit of a run, ready for its sandbox. */
export type Checkout = {
  baseCommit: string
  /**
   * Clones the base commit into `/work/repo` from a bundle, and returns true.
   * A repository that is there stays as it is, and the result is false.
   * Throws when the clone fails. No other clone may run in the sandbox at the
   * same time.
   */
  clone(sandbox: ToolSandbox, signal?: AbortSignal): Promise<boolean>
  /**
   * Fetches the base commit into the clone in `/work/repo` from a bundle,
   * under `ref`, the way the clone takes it. The work of the agent and its
   * branches stay as they are. Throws when the fetch fails.
   */
  fetch(sandbox: ToolSandbox, ref: string, signal?: AbortSignal): Promise<void>
}

/** The run and the call of one receive. */
export type ReceiveKey = {
  repository: string
  runId: string
  callId: string
  /** The base commit of the run. */
  base: string
  /**
   * The commit that the diff starts from, when it is not the base: the
   * pushed commit of the chat in the update mode of pr.open (interactive
   * session 5.8). The work must still descend from the base.
   */
  from?: string
}

/** The run whose clone takes one more ref of its repository (repo.fetch_ref). */
export type ExtraKey = {
  repository: string
  runId: string
  /** The base commit of the run. The clone holds it with its history. */
  base: string
}

/** One more ref of the repository of a run, in the mirror. */
export type ExtraRef = {
  /** The commit of the ref. */
  commit: string
  /**
   * Fetches the commits of the ref that the base does not hold into the
   * clone in `/work/repo`, under `to`. Nothing else in the clone changes.
   */
  fetch(sandbox: ToolSandbox, to: string, signal?: AbortSignal): Promise<void>
}

export type Mirrors = {
  /**
   * Puts the base commit of a run into the mirror of its repository. With no base
   * commit yet, that is the head of the default branch, which it fetches.
   */
  prepare(run: CloneRun, signal?: AbortSignal): Promise<Checkout>
  /**
   * Keeps the base commit of a run in the mirror under the ref of that run,
   * and fetches it when the mirror lost it. A run that copies the workspace
   * of another run calls it, because the sweeper removes the refs of that
   * other run with its workspace, and git then prunes the base commit.
   * With `pushedCommit`, it also keeps that imported commit under an import
   * ref of the run (interactive session 5.8). It throws when the mirror lost
   * that commit, because GitHub does not have it. With `extrasOf`, the run
   * also takes the extra refs of that run (`extra`), as its copied clone
   * holds their commits.
   */
  pin(
    run: CloneRun & {
      baseCommit: string
      pushedCommit?: string | null
      extrasOf?: string
    },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Fetches one more ref of the repository of a run from GitHub into the
   * mirror, under an extra ref of the run, for its clone (repo.fetch_ref).
   * `source` is a full ref name, such as `refs/heads/<branch>`. Throws a
   * ToolError when GitHub has no such ref, or when its commits after the
   * base are over the bundle limits.
   */
  extra(key: ExtraKey, source: string, signal?: AbortSignal): Promise<ExtraRef>
  /**
   * Fetches a bundle of the work of a run into the mirror, with a check of each
   * object, under a ref that only the service uses (M4 6.7 steps 2 and 3).
   * Throws a ToolError when the head does not descend from the base, when
   * it holds a commit of an extra ref of the run that the base does not
   * hold, or when the work changes a submodule.
   */
  receive(
    key: ReceiveKey,
    bundle: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Received>
  /**
   * The work of one commit that a receive of the run imported. Throws a
   * ToolError when the run imported no such commit, or when it does not
   * descend from the base.
   */
  imported(
    key: Omit<ReceiveKey, "callId">,
    commit: string,
    signal?: AbortSignal,
  ): Promise<Received>
  /**
   * The patch of each file of a work, with every line as context, for the
   * review of its card. A binary file and a file over the caps of
   * `changeLimits` get no patch. Reads only the mirror.
   */
  changes(
    repository: string,
    work: Received,
    signal?: AbortSignal,
  ): Promise<FileChange[]>
  /** The bytes of a blob in the mirror of a repository. */
  blob(
    repository: string,
    sha: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array>
  /**
   * Removes the refs of each run that `keep` does not return, in every
   * mirror: the base, the work of each call and each imported commit. `keep`
   * gets the ids of the runs that have refs in one mirror. It runs in the turn
   * of that mirror, so no prepare or receive adds a ref during it. Returns the
   * number of refs it removed.
   */
  forget(
    keep: (runIds: string[]) => Promise<ReadonlySet<string>>,
    signal?: AbortSignal,
  ): Promise<number>
  /**
   * Fetches the head of the default branch of a repository into its mirror,
   * under a ref that only the service uses, and returns its commit.
   */
  head(repository: string, signal?: AbortSignal): Promise<string>
  /**
   * The skills of a repository at a commit of its mirror (interactive
   * session spec 5.4), with the caps of `skillLimits`. A skill whose file or
   * front matter breaks a rule, or whose name is a built-in command of
   * `claude`, is not in the list. Throws when the mirror has no such commit.
   */
  skills(
    repository: string,
    commit: string,
    signal?: AbortSignal,
  ): Promise<Skill[]>
  /**
   * The bytes of files of a repository at a commit of its mirror, by their
   * paths from the root, in the order of `paths`: null when the commit has
   * no such file. The run profile is read with it (run profile spec 3.2),
   * never from a workspace. Throws when a path is a link, a folder or a
   * submodule, when a file is over `maxBytes`, and when the mirror has no
   * such commit.
   */
  files(
    repository: string,
    commit: string,
    paths: readonly string[],
    options: { maxBytes: number; signal?: AbortSignal },
  ): Promise<(Uint8Array | null)[]>
  /**
   * Whether a commit of the mirror has an entry at each path from the root,
   * in the order of `paths`. Any entry counts: a file, a link, a folder or a
   * submodule. It reads only the tree, with `git ls-tree`, and no bytes of a
   * file, so it never throws for what is at a path. The profile loader asks
   * it about the folder before the rename (tiller identifiers spec, section
   * 5.8).
   */
  exists(
    repository: string,
    commit: string,
    paths: readonly string[],
    options?: { signal?: AbortSignal },
  ): Promise<boolean[]>
}

export type MirrorOptions = {
  /** The folder of the mirrors, in the data folder. */
  dir: string
  /**
   * A read token for one repository (`owner/name`), made for this fetch. With
   * none, the fetch sends no credential.
   */
  token?: (repository: string, signal?: AbortSignal) => Promise<string>
  /**
   * Forgets a token that GitHub refused (a 401), so the next `token` call
   * makes a new one. GitHub can end a token before its hour, for example
   * after a revoke.
   */
  refused?: (repository: string, token: string) => void
  /** Where a repository is. Default: GitHub. A test gives a local one. */
  remoteUrl?: (repository: string) => string
  /** The time limit of one git command. */
  timeoutMs?: number
  /**
   * Where a git command that reads a bundle runs. "systemd" puts each one in
   * its own scope of the user manager, with a memory and a processor limit
   * (M4 6.7). It fails when the scope cannot start. Default: "none".
   */
  gitScope?: "systemd" | "none"
  /** The memory of a git command in its scope. Default: 1G. */
  gitMemory?: string
  /** The largest file of the work of a run. A test gives a small one. */
  maxFileBytes?: number
  /**
   * Called after a prepare fetched the head of the default branch for a new
   * run, with that commit. The service looks for a changed run profile
   * there (run profile spec 3.2). It must not throw, and the prepare does
   * not wait for its work.
   */
  onHead?: (repository: string, commit: string) => void
  log?: (message: string) => void
}

/** What one git process gets in its env to sign in, and what to hide. */
type Credential = {
  env: Record<string, string>
  secrets: string[]
}

// The token travels as a config value in the env, so it is in no argument and
// in no file. It goes to this URL only, and a redirect is not followed.
function credential(url: string, token: string): Credential {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64")
  return {
    env: {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: `http.${url}.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
      GIT_CONFIG_KEY_1: "http.followRedirects",
      GIT_CONFIG_VALUE_1: "false",
    },
    secrets: [token, basic],
  }
}

// One line, as the reason of a failed run keeps only the first.
function oneLine(text: string, secrets: string[] = []): string {
  let clean = text
  for (const secret of secrets) clean = clean.replaceAll(secret, "***")
  return clean
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ")
    .slice(-ERROR_CHARS)
}

/**
 * A file that `files` does not read: a link, a folder, a submodule, or a
 * file over its size limit. The message names the path and the reason.
 */
export class UnreadableFileError extends Error {
  override name = "UnreadableFileError"
}

/**
 * The mirror does not hold a commit, such as the base commit of an old run
 * after `forget` and git maintenance.
 */
export class MissingCommitError extends Error {
  constructor(repository: string, commit: string) {
    super(`The mirror of ${repository} has no commit ${commit}.`)
    this.name = "MissingCommitError"
  }
}

/**
 * The service can no longer read the repository: the GitHub App has no
 * installation on it, GitHub refused a new token too, or GitHub answered
 * that the repository does not exist. `head` throws it.
 */
export class LostRepositoryError extends Error {
  override name = "LostRepositoryError"
}

// About 2 000 entries of a tree listing.
const folderListBytes = 256 * 1024

/**
 * A git command that failed. `refused` is true when the server answered 401.
 * `silent` is true when it exited with 1 and printed nothing, as
 * `rev-parse --verify --quiet` does for a ref that does not exist.
 * `notFound` is true when the server answered that the repository does not
 * exist, as GitHub does for one that the token cannot see.
 */
class GitError extends Error {
  constructor(
    message: string,
    readonly refused: boolean,
    readonly silent = false,
    readonly notFound = false,
  ) {
    super(message)
    this.name = "GitError"
  }
}

// What git prints when the server refuses the credential: a 401 with no
// prompt to ask for another one.
const REFUSED =
  /Authentication failed|could not read (Username|Password)|returned error: 401/

// What git prints when the server has no such repository, or hides it.
const NOT_FOUND = /repository '[^']*' not found|returned error: 404/

/** The limits of the scope of one git command. */
type GitScope = { memory: string; cpuQuota: string }

type GitOptions = {
  timeoutMs: number
  signal?: AbortSignal
  signIn?: Credential
  scope?: GitScope
  /** What the command reads. With none, it reads nothing. */
  input?: string
  /**
   * The most bytes of output that the command may print. Past it, the
   * command is killed, and the result is the first `limitBytes` bytes.
   */
  limitBytes?: number
}

// The output of a command, up to its limit. Past the limit, it kills the
// command and says so.
async function readUpTo(
  stream: ReadableStream<Uint8Array>,
  limitBytes: number | undefined,
  kill: () => void,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  if (limitBytes === undefined) {
    return { bytes: await new Response(stream).bytes(), cut: false }
  }
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of stream) {
    parts.push(part)
    size += part.byteLength
    if (size > limitBytes) {
      kill()
      return { bytes: Buffer.concat(parts).subarray(0, limitBytes), cut: true }
    }
  }
  return { bytes: Buffer.concat(parts), cut: false }
}

// systemd-run starts the scope and then runs git in its own process, so the
// kill of the process group still reaches git. A system unit gives the
// service no XDG_RUNTIME_DIR, and systemd-run finds the user manager there.
// OOMPolicy=continue: by default systemd stops the whole scope when the
// kernel kills a process of it for memory, so git gets a SIGTERM and exits
// 143 with no message before it can say that its helper died of signal 9.
function inScope(scope: GitScope | undefined, command: string[]) {
  if (scope === undefined) return { command, env: {} }
  const runtime =
    process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`
  return {
    command: [
      "systemd-run",
      "--user",
      "--scope",
      "--quiet",
      "--collect",
      "-p",
      `MemoryMax=${scope.memory}`,
      "-p",
      "MemorySwapMax=0",
      "-p",
      "OOMPolicy=continue",
      "-p",
      `CPUQuota=${scope.cpuQuota}`,
      "--",
      ...command,
    ],
    env: { XDG_RUNTIME_DIR: runtime },
  }
}

async function runGit(
  args: string[],
  { timeoutMs, signal, signIn, scope, input, limitBytes }: GitOptions,
): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const scoped = inScope(scope, ["git", ...args])
  const child = Bun.spawn(scoped.command, {
    cwd: tmpdir(),
    // Nothing of the env of the service, and no config of the host.
    env: {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      ...scoped.env,
      ...signIn?.env,
    },
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
    // Its own process group, so a kill also ends the helpers that git
    // starts. They hold its pipes and its env.
    detached: true,
  })
  const kill = () => {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // Every process of the group has ended already.
    }
  }
  let late = false
  const timer = setTimeout(() => {
    late = true
    kill()
  }, timeoutMs)
  signal?.addEventListener("abort", kill, { once: true })
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readUpTo(child.stdout, limitBytes, kill),
      new Response(child.stderr).text(),
      child.exited,
    ])
    signal?.throwIfAborted()
    // The kill at the limit ends the command, and its output is enough.
    if (stdout.cut) return stdout.bytes
    // The first word that is no option and no value of `-c`.
    const command =
      args.find(
        (arg, index) => !arg.startsWith("-") && args[index - 1] !== "-c",
      ) ?? "git"
    if (late) {
      throw new Error(
        `git ${command} did not end within its time limit of ${timeoutMs / 1000} s.`,
      )
    }
    // In its scope, only the kernel kills git or a helper of git (such as
    // index-pack), when the scope goes over its memory.
    if (
      scope !== undefined &&
      (child.signalCode === "SIGKILL" || /died of signal 9\b/.test(stderr))
    ) {
      throw new GitError(
        `git ${command} was killed, most likely for memory over its limit of ${scope.memory}.`,
        false,
      )
    }
    if (exitCode !== 0) {
      throw new GitError(
        `git ${command} failed (${exitCode}): ${oneLine(stderr, signIn?.secrets)}`,
        REFUSED.test(stderr),
        exitCode === 1 && stderr.trim() === "",
        NOT_FOUND.test(stderr),
      )
    }
    return stdout.bytes
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", kill)
  }
}

/**
 * True when the sandbox holds a clone, as the clone keeps it: one that the
 * clone made, whatever the agent did to it since.
 */
export async function hasClone(sandbox: ToolSandbox): Promise<boolean> {
  // The agent can write the files, so the service takes only a little of them.
  // A clone of an older service has no marker, but has its .git/HEAD.
  for (const path of [CLONED, `${REPO}/.git/HEAD`]) {
    try {
      if ((await sandbox.readFile(path, HEAD_BYTES)) !== undefined) return true
    } catch (error) {
      if (error instanceof SandboxError && error.code === "too_large") {
        return true
      }
      throw error
    }
  }
  return false
}

async function cloneBundle(
  sandbox: ToolSandbox,
  from: { bundle: Uint8Array; ref: string; branch: string; commit: string },
  signal: AbortSignal | undefined,
): Promise<boolean> {
  signal?.throwIfAborted()
  const callId = `clone-${randomUUID()}`
  await sandbox.writeFile(BUNDLE, from.bundle)
  await sandbox.exec(
    callId,
    [
      "set -e",
      `trap 'rm -rf ${CLONE_DIR} ${BUNDLE}' EXIT`,
      // It can hold the work of the agent.
      `if [ -e ${REPO} ]; then : > ${CLONED}; echo ${KEPT}; exit 0; fi`,
      `rm -rf ${CLONE_DIR}`,
      `git init --quiet ${CLONE_DIR}`,
      `cd ${CLONE_DIR}`,
      `git fetch --quiet --no-tags ${BUNDLE} '${from.ref}'`,
      `git checkout --quiet -B '${from.branch}' ${from.commit}`,
      `git remote add origin ${NO_ORIGIN}`,
      // The last step is one rename, so a repository that is there is a
      // complete clone.
      `mv ${CLONE_DIR} ${REPO}`,
      `: > ${CLONED}`,
    ].join("\n"),
    { timeoutSeconds: CLONE_TIMEOUT_SEC },
  )
  const status = await followOrKill(sandbox, callId, CLONE_TIMEOUT_SEC, {
    signal,
  })
  if (status.state === "ended" && status.exitCode === 0) {
    return status.output.trim() !== KEPT
  }
  const how =
    status.state === "ended" ? `exit code ${status.exitCode}` : "it was lost"
  throw new Error(
    `The clone of the repository in the sandbox failed (${how}): ${oneLine(status.output)}`,
  )
}

// A new base commit for a clone that is there (interactive session 5.8):
// the commit goes under `to`, and nothing else in the clone changes.
async function fetchBundle(
  sandbox: ToolSandbox,
  from: { bundle: Uint8Array; ref: string; to: string; what: string },
  signal: AbortSignal | undefined,
): Promise<void> {
  signal?.throwIfAborted()
  const callId = `base-${randomUUID()}`
  // A path per call: two fetches at once must not share one bundle file.
  const bundlePath = `/work/.${callId}.bundle`
  await sandbox.writeFile(bundlePath, from.bundle)
  await sandbox.exec(
    callId,
    [
      "set -e",
      `trap 'rm -f ${bundlePath}' EXIT`,
      `cd ${REPO}`,
      `git fetch --quiet --no-tags ${bundlePath} '+${from.ref}:${from.to}'`,
    ].join("\n"),
    { timeoutSeconds: CLONE_TIMEOUT_SEC },
  )
  const status = await followOrKill(sandbox, callId, CLONE_TIMEOUT_SEC, {
    signal,
  })
  if (status.state === "ended" && status.exitCode === 0) return
  const how =
    status.state === "ended" ? `exit code ${status.exitCode}` : "it was lost"
  throw new Error(
    `The fetch of ${from.what} into the sandbox failed (${how}): ${oneLine(status.output)}`,
  )
}

// The result of the work, or the reason of the signal when that comes first.
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return work
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop))
  })
}

// The folder of the mirror of `owner/name`. GitHub names are not
// case-sensitive, so one repository has one mirror. A name of dots alone
// would leave the folder of the mirrors.
function mirrorPath(dir: string, repository: string): string {
  const [owner = "", name = ""] = repository.toLowerCase().split("/")
  const part = /^(?!\.+$)[\w.-]+$/
  if (
    !part.test(owner) ||
    !part.test(name) ||
    repository.split("/").length !== 2
  ) {
    throw new Error(`"${repository}" is not a repository name (owner/name).`)
  }
  return resolve(dir, owner, `${name}.git`)
}

// A git failure after the fetch, such as a kill for memory, reaches the
// model with its reason, so it can make the change smaller.
function readFailed(error: unknown): never {
  if (error instanceof GitError) {
    throw new ToolError(
      `The service could not read the commits of the workspace: ${error.message}`,
    )
  }
  throw error
}

// The ref of the work of one call. A later call of the run gets its own.
const callRef = ({ runId, callId }: ReceiveKey) =>
  `refs/calls/${runId}/${callId}`

// The ref of each commit that the run imported. The approval names a
// commit, and this ref keeps it in the mirror whatever a later call does.
const importRef = (runId: string, commit: string) =>
  `refs/imports/${runId}/${commit}`

// The prefix of the extra refs of a run (repo.fetch_ref). The nth fetch of
// the run gets `<prefix><n>`.
const extraPrefix = (runId: string) => `refs/extra/${runId}/`

// What git prints when the remote has no such ref.
const NO_REMOTE_REF = /couldn't find remote ref/i

export function createMirrors(options: MirrorOptions): Mirrors {
  const {
    dir,
    token,
    refused,
    remoteUrl = (repository) => `https://github.com/${repository}.git`,
    timeoutMs = GIT_TIMEOUT_MS,
    gitScope = "none",
    gitMemory = bundleLimits.gitMemory,
    maxFileBytes = MAX_FILE_BYTES,
    onHead,
    log = () => undefined,
  } = options
  const scope: GitScope | undefined =
    gitScope === "systemd"
      ? { memory: gitMemory, cpuQuota: bundleLimits.gitCpuQuota }
      : undefined

  // One git work at a time in each mirror: two runs on one repository can
  // start together, and git fails on the lock of the other one.
  const turns = new Map<string, Promise<unknown>>()
  function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (turns.get(key) ?? Promise.resolve()).then(work)
    turns.set(
      key,
      next.catch(() => undefined),
    )
    return next
  }

  // Makes the mirror of a repository. Safe on a mirror that exists. With no
  // template it has no hooks.
  async function made(mirror: string, signal: AbortSignal | undefined) {
    await mkdir(dirname(mirror), { recursive: true, mode: 0o700 })
    await runGit(["init", "--bare", "--quiet", "--template=", mirror], {
      timeoutMs,
      signal,
    })
  }

  // One fetch of `source` into `ref` of the mirror, and once more with a new
  // token when GitHub refused the token, which the provider can have kept.
  async function fetchInto(
    repository: string,
    source: string,
    ref: string,
    signal: AbortSignal | undefined,
    again = true,
  ): Promise<void> {
    const url = remoteUrl(repository)
    const secret = await token?.(repository, signal)
    try {
      await runGit(
        [
          `--git-dir=${mirrorPath(dir, repository)}`,
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          // The maintenance runs after the fetch, with no token in its env.
          "--no-auto-maintenance",
          url,
          `+${source}:${ref}`,
        ],
        {
          timeoutMs,
          signal,
          ...(secret === undefined ? {} : { signIn: credential(url, secret) }),
        },
      )
    } catch (error) {
      if (
        secret === undefined ||
        refused === undefined ||
        !(error instanceof GitError && error.refused)
      ) {
        throw error
      }
      refused(repository, secret)
      if (!again) throw error
      await fetchInto(repository, source, ref, signal, false)
    }
  }

  // Puts the base commit of the run into the mirror under the ref of the run,
  // and returns that ref with a git of the mirror.
  async function place(run: CloneRun, signal: AbortSignal | undefined) {
    // A stop can come while the run waits for its turn.
    signal?.throwIfAborted()
    const mirror = mirrorPath(dir, run.repository)
    // The ref keeps the commit in the mirror, and a bundle needs a ref.
    const ref = `refs/runs/${run.runId}`
    const inMirror = (args: string[]) =>
      runGit([`--git-dir=${mirror}`, ...args], { timeoutMs, signal })
    const has = (commit: string) =>
      inMirror(["cat-file", "-e", `${commit}^{commit}`]).then(
        () => true,
        () => false,
      )

    const fetchRef = (source: string) =>
      fetchInto(run.repository, source, ref, signal)
    await made(mirror, signal)
    const { baseCommit } = run
    if (baseCommit === null || !(await has(baseCommit))) {
      await fetchRef("HEAD")
      // A force-push or a lost mirror: the base commit is no longer on the
      // default branch. GitHub can still give it by its id.
      if (baseCommit !== null && !(await has(baseCommit))) {
        try {
          await fetchRef(baseCommit)
        } catch (error) {
          throw new Error(
            `The base commit ${baseCommit} of the run is not on ${run.repository} any more, so its workspace cannot be made again: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          )
        }
      }
      await inMirror(["maintenance", "run", "--auto", "--quiet"]).catch(
        (error: Error) => log(`The care of a mirror failed: ${error.message}`),
      )
    }
    // The commit of the first clone, also when the default branch moved.
    if (baseCommit !== null) await inMirror(["update-ref", ref, baseCommit])
    return { ref, inMirror }
  }

  async function prepare(
    run: CloneRun,
    signal: AbortSignal | undefined,
  ): Promise<Checkout> {
    const { ref, inMirror } = await place(run, signal)
    const commit = new TextDecoder()
      .decode(await inMirror(["rev-parse", "--verify", `${ref}^{commit}`]))
      .trim()
    const bundle = await inMirror(["bundle", "create", "--quiet", "-", ref])
    if (run.baseCommit === null) onHead?.(run.repository, commit)
    return {
      baseCommit: commit,
      clone: (sandbox, stop) =>
        cloneBundle(sandbox, { bundle, ref, branch: run.branch, commit }, stop),
      fetch: (sandbox, to, stop) =>
        fetchBundle(
          sandbox,
          { bundle, ref, to, what: "the new base commit" },
          stop,
        ),
    }
  }

  // A git command of the intake or of step 3. The bundle came from the
  // sandbox, so it runs in its scope, with one thread.
  const inMirrorOf =
    (repository: string, signal: AbortSignal | undefined) =>
    (args: string[], input?: string) =>
      runGit(
        [
          `--git-dir=${mirrorPath(dir, repository)}`,
          "-c",
          "pack.threads=1",
          ...args,
        ],
        { timeoutMs, signal, scope, ...(input === undefined ? {} : { input }) },
      )

  async function receive(
    key: ReceiveKey,
    bundle: Uint8Array,
    signal: AbortSignal | undefined,
  ): Promise<Received> {
    signal?.throwIfAborted()
    checkBundle(bundle)
    const git = inMirrorOf(key.repository, signal)
    // git reads a bundle from a file only. The name is new for each call.
    const file = resolve(tmpdir(), `tiller-bundle-${randomUUID()}.bundle`)
    await writeFile(file, bundle, { mode: 0o600 })
    try {
      await git([
        "-c",
        "transfer.fsckObjects=true",
        "-c",
        "fetch.fsckObjects=true",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "--no-auto-maintenance",
        file,
        `+HEAD:${callRef(key)}`,
      ])
    } catch (error) {
      throw new ToolError(
        `The service could not take the commits of the workspace: ${(error as Error).message}`,
      )
    } finally {
      await rm(file, { force: true })
    }
    try {
      const head = (
        await text(git, ["rev-parse", "--verify", `${callRef(key)}^{commit}`])
      ).trim()
      const work = await read(key, head, signal)
      await git(["update-ref", importRef(key.runId, head), head])
      return work
    } catch (error) {
      return readFailed(error)
    }
  }

  // Step 3: what the service itself sees in the mirror. Nothing here runs in
  // the workspace.
  async function read(
    key: Omit<ReceiveKey, "callId">,
    head: string,
    signal: AbortSignal | undefined,
  ): Promise<Received> {
    const git = inMirrorOf(key.repository, signal)
    const textOf = (args: string[], input?: string) => text(git, args, input)
    const { base } = key
    const from = key.from ?? base
    const descends = await git([
      "merge-base",
      "--is-ancestor",
      base,
      head,
    ]).then(
      () => true,
      // Only an exit of 1 with no output means "no". A scope that does not
      // start or a kill for memory keeps its own message.
      (error: unknown) => {
        if (error instanceof GitError && error.silent) return false
        throw error
      },
    )
    if (!descends) {
      throw new ToolError(
        `The commit ${head} of the workspace does not descend from the base commit ${base} of the clone. Make the branch from the clone of the run, and try again.`,
      )
    }
    await refuseExtras(git, key, head)
    const [baseTree, headTree] = (
      await textOf(["rev-parse", `${from}^{tree}`, `${head}^{tree}`])
    )
      .trim()
      .split("\n")
    const files = parseRaw(
      await textOf([
        "diff",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        from,
        head,
      ]),
    )
    // Before the card, so the owner never approves work that cannot be sent.
    // Git prints one size for each id, in the order of the ids.
    const changed = files.filter((file) => file.blob !== null)
    const sizes = (
      await textOf(
        ["cat-file", "--batch-check=%(objectsize)"],
        changed.map((file) => `${file.blob}\n`).join(""),
      )
    )
      .trim()
      .split("\n")
    for (const [index, file] of changed.entries()) {
      const size = Number(sizes[index])
      if (!(size <= maxFileBytes)) {
        throw new ToolError(
          `The file ${file.path} of the work has ${size} bytes, and pr.open sends no file over ${maxFileBytes} bytes. Take it out of the commits, and try again.`,
        )
      }
    }
    const lines = parseNumstat(
      await textOf(["diff", "--numstat", "-z", "--no-renames", from, head]),
    )
    for (const file of files) {
      const counted = lines.get(file.path)
      file.added = counted?.added ?? null
      file.removed = counted?.removed ?? null
    }
    return {
      base: from,
      head,
      baseTree: baseTree ?? "",
      headTree: headTree ?? "",
      files,
    }
  }

  // A commit that repo.fetch_ref brought in is the work of another branch,
  // which the owner did not ask this run to send. A card lists its files,
  // but a repository that opens pull requests with no card would land it
  // unseen. A commit on the base, or on the pushed commit of the chat, is
  // not new work. A common ancestor of the head and an extra ref that is on
  // neither of them means that the head holds a commit of that ref.
  async function refuseExtras(
    git: ReturnType<typeof inMirrorOf>,
    key: Omit<ReceiveKey, "callId">,
    head: string,
  ): Promise<void> {
    const extras = (
      await text(git, [
        "for-each-ref",
        "--format=%(objectname)",
        extraPrefix(key.runId),
      ])
    )
      .split("\n")
      .filter((line) => line !== "")
    const known = [key.base, ...(key.from === undefined ? [] : [key.from])]
    const ancestor = (commit: string, of: string) =>
      git(["merge-base", "--is-ancestor", commit, of]).then(
        () => true,
        (error: unknown) => {
          if (error instanceof GitError && error.silent) return false
          throw error
        },
      )
    for (const extra of new Set(extras)) {
      // No common ancestor ends with 1 and prints nothing.
      const shared = await text(git, ["merge-base", "--all", head, extra]).then(
        (output) => output.split("\n").filter((line) => line !== ""),
        (error: unknown) => {
          if (error instanceof GitError && error.silent) return []
          throw error
        },
      )
      for (const commit of shared) {
        let reviewed = false
        for (const of of known) {
          if (await ancestor(commit, of)) {
            reviewed = true
            break
          }
        }
        if (!reviewed) {
          throw new ToolError(
            `The commit ${head} of the workspace holds the commit ${commit}, which came from another branch or pull request with repo.fetch_ref and is not on the base commit ${key.base}. pr.open sends only the work of this run. Take the commits of the other branch out of your branch (for example, rebase your own commits onto the base commit), and try again.`,
          )
        }
      }
    }
  }

  // One more ref of the repository of a run, under the next extra ref of
  // the run. The bundle holds the commits after the base only: the clone
  // holds the base with its history.
  async function extra(
    key: ExtraKey,
    source: string,
    signal: AbortSignal | undefined,
  ): Promise<ExtraRef> {
    signal?.throwIfAborted()
    const mirror = mirrorPath(dir, key.repository)
    const inMirror = (args: string[], limitBytes?: number) =>
      runGit([`--git-dir=${mirror}`, ...args], {
        timeoutMs,
        signal,
        limitBytes,
      })
    const textOf = (args: string[]) => text((a) => inMirror(a), args)
    await made(mirror, signal)
    const count = (
      await textOf([
        "for-each-ref",
        "--format=%(refname)",
        extraPrefix(key.runId),
      ])
    )
      .split("\n")
      .filter((line) => line !== "").length
    const ref = `${extraPrefix(key.runId)}${count + 1}`
    try {
      await fetchInto(key.repository, source, ref, signal)
    } catch (error) {
      if (error instanceof GitError && NO_REMOTE_REF.test(error.message)) {
        throw new ToolError(`${key.repository} has no ${source}.`)
      }
      throw error
    }
    try {
      return await bundled(ref)
    } catch (error) {
      // A refused ref leaves no ref and no objects pinned in the mirror.
      await inMirror(["update-ref", "-d", ref]).catch(() => undefined)
      throw error
    }

    // Declared below the return: a function declaration is hoisted.
    async function bundled(ref: string): Promise<ExtraRef> {
      const commit = (
        await textOf(["rev-parse", "--verify", `${ref}^{commit}`])
      ).trim()
      // A ref on the base, such as an old branch: the bundle holds only its
      // commit, after its parents, which the clone holds.
      const onBase = await inMirror([
        "merge-base",
        "--is-ancestor",
        commit,
        key.base,
      ]).then(
        () => true,
        (error: unknown) => {
          if (error instanceof GitError && error.silent) return false
          throw error
        },
      )
      const parents = onBase
        ? (await textOf(["rev-parse", `${commit}^@`]))
            .split("\n")
            .filter((line) => line !== "")
        : [key.base]
      const excluded = parents.map((parent) => `^${parent}`)
      // The limits of the intake of pr.open, before git packs the bundle.
      const objects = Number(
        (
          await textOf(["rev-list", "--count", "--objects", ref, ...excluded])
        ).trim(),
      )
      if (!(objects <= bundleLimits.maxObjects)) {
        throw new ToolError(
          `${source} has ${objects} objects after the base commit of this run, over the limit of ${bundleLimits.maxObjects}. The service did not fetch it.`,
        )
      }
      // Read at most one byte over the limit, so a branch of large files
      // never fills the memory of the service.
      const bundle = await inMirror(
        ["bundle", "create", "--quiet", "-", ref, ...excluded],
        bundleLimits.maxBytes + 1,
      )
      if (bundle.byteLength > bundleLimits.maxBytes) {
        throw new ToolError(
          `${source} has more than ${bundleLimits.maxBytes} bytes after the base commit of this run, over the limit. The service did not fetch it.`,
        )
      }
      return {
        commit,
        fetch: (sandbox, to, stop) =>
          fetchBundle(sandbox, { bundle, ref, to, what: source }, stop),
      }
    }
  }

  // The patches of a card. The caps come before the diff, from the sizes of
  // the old and the new blob, so git never prints a file over them.
  async function changes(
    repository: string,
    work: Received,
    signal: AbortSignal | undefined,
  ): Promise<FileChange[]> {
    const git = inMirrorOf(repository, signal)
    const textOf = (args: string[], input?: string) => text(git, args, input)
    const blobs = parseBlobs(
      await textOf([
        "diff",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        work.base,
        work.head,
      ]),
    )
    const ids = [...new Set([...blobs.values()].flat())]
    const sizes = new Map<string, number>()
    if (ids.length > 0) {
      const printed = (
        await textOf(
          ["cat-file", "--batch-check=%(objectname) %(objectsize)"],
          ids.map((id) => `${id}\n`).join(""),
        )
      )
        .trim()
        .split("\n")
      for (const line of printed) {
        const [id, size] = line.split(" ")
        if (id !== undefined && size !== undefined) {
          sizes.set(id, Number(size))
        }
      }
    }
    let total = 0
    const result: FileChange[] = work.files.map((file) => {
      const base = {
        path: file.path,
        status: file.status,
        added: file.added,
        removed: file.removed,
      }
      if (file.added === null) {
        return { ...base, patch: null, omitted: "binary" as const }
      }
      const bytes = (blobs.get(file.path) ?? []).reduce(
        (sum, id) => sum + (sizes.get(id) ?? Infinity),
        0,
      )
      if (
        bytes > changeLimits.fileBytes ||
        total + bytes > changeLimits.totalBytes
      ) {
        return { ...base, patch: null, omitted: "large" as const }
      }
      total += bytes
      // Filled in below.
      return { ...base, patch: "", omitted: null }
    })
    const shown = result.filter((file) => file.patch !== null)
    for (
      let start = 0;
      start < shown.length;
      start += changeLimits.pathsPerDiff
    ) {
      const part = shown.slice(start, start + changeLimits.pathsPerDiff)
      const output = await textOf([
        "--literal-pathspecs",
        // A path with a byte over 0x7f stays as it is in the head line.
        "-c",
        "core.quotePath=false",
        "diff",
        "--patch",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        // More lines of context than a file under the cap can hold.
        `--unified=${changeLimits.fileBytes}`,
        work.base,
        work.head,
        "--",
        ...part.map((file) => file.path),
      ])
      const blocks = patchBlocks(output)
      // git prints the files in the order of the raw diff, which is the
      // order of the list.
      if (blocks.length !== part.length) {
        throw new Error(
          `git diff printed ${blocks.length} files for ${part.length} paths.`,
        )
      }
      for (const [index, file] of part.entries()) {
        const block = blocks[index] ?? { header: "", binary: false, patch: "" }
        if (!headerNames(block.header, file.path)) {
          throw new Error(
            `git diff printed "${block.header}" in the place of ${file.path}.`,
          )
        }
        if (block.binary) {
          file.patch = null
          file.omitted = "binary"
        } else {
          file.patch = block.patch
        }
      }
    }
    return result
  }

  async function imported(
    key: Omit<ReceiveKey, "callId">,
    commit: string,
    signal: AbortSignal | undefined,
  ): Promise<Received> {
    const git = inMirrorOf(key.repository, signal)
    // Only a ref that does not exist means "not imported". Any other
    // failure, such as a scope that does not start, keeps its own message.
    const there =
      /^[0-9a-f]{40}$/.test(commit) &&
      (await git([
        "rev-parse",
        "--verify",
        "--quiet",
        `${importRef(key.runId, commit)}^{commit}`,
      ]).then(
        () => true,
        (error: unknown) => {
          if (error instanceof GitError && error.silent) return false
          throw error
        },
      ))
    if (!there) {
      throw new ToolError(
        `The service imported no commit ${commit} for this run, so it opened no pull request. Call pr.open again so the owner can review the current commit.`,
      )
    }
    return read(key, commit, signal).catch(readFailed)
  }

  async function blob(
    repository: string,
    sha: string,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array> {
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new Error(`"${sha}" is not a blob id.`)
    }
    const git = inMirrorOf(repository, signal)
    const size = Number((await text(git, ["cat-file", "-s", sha])).trim())
    // The check before the card covers the files of the work. This one also
    // covers a blob that an approved call names in some other way.
    if (!(size <= maxFileBytes)) {
      throw new ToolError(
        `A file of the work has ${size} bytes, and pr.open sends no file over ${maxFileBytes} bytes. Take it out of the commits, and try again.`,
      )
    }
    return git(["cat-file", "blob", sha])
  }

  // The head of the default branch, as the last `head` fetched it. No run
  // owns it, so `forget` keeps it.
  const headRef = "refs/service/head"

  async function head(
    repository: string,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    signal?.throwIfAborted()
    const mirror = mirrorPath(dir, repository)
    await made(mirror, signal)
    await fetchInto(repository, "HEAD", headRef, signal).catch(
      (error: unknown) => {
        if (
          (error instanceof GitHubError && error.status === 404) ||
          (error instanceof GitError && (error.refused || error.notFound))
        ) {
          throw new LostRepositoryError(
            `The service can no longer read ${repository}: ${error.message}`,
          )
        }
        throw error
      },
    )
    return (
      await text(
        (args) =>
          runGit([`--git-dir=${mirror}`, ...args], { timeoutMs, signal }),
        ["rev-parse", "--verify", `${headRef}^{commit}`],
      )
    ).trim()
  }

  async function skills(
    repository: string,
    commit: string,
    signal: AbortSignal | undefined,
  ): Promise<Skill[]> {
    signal?.throwIfAborted()
    if (!/^[0-9a-f]{40}$/.test(commit)) {
      throw new Error(`"${commit}" is not a commit id.`)
    }
    const mirror = mirrorPath(dir, repository)
    // Literal paths: a folder name is never a pattern.
    const git = (args: string[], options: Partial<GitOptions> = {}) =>
      runGit([`--git-dir=${mirror}`, "--literal-pathspecs", ...args], {
        timeoutMs,
        signal,
        ...options,
      })
    // `cat-file -e <id>` ends with 1 and prints nothing for a missing
    // object. With `^{commit}` it ends with 128 and a message, so the type
    // is a second check. Every other failure, such as a time limit, can pass.
    await git(["cat-file", "-e", commit]).catch((error: unknown) => {
      if (error instanceof GitError && error.silent) {
        throw new MissingCommitError(repository, commit)
      }
      throw error
    })
    const type = new TextDecoder()
      .decode(await git(["cat-file", "-t", commit]))
      .trim()
    if (type !== "commit") {
      throw new Error(`${commit} is a ${type}, not a commit.`)
    }
    // No folder of skills, or a file or a link in its place: no skills.
    const [dirEntry] = treeEntries(
      await git(["ls-tree", "-z", commit, "--", skillsDir]),
    )
    if (dirEntry?.type !== "tree") return []
    // A hostile repository can hold a great many folders. The list needs
    // only the first ones, so the read stops after a fixed number of bytes.
    // A folder with no SKILL.md is not a skill, so more folders than skills
    // are read.
    const folders = treeEntries(
      await git(["ls-tree", "-z", dirEntry.oid], {
        limitBytes: folderListBytes,
      }),
    )
      .filter((entry) => entry.type === "tree" && canList(entry.name))
      .slice(0, skillLimits.count * 10)
      .map((entry) => entry.name)
    if (folders.length === 0) return []
    // The file of each folder, with its mode and its size. A link is not a
    // file of the repository, so it is left out.
    const files = treeEntries(
      await git([
        "ls-tree",
        "-z",
        "-l",
        commit,
        "--",
        ...folders.map((folder) => `${skillsDir}/${folder}/SKILL.md`),
      ]),
    )
      .filter(
        (entry) =>
          (entry.mode === "100644" || entry.mode === "100755") &&
          entry.size !== null &&
          entry.size <= skillLimits.fileBytes,
      )
      .slice(0, skillLimits.count)
    if (files.length === 0) return []
    const blobs = await git(["cat-file", "--batch"], {
      input: files.map((file) => `${file.oid}\n`).join(""),
    })
    const found: Skill[] = []
    let at = 0
    for (const file of files) {
      // Each blob is "<oid> blob <size>\n<bytes>\n".
      const end = blobs.indexOf(10, at)
      const [, type, size] = new TextDecoder()
        .decode(blobs.subarray(at, end))
        .split(" ")
      const length = Number(size)
      if (type !== "blob" || !Number.isSafeInteger(length)) {
        throw new Error(`git cat-file gave no blob for ${file.oid}.`)
      }
      const body = blobs.subarray(end + 1, end + 1 + length)
      at = end + 1 + length + 1
      const folder = file.name.split("/")[2] ?? ""
      const skill = parseSkill(folder, body)
      if (skill !== null) found.push(skill)
    }
    return found
  }

  async function files(
    repository: string,
    commit: string,
    paths: readonly string[],
    maxBytes: number,
    signal: AbortSignal | undefined,
  ): Promise<(Uint8Array | null)[]> {
    signal?.throwIfAborted()
    if (!/^[0-9a-f]{40}$/.test(commit)) {
      throw new Error(`"${commit}" is not a commit id.`)
    }
    if (paths.length === 0) return []
    const mirror = mirrorPath(dir, repository)
    // Literal paths: a file name is never a pattern.
    const git = (args: string[], options: Partial<GitOptions> = {}) =>
      runGit([`--git-dir=${mirror}`, "--literal-pathspecs", ...args], {
        timeoutMs,
        signal,
        ...options,
      })
    // As in `skills`: a missing object ends with 1 and prints nothing.
    await git(["cat-file", "-e", commit]).catch((error: unknown) => {
      if (error instanceof GitError && error.silent) {
        throw new MissingCommitError(repository, commit)
      }
      throw error
    })
    const entries = new Map(
      treeEntries(
        await git(["ls-tree", "-z", "-l", commit, "--", ...paths]),
      ).map((entry) => [entry.name, entry]),
    )
    const found: (Uint8Array | null)[] = []
    for (const path of paths) {
      const entry = entries.get(path)
      if (entry === undefined) {
        found.push(null)
        continue
      }
      // A link would read as the text of its target, and the builder would
      // not follow it the same way.
      if (entry.mode !== "100644" && entry.mode !== "100755") {
        throw new UnreadableFileError(`${path} is not a plain file.`)
      }
      if (entry.size === null || entry.size > maxBytes) {
        throw new UnreadableFileError(
          `${path} has ${entry.size ?? "?"} bytes. The service reads at most ${maxBytes}.`,
        )
      }
      found.push(await git(["cat-file", "blob", entry.oid]))
    }
    return found
  }

  async function exists(
    repository: string,
    commit: string,
    paths: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<boolean[]> {
    signal?.throwIfAborted()
    if (!/^[0-9a-f]{40}$/.test(commit)) {
      throw new Error(`"${commit}" is not a commit id.`)
    }
    if (paths.length === 0) return []
    // Literal paths, as in `files`. No `-r`: a folder lists as one entry.
    const names = new Set(
      treeEntries(
        await runGit(
          [
            `--git-dir=${mirrorPath(dir, repository)}`,
            "--literal-pathspecs",
            "ls-tree",
            "-z",
            commit,
            "--",
            ...paths,
          ],
          { timeoutMs, signal },
        ),
      ).map((entry) => entry.name),
    )
    return paths.map((path) => names.has(path))
  }

  // The refs of a run, by kind. The run id is the third part of each name.
  const runRefs = ["refs/runs/", "refs/calls/", "refs/imports/", "refs/extra/"]

  async function forgetIn(
    mirror: string,
    keep: (runIds: string[]) => Promise<ReadonlySet<string>>,
    signal: AbortSignal | undefined,
  ): Promise<number> {
    const inMirror = (args: string[], input?: string) =>
      runGit([`--git-dir=${mirror}`, ...args], {
        timeoutMs,
        signal,
        ...(input === undefined ? {} : { input }),
      })
    const listed = new TextDecoder().decode(
      await inMirror(["for-each-ref", "--format=%(refname)", ...runRefs]),
    )
    const byRun = new Map<string, string[]>()
    for (const ref of listed.split("\n")) {
      const runId = ref.split("/")[2]
      if (runId === undefined || runId === "") continue
      byRun.set(runId, [...(byRun.get(runId) ?? []), ref])
    }
    if (byRun.size === 0) return 0
    const kept = await keep([...byRun.keys()])
    const gone = [...byRun]
      .filter(([runId]) => !kept.has(runId))
      .flatMap(([, refs]) => refs)
    if (gone.length === 0) return 0
    // One transaction: each ref goes, or none does.
    await inMirror(
      ["update-ref", "--stdin"],
      gone.map((ref) => `delete ${ref}\n`).join(""),
    )
    // The commits of the refs are now unreachable. The care of git prunes them
    // when they are old enough.
    await inMirror(["maintenance", "run", "--auto", "--quiet"]).catch(
      (error: Error) => log(`The care of a mirror failed: ${error.message}`),
    )
    return gone.length
  }

  // Each `<owner>/<name>.git` folder under the folder of the mirrors.
  async function mirrorFolders(): Promise<string[]> {
    const owners = await readdir(dir, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return []
        throw error
      },
    )
    const found: string[] = []
    for (const owner of owners) {
      if (!owner.isDirectory()) continue
      for (const name of await readdir(resolve(dir, owner.name), {
        withFileTypes: true,
      })) {
        if (name.isDirectory() && name.name.endsWith(".git")) {
          found.push(resolve(dir, owner.name, name.name))
        }
      }
    }
    return found
  }

  async function forget(
    keep: (runIds: string[]) => Promise<ReadonlySet<string>>,
    signal: AbortSignal | undefined,
  ): Promise<number> {
    let removed = 0
    for (const mirror of await mirrorFolders()) {
      signal?.throwIfAborted()
      removed += await untilAborted(
        inTurn(mirror, () => forgetIn(mirror, keep, signal)),
        signal,
      )
    }
    return removed
  }

  return {
    forget: (keep, signal) => forget(keep, signal),
    prepare: (run, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, run.repository), () => prepare(run, signal)),
        signal,
      ),
    pin: (run, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, run.repository), async () => {
          const { inMirror } = await place(run, signal)
          const pushed = run.pushedCommit
          if (pushed !== undefined && pushed !== null) {
            if (!/^[0-9a-f]{40}$/.test(pushed)) {
              throw new Error(`"${pushed}" is not a commit id.`)
            }
            await inMirror(["update-ref", importRef(run.runId, pushed), pushed])
          }
          if (run.extrasOf !== undefined && run.extrasOf !== run.runId) {
            const listed = new TextDecoder().decode(
              await inMirror([
                "for-each-ref",
                "--format=%(refname) %(objectname)",
                extraPrefix(run.extrasOf),
              ]),
            )
            for (const line of listed.split("\n")) {
              const [name, commit] = line.split(" ")
              if (name === undefined || commit === undefined) continue
              const n = name.slice(extraPrefix(run.extrasOf).length)
              await inMirror([
                "update-ref",
                `${extraPrefix(run.runId)}${n}`,
                commit,
              ])
            }
          }
        }),
        signal,
      ),
    receive: (key, bundle, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, key.repository), () =>
          receive(key, bundle, signal),
        ),
        signal,
      ),
    imported: (key, commit, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, key.repository), () =>
          imported(key, commit, signal),
        ),
        signal,
      ),
    changes: (repository, work, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, repository), () =>
          changes(repository, work, signal),
        ),
        signal,
      ),
    extra: (key, source, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, key.repository), () =>
          extra(key, source, signal),
        ),
        signal,
      ),
    blob: (repository, sha, signal) => blob(repository, sha, signal),
    head: (repository, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, repository), () => head(repository, signal)),
        signal,
      ),
    skills: (repository, commit, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, repository), () =>
          skills(repository, commit, signal),
        ),
        signal,
      ),
    files: (repository, commit, paths, { maxBytes, signal }) =>
      untilAborted(
        inTurn(mirrorPath(dir, repository), () =>
          files(repository, commit, paths, maxBytes, signal),
        ),
        signal,
      ),
    exists: (repository, commit, paths, options = {}) =>
      untilAborted(
        inTurn(mirrorPath(dir, repository), () =>
          exists(repository, commit, paths, options.signal),
        ),
        options.signal,
      ),
  }
}

type TreeEntry = {
  mode: string
  type: string
  oid: string
  /** Null for a tree, and with no `-l`. */
  size: number | null
  name: string
}

// The entries of `git ls-tree -z`, with or without `-l`: "<mode> <type>
// <oid>[ <size>]\t<name>\0". An entry that a limit cut off has no "\0" and
// is left out.
function treeEntries(output: Uint8Array): TreeEntry[] {
  const entries = new TextDecoder().decode(output).split("\0")
  entries.pop()
  return entries.flatMap((entry) => {
    const tab = entry.indexOf("\t")
    const [mode = "", type = "", oid = "", size] = entry
      .slice(0, tab)
      .trim()
      .split(/ +/)
    const bytes = size === undefined || size === "-" ? null : Number(size)
    return tab < 0
      ? []
      : [{ mode, type, oid, size: bytes, name: entry.slice(tab + 1) }]
  })
}

async function text(
  git: (args: string[], input?: string) => Promise<Uint8Array>,
  args: string[],
  input?: string,
): Promise<string> {
  return new TextDecoder().decode(await git(args, input))
}

const statuses: Record<string, ChangedFile["status"]> = {
  A: "added",
  M: "modified",
  D: "deleted",
  T: "type_changed",
}

const SUBMODULE = "160000"
const NO_BLOB = /^0+$/

// The `--raw -z` diff: `:<old mode> <new mode> <old> <new> <status>\0<path>\0`.
function parseRaw(output: string): ChangedFile[] {
  const parts = output.split("\0")
  const files: ChangedFile[] = []
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const meta = parts[index]
    const path = parts[index + 1]
    if (meta === undefined || path === undefined || meta === "") continue
    const [oldMode, newMode, , blob, letter] = meta.slice(1).split(" ")
    if (oldMode === SUBMODULE || newMode === SUBMODULE) {
      throw new ToolError(
        `The work changes the submodule ${path}. pr.open cannot open a pull request that changes a submodule. Undo that change, and try again.`,
      )
    }
    const status = statuses[letter ?? ""]
    if (status === undefined) {
      throw new Error(
        `The diff of the mirror has the unknown status "${letter}".`,
      )
    }
    const deleted = status === "deleted"
    files.push({
      path,
      status,
      mode: deleted ? null : (newMode ?? null),
      blob: deleted || NO_BLOB.test(blob ?? "") ? null : (blob ?? null),
      added: null,
      removed: null,
    })
  }
  return files
}

// The old and the new blob of each path of a `--raw -z` diff, with no
// empty blob of an add or a delete.
function parseBlobs(output: string): Map<string, string[]> {
  const parts = output.split("\0")
  const blobs = new Map<string, string[]>()
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const meta = parts[index]
    const path = parts[index + 1]
    if (meta === undefined || path === undefined || meta === "") continue
    const [, , before, after] = meta.slice(1).split(" ")
    blobs.set(
      path,
      [before, after].filter(
        (id): id is string => id !== undefined && !NO_BLOB.test(id),
      ),
    )
  }
  return blobs
}

/** One file of the output of `git diff --patch`. */
type PatchBlock = {
  /** The `diff --git` line. */
  header: string
  binary: boolean
  /** The lines from the first `@@` line on, or "" with none. */
  patch: string
}

/**
 * The files of the output of `git diff --patch`. A line of a hunk starts
 * with a space, `+`, `-`, a backslash or `@@`, so a line that starts with
 * `diff --git ` is always the head of the next file.
 */
export function patchBlocks(output: string): PatchBlock[] {
  const blocks: PatchBlock[] = []
  let lines: string[] = []
  const close = () => {
    const [header, ...rest] = lines
    if (header === undefined) return
    const hunk = rest.findIndex((line) => line.startsWith("@@"))
    const meta = hunk === -1 ? rest : rest.slice(0, hunk)
    blocks.push({
      header,
      binary: meta.some(
        (line) =>
          line.startsWith("Binary files ") || line === "GIT binary patch",
      ),
      patch: hunk === -1 ? "" : rest.slice(hunk).join("\n"),
    })
  }
  for (const line of output.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      close()
      lines = [line]
    } else if (lines.length > 0) {
      lines.push(line)
    }
  }
  close()
  return blocks
}

// git quotes a path with a quote, a backslash or a control character in
// the head line. Only a plain path can be checked against it.
function headerNames(header: string, path: string): boolean {
  // oxlint-disable-next-line no-control-regex -- git quotes a path with a control character
  if (/["\\\x00-\x1f\x7f]/.test(path)) return header.startsWith("diff --git ")
  return header === `diff --git a/${path} b/${path}`
}

// The `--numstat -z` diff: `<added>\t<removed>\t<path>\0`. A binary file
// has `-` for both.
function parseNumstat(
  output: string,
): Map<string, { added: number | null; removed: number | null }> {
  const lines = new Map<
    string,
    { added: number | null; removed: number | null }
  >()
  for (const entry of output.split("\0")) {
    const [, added, removed, path] =
      /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(entry) ?? []
    if (added === undefined || removed === undefined || path === undefined) {
      continue
    }
    lines.set(path, {
      added: numstatCount(added),
      removed: numstatCount(removed),
    })
  }
  return lines
}

// A count of `--numstat`, or null for the `-` of a binary file.
function numstatCount(value: string): number | null {
  return value === "-" ? null : Number(value)
}
