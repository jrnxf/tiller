// The git calls of the worktree place (runner spec 5.12, issue 13). Each one
// goes through `git` of `runner/github/git.ts`: the git of a trusted folder of
// the `PATH` that the runner read from the owner's login shell at its start
// (`runner/launchd/shell-path.ts`), with no hook, no file system monitor and
// no trace target, and with a time limit.
import { GitError, git } from "../github/git"
import { noFilters } from "../thread/changes"

/** The time limit of a local git call of a worktree, in ms. */
export const WORKTREE_GIT_LIMIT_MS = 30_000

/** The time limit of the fetch of the default branch, in ms (spec 5.12). */
export const FETCH_LIMIT_MS = 30_000

/** One git call that ended: its exit code and its output. */
export type Done = { code: number; out: string; err: string }

/**
 * Runs git in `folder`. A git that cannot start or passes its limit gives
 * a code of -1 with the reason in `err`, so each caller reads one shape.
 */
export async function run(
  folder: string,
  args: readonly string[],
  {
    limitMs = WORKTREE_GIT_LIMIT_MS,
    env = {},
    input,
  }: {
    limitMs?: number
    /** More environment keys, such as a temp index. */
    env?: Record<string, string>
    /** Text or bytes for the stdin of git, such as a list of paths. */
    input?: string | Uint8Array
  } = {},
): Promise<Done> {
  try {
    const done = await git(folder, args, {
      limitMs,
      // A read never takes the index lock from a git of the agent.
      env: { GIT_OPTIONAL_LOCKS: "0", ...env },
      ...(input === undefined ? {} : { input }),
    })
    return { code: done.code, out: done.out, err: done.err }
  } catch (error) {
    if (error instanceof GitError)
      return { code: -1, out: "", err: error.message }
    throw error
  }
}

/**
 * `run`, with each filter driver of the config off, as `folder` reads it
 * (`noFilters`): for a call that reads or writes the files of a checkout. A
 * config that cannot be read, or a driver that cannot be turned off, gives
 * a code of -1, and the call does not run.
 */
export async function runNoFilters(
  folder: string,
  args: readonly string[],
  options: NonNullable<Parameters<typeof run>[2]> = {},
): Promise<Done> {
  let config: Record<string, string>
  try {
    config = await filtersOff(folder)
  } catch (error) {
    const err = error instanceof Error ? error.message : String(error)
    return { code: -1, out: "", err }
  }
  return run(folder, args, { ...options, env: { ...options.env, ...config } })
}

/** The environment keys that turn off each filter driver of `folder`. */
async function filtersOff(folder: string): Promise<Record<string, string>> {
  const signal = AbortSignal.timeout(WORKTREE_GIT_LIMIT_MS)
  return (await noFilters(folder, signal)).config
}

/** The trimmed stdout of a call that passed, or null. */
export async function read(
  folder: string,
  args: readonly string[],
): Promise<string | null> {
  const done = await run(folder, args)
  return done.code === 0 ? done.out.trim() : null
}

/**
 * The count of the changed files of `folder`, or null when git cannot read
 * it. The output streams past the cap of `git`, so a list of any length
 * counts. No filter runs. A submodule counts for a new commit, not for the
 * files in it: git would run the filters of its own config on them.
 */
export async function countChanged(folder: string): Promise<number | null> {
  const args = ["status", "--porcelain", "--ignore-submodules=dirty"]
  let count = 0
  let open = false
  let config: Record<string, string>
  try {
    config = await filtersOff(folder)
  } catch {
    return null
  }
  try {
    const done = await git(folder, args, {
      limitMs: WORKTREE_GIT_LIMIT_MS,
      env: { GIT_OPTIONAL_LOCKS: "0", ...config },
      onStdout: (chunk) => {
        for (const byte of chunk) {
          if (byte === 10) {
            count += 1
            open = false
          } else {
            open = true
          }
        }
      },
    })
    if (done.code !== 0) return null
  } catch (error) {
    if (error instanceof GitError) return null
    throw error
  }
  return count + (open ? 1 : 0)
}

/**
 * The NUL-separated names of the stdout of a call that passed (`-z`), or
 * null. The output streams past the cap of `git`, so a list of any length
 * reads whole. A name is one character for each byte (`latin1`), so a path
 * that is not UTF-8 goes back to git and to the disk as it was:
 * `pathBytes` gives its bytes.
 */
export async function readNul(
  folder: string,
  args: readonly string[],
  {
    limitMs = WORKTREE_GIT_LIMIT_MS,
    env = {},
    input,
    accept = [],
  }: {
    limitMs?: number
    /** More environment keys, such as the filter drivers that are off. */
    env?: Record<string, string>
    /** Bytes for the stdin of git, such as a NUL-separated list of paths. */
    input?: Uint8Array
    /** Exit codes other than 0 that still mean an answer, such as 1. */
    accept?: readonly number[]
  } = {},
): Promise<string[] | null> {
  const chunks: Uint8Array[] = []
  try {
    const done = await git(folder, args, {
      limitMs,
      env: { GIT_OPTIONAL_LOCKS: "0", ...env },
      ...(input === undefined ? {} : { input }),
      onStdout: (chunk) => {
        chunks.push(chunk.slice())
      },
    })
    if (done.code !== 0 && !accept.includes(done.code)) return null
  } catch (error) {
    if (error instanceof GitError) return null
    throw error
  }
  const text = Buffer.concat(chunks).toString("latin1")
  return text.split("\0").filter((name) => name !== "")
}

/** The bytes of a name of `readNul`. */
export function pathBytes(name: string): Buffer {
  return Buffer.from(name, "latin1")
}

/** The lines of a text that hold more than space. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
}

const DUBIOUS = "fatal: detected dubious ownership"

/**
 * The last line of what git said, for the message of a failed step. For a
 * folder of another owner that line is a bare command, so the sentence with
 * the reason comes before it.
 */
export function lastLine(done: Done): string {
  const said = lines(done.err)
  const owner = said.findIndex((line) => line.startsWith(DUBIOUS))
  if (owner !== -1) {
    const [reason = "", ...fix] = said.slice(owner)
    return [`${reason.replace("fatal:", "Git")}.`, ...fix].join(" ")
  }
  return (
    said.at(-1) ?? lines(done.out).at(-1) ?? `git exited with ${done.code}.`
  )
}
