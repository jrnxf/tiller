// What git says of the folder of a thread, for the state of its work
// (`gitWork` of the summary): the files that are in no commit, the commits
// that the reflog of `HEAD` holds, and which of them can still get lost.
//
// One read serves each thread of the folder. It runs no program of the
// folder (`noFilters`, `git()`), writes nothing, and each call has a limit.
import { lstat } from "node:fs/promises"
import { dirname, join } from "node:path"

import { pushedHead } from "../github/git"
import { locate, noFilters, refsOf } from "../thread/changes"
import { readNul, run } from "../worktrees/git"

/** The longest time of one git call of a read, in ms. */
const CALL_LIMIT_MS = 10_000

/** The most entries of the reflog that a read looks at. */
const REFLOG_CAP = 1_000

/** The most commits of the base that can hold a squash merge. */
const SQUASH_LOOKS = 50

/** The most changed files of a branch that the squash check compares. */
const SQUASH_FILES = 200

/** The clock of a file can be one tick behind the clock of the runner, in ms. */
const TICK_MS = 10

/** A commit that the reflog of `HEAD` says was made here. */
export type MadeCommit = {
  sha: string
  /** When git wrote it, in ms, at a full second. */
  madeAt: number
  /** The author time and name: an amend and a rebase keep them. */
  author: string
}

export type FolderRead = {
  top: string
  commonDir: string
  /** The paths with changes in no commit, from `top`, as latin1 bytes. */
  dirty: string[]
  /** The commits made in this folder, the oldest first. */
  made: MadeCommit[]
}

/**
 * The reflog lines of a commit made here. A pull, a switch, a reset and a
 * fast-forward only move `HEAD` to a commit of someone else.
 */
const MADE =
  /^(commit\b|cherry-pick\b|revert\b|am\b|rebase\b.*\((pick|reword|edit|squash|fixup|continue)\)|(merge|pull)\b.*: Merge made)/

/** Reads a folder. Null: it is in no git work tree. It throws on a failure. */
export async function readFolder(folder: string): Promise<FolderRead | null> {
  const place = await locate(folder, AbortSignal.timeout(CALL_LIMIT_MS))
  if (place === null) return null
  const { top, commonDir } = place
  const { config } = await noFilters(top, AbortSignal.timeout(CALL_LIMIT_MS))
  const [status, log] = await Promise.all([
    readNul(
      top,
      [
        "status",
        "--porcelain",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--ignore-submodules=dirty",
      ],
      { limitMs: CALL_LIMIT_MS, env: config },
    ),
    outLines(top, [
      "log",
      "--walk-reflogs",
      "--no-show-signature",
      `--max-count=${REFLOG_CAP}`,
      "--date=raw",
      "--format=%H%x01%gd%x01%at %an%x01%gs",
      "HEAD",
      "--",
    ]),
  ])
  if (status === null) throw new Error("git status failed.")
  // A repository with no commit has no `HEAD` to walk.
  const made = log === null ? [] : madeOf(log)
  // `XY path`: two letters and a space.
  return { top, commonDir, dirty: status.map((line) => line.slice(3)), made }
}

/** The lines of a call that passed, of any length, or null. */
async function outLines(
  top: string,
  args: string[],
  input?: string,
): Promise<string[] | null> {
  const parts = await readNul(top, args, {
    limitMs: CALL_LIMIT_MS,
    ...(input === undefined ? {} : { input: Buffer.from(input) }),
  })
  if (parts === null) return null
  return parts
    .join("")
    .split("\n")
    .filter((line) => line !== "")
}

function madeOf(log: readonly string[]): MadeCommit[] {
  const made = new Map<string, MadeCommit>()
  for (const line of log) {
    const [sha = "", at = "", author = "", said = ""] = line.split("\u0001")
    if (!MADE.test(said)) continue
    const seconds = Number(/@\{(\d+)/.exec(at)?.[1])
    if (!Number.isFinite(seconds)) continue
    // The newest line comes first, so the oldest one of a commit stays.
    made.set(sha, { sha, madeAt: seconds * 1000, author })
  }
  return [...made.values()].toReversed()
}

/**
 * The paths of `dirty` that changed on the disk at `from` or later. The
 * change time moves with each write, rename and mode change, and nobody can
 * set it back. A deleted file has none, so its folder answers for it.
 */
export async function changedSince(
  top: string,
  dirty: readonly string[],
  from: number,
): Promise<string[]> {
  const found: string[] = []
  for (const path of dirty) {
    if ((await changeTime(top, path)) >= from - TICK_MS) found.push(path)
  }
  return found
}

async function changeTime(top: string, path: string): Promise<number> {
  let at = path
  for (;;) {
    const full = Buffer.concat([
      Buffer.from(join(top, "/")),
      Buffer.from(at, "latin1"),
    ])
    const info = await lstat(full).catch(() => null)
    if (info !== null) return info.ctimeMs
    if (at === "." || at === "") return 0
    at = dirname(at)
  }
}

/** The paths that a commit changed, as `dirty` names them. */
export async function pathsOf(top: string, sha: string): Promise<string[]> {
  return (
    (await readNul(top, [
      "diff-tree",
      "-r",
      "-z",
      "--root",
      "--no-commit-id",
      "--name-only",
      "--no-renames",
      sha,
    ])) ?? []
  )
}

/** The stdin of a git call that reads one name for each line. */
const input = (list: readonly string[]) => list.join("\n") + "\n"

/** Where a commit of a thread is. */
export type CommitPlace = "pushed" | "local" | "gone"

async function answer(
  top: string,
  args: string[],
  input: string,
): Promise<string[]> {
  const found = await outLines(top, args, input)
  if (found === null) throw new Error(`git ${args[0]} failed.`)
  return found
}

/**
 * Where each commit is now. `pushed`: a remote branch holds it, the runner
 * pushed it, or the base of the remote has the same content (a squash merge
 * whose branch is gone). `gone`: no branch holds it, so an amend, a rebase or
 * a reset took it out.
 */
export async function placesOf(
  { top, commonDir }: FolderRead,
  shas: readonly string[],
): Promise<Map<string, CommitPlace>> {
  const places = new Map<string, CommitPlace>()
  // A commit that `git gc` took out is in no answer of `rev-list`.
  const there: string[] = []
  const looked = await answer(
    top,
    ["cat-file", "--batch-check=%(objecttype)"],
    input(shas),
  )
  for (const [at, sha] of shas.entries()) {
    if (looked[at] === "commit") there.push(sha)
    else places.set(sha, "gone")
  }
  if (there.length === 0) return places
  const refs = await refsOf(top, AbortSignal.timeout(CALL_LIMIT_MS))
  const pushed =
    refs.current === null || refs.remote === null
      ? null
      : pushedHead(
          commonDir,
          refs.current.replace(/^refs\/heads\//, ""),
          refs.remote.sha,
        )
  /** Those of `list` that no ref of `not` reaches. */
  const outside = async (list: readonly string[], not: readonly string[]) => {
    if (list.length === 0) return []
    const left = new Set(
      // `--not` after `--stdin` leaves the commits of the stdin as they are.
      await answer(
        top,
        ["rev-list", "--ignore-missing", "--stdin", "--not", ...not],
        input(list),
      ),
    )
    return list.filter((sha) => left.has(sha))
  }
  const unpushed = await outside(there, [
    "--remotes",
    ...(pushed === null ? [] : [pushed]),
  ])
  const unreached = new Set(await outside(unpushed, ["--branches", "HEAD"]))
  const local = unpushed.filter((sha) => !unreached.has(sha))
  for (const sha of there) places.set(sha, "pushed")
  for (const sha of unreached) places.set(sha, "gone")
  const tip = local.at(-1)
  const base = refs.base?.ref
  const landed =
    tip !== undefined &&
    base?.startsWith("refs/remotes/") === true &&
    (await squashed(top, tip, base))
  if (!landed) for (const sha of local) places.set(sha, "local")
  return places
}

/**
 * Whether `base` has the content of the branch at `tip`: each file that the
 * branch changed is the same in the base, or was in one of its last commits
 * since the branch began.
 */
async function squashed(
  top: string,
  tip: string,
  base: string,
): Promise<boolean> {
  const fork = await run(top, ["merge-base", tip, base])
  if (fork.code !== 0) return false
  const since = fork.out.trim()
  const names = (from: string, to: string, only: string[]) =>
    readNul(top, [
      "--literal-pathspecs",
      "diff-tree",
      "-r",
      "-z",
      "--name-only",
      "--no-renames",
      from,
      to,
      "--",
      ...only,
    ])
  const changed = await names(since, tip, [])
  if (changed === null || changed.length === 0) return false
  if (changed.length > SQUASH_FILES) return false
  // A name that is not UTF-8 cannot go back to git as an argument.
  const paths = changed.map((name) => Buffer.from(name, "latin1").toString())
  if (paths.some((path) => path.includes("\uFFFD"))) return false
  const commits = await run(top, [
    "--literal-pathspecs",
    "rev-list",
    `--max-count=${SQUASH_LOOKS}`,
    base,
    `^${since}`,
    "--",
    ...paths,
  ])
  if (commits.code !== 0) return false
  for (const commit of commits.out.split("\n")) {
    if (commit === "") continue
    if ((await names(tip, commit, paths))?.length === 0) return true
  }
  return false
}
