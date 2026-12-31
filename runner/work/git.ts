// What git says of the repository of a thread, for the state of its work
// (`gitWork` of the summary). Each function asks one question, and throws
// when git gives no answer: a caller must never read a failure as "nothing".
//
// The question that decides what is safe is about refs, never about words:
// which commits does a branch, a tag or a worktree hold that no remote ref
// and no merged pull request holds? The reflog only adds to that. It says
// which pushed commits were made here, so a line that a new git words in
// another way can cost a count, and never hides work.
//
// No call runs a program of the folder (`noFilters`, `git()`) or writes, and
// each one has a limit.
import { lstat, readdir, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { pushedHead } from "../github/git"
import { locate, noFilters, refsOf } from "../thread/changes"
import { readNul } from "../worktrees/git"

import type { WorkFacts } from "../store/thread-work"
import type { MergedWork } from "../watch/watch"

/** The longest time of one git call of a read, in ms. */
const CALL_LIMIT_MS = 10_000

/** The most entries of the reflog that a read looks at. */
const REFLOG_CAP = 1_000

/** The clock of a file can be one tick behind the clock of the runner, in ms. */
const TICK_MS = 10

/** A work tree of a repository, and the commit that its `HEAD` names. */
export type Tree = { path: string; head: string | null }

export type Repo = {
  top: string
  commonDir: string
  /** The work tree at `top`. */
  own: Tree
  /** The other work trees of the repository. */
  others: Tree[]
  /** The path of the main work tree, or null when `top` is it. */
  main: string | null
}

export type SeenCommit = {
  sha: string
  /** When git wrote it, in ms, at a full second. */
  at: number
  /** The author time and name: an amend and a rebase keep them. */
  author: string
}

export type StashEntry = { sha: string; at: number }

/** The stdin of a git call that reads one name for each line. */
const input = (list: readonly string[]) => Buffer.from(list.join("\n") + "\n")

/** The lines of a call that passed, of any length. */
async function lines(
  top: string,
  args: string[],
  stdin?: Uint8Array,
): Promise<string[]> {
  const parts = await readNul(top, args, {
    limitMs: CALL_LIMIT_MS,
    ...(stdin === undefined ? {} : { input: stdin }),
  })
  if (parts === null) throw new Error(`git ${args[0]} failed.`)
  return parts
    .join("")
    .split("\n")
    .filter((line) => line !== "")
}

/** The repository of a folder. Null: it is in no git work tree. */
export async function repoOf(folder: string): Promise<Repo | null> {
  const place = await locate(folder, AbortSignal.timeout(CALL_LIMIT_MS))
  if (place === null) return null
  const { top, commonDir } = place
  const fields = await readNul(top, ["worktree", "list", "--porcelain", "-z"], {
    limitMs: CALL_LIMIT_MS,
  })
  if (fields === null) throw new Error("git worktree failed.")
  const trees: Tree[] = []
  for (const field of fields) {
    const [key, value = ""] = split(field)
    const last = trees.at(-1)
    if (key === "worktree") {
      trees.push({ path: utf8(value), head: null })
    } else if (key === "HEAD" && last !== undefined && !/^0+$/.test(value)) {
      last.head = value
    }
  }
  const listed = trees.find(({ path }) => path === top)
  // For a submodule, a separate git folder and a bare repository the first
  // entry is no work tree. Its `HEAD` still counts.
  const [first] = trees
  const main =
    first === undefined || first === listed || !(await isTree(first.path))
      ? null
      : first.path
  return {
    top,
    commonDir,
    own: { path: top, head: listed?.head ?? (await headOf(top)) },
    others: trees.filter((tree) => tree !== listed),
    main,
  }
}

/** Whether a listed work tree is there: a bare folder or a removed one is not. */
export const isTree = (path: string) => exists(join(path, ".git"))

function split(field: string): [string, string] {
  const at = field.indexOf(" ")
  return at === -1 ? [field, ""] : [field.slice(0, at), field.slice(at + 1)]
}

/** The text of a name of `readNul`, which holds one character for a byte. */
const utf8 = (name: string) => Buffer.from(name, "latin1").toString()

async function headOf(top: string): Promise<string | null> {
  const found = await readNul(top, ["rev-parse", "-q", "--verify", "HEAD"], {
    limitMs: CALL_LIMIT_MS,
    // 1: a branch with no commit.
    accept: [1],
  })
  if (found === null) throw new Error("git rev-parse failed.")
  return found.join("").trim() || null
}

/** The refs of this machine: what a commit needs so that git keeps it. */
function localRefs(repo: Repo): string[] {
  const heads = [repo.own, ...repo.others].flatMap(({ head }) => head ?? [])
  return ["--branches", "--tags", ...new Set(heads)]
}

/** The commits that git wrote at `from` or later and that no remote ref has. */
export async function looseSince(
  repo: Repo,
  from: number,
): Promise<SeenCommit[]> {
  const found = await lines(repo.top, [
    "rev-list",
    `--max-age=${Math.floor(from / 1000)}`,
    "--format=%H%x01%ct%x01%at %an",
    ...localRefs(repo),
    "--not",
    "--remotes",
    "--",
  ])
  return found.flatMap((line) => {
    const [sha = "", at = "", author = ""] = line.split("\u0001")
    // `commit <sha>` comes before each line of the format.
    return at === "" ? [] : [{ sha, at: Number(at) * 1000, author }]
  })
}

/** The reflog lines that only move `HEAD` to a commit from elsewhere. */
const MOVES =
  /^(checkout|reset|clone|branch)\b|: fast-forward$|\((start|finish|abort)\)/i

/** The commits that the reflog of `HEAD` in `tree` took in, the oldest first. */
export async function madeIn(tree: Tree): Promise<SeenCommit[]> {
  if (tree.head === null) return []
  const made = new Map<string, SeenCommit>()
  for (const line of await lines(tree.path, [
    "log",
    "--walk-reflogs",
    "--no-show-signature",
    `--max-count=${REFLOG_CAP}`,
    "--date=raw",
    "--format=%H%x01%gd%x01%at %an%x01%gs",
    "HEAD",
    "--",
  ])) {
    const [sha = "", at = "", author = "", said = ""] = line.split("\u0001")
    const seconds = Number(/@\{(\d+)/.exec(at)?.[1])
    // A new work tree starts with a line that says nothing.
    if (said === "" || MOVES.test(said) || !Number.isFinite(seconds)) continue
    // The newest line comes first, so the oldest one of a commit stays.
    made.set(sha, { sha, at: seconds * 1000, author })
  }
  return [...made.values()].toReversed()
}

/** A switch away from a `HEAD` on no branch. */
const LEFT = /^checkout: moving from ([0-9a-f]{40,64}) to /

/**
 * The commits that a switch left on no branch: `HEAD` was at them, and now no
 * ref holds them. Nobody threw them away, as a reset or an amend does.
 */
export async function leftBehind(
  repo: Repo,
  trees: readonly Tree[],
): Promise<Set<string>> {
  const tips: string[] = []
  for (const tree of trees) {
    if (tree.head === null) continue
    for (const said of await lines(tree.path, [
      "log",
      "--walk-reflogs",
      "--no-show-signature",
      `--max-count=${REFLOG_CAP}`,
      "--format=%gs",
      "HEAD",
      "--",
    ])) {
      tips.push(...(LEFT.exec(said)?.slice(1) ?? []))
    }
  }
  if (tips.length === 0) return new Set()
  return new Set(
    await lines(
      repo.top,
      [
        "rev-list",
        "--ignore-missing",
        "--stdin",
        "--not",
        "--remotes",
        ...localRefs(repo),
      ],
      input([...new Set(tips)]),
    ),
  )
}

/** When git wrote a commit to the disk, in ms, or 0 for one in a pack. */
export async function writtenAt(repo: Repo, sha: string): Promise<number> {
  const file = join("objects", sha.slice(0, 2), sha.slice(2))
  const info = await lstat(join(repo.commonDir, file)).catch(() => null)
  return info?.ctimeMs ?? 0
}

/** The entries of the stash, which all work trees share. */
export async function stashOf(repo: Repo): Promise<StashEntry[]> {
  const found = await lines(repo.top, ["stash", "list", "--format=%H %ct"])
  return found.map((line) => {
    const [sha = "", at = ""] = line.split(" ")
    return { sha, at: Number(at) * 1000 }
  })
}

/** The paths with changes in no commit, from `top`, as latin1 bytes. */
export async function dirtyIn(top: string): Promise<string[]> {
  const { config } = await noFilters(top, AbortSignal.timeout(CALL_LIMIT_MS))
  const status = await readNul(
    top,
    [
      "status",
      "--porcelain",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      // The files in a submodule have a read of their own (`submodulesOf`).
      "--ignore-submodules=dirty",
    ],
    { limitMs: CALL_LIMIT_MS, env: config },
  )
  if (status === null) throw new Error("git status failed.")
  // `XY path`: two letters and a space.
  return status.map((line) => line.slice(3))
}

/** The folders of the submodules of `top` that are checked out. */
export async function submodulesOf(top: string): Promise<string[]> {
  if (!(await exists(join(top, ".gitmodules")))) return []
  const entries = await readNul(top, ["ls-files", "--stage", "-z"], {
    limitMs: CALL_LIMIT_MS,
  })
  if (entries === null) throw new Error("git ls-files failed.")
  const found: string[] = []
  for (const entry of entries) {
    if (!entry.startsWith("160000 ")) continue
    const folder = join(top, utf8(entry.slice(entry.indexOf("\t") + 1)))
    if (await exists(join(folder, ".git"))) found.push(folder)
  }
  return found
}

async function exists(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null)) !== null
}

/**
 * The linked work trees that git wrote to at `from` or later, and those that
 * it made since then. A repository can have hundreds of them, and one status
 * takes longer than this look at all of them.
 */
export async function touchedTrees(
  repo: Repo,
  from: number,
): Promise<{ touched: Set<string>; made: Set<string> }> {
  const touched = new Set<string>()
  const made = new Set<string>()
  const since = async (path: string) =>
    ((await lstat(path).catch(() => null))?.mtimeMs ?? 0) >= from - TICK_MS
  const moved = async (dir: string) =>
    (await since(join(dir, "index"))) || (await since(join(dir, "logs/HEAD")))
  if (repo.main !== null && (await moved(repo.commonDir))) {
    touched.add(repo.main)
  }
  const all = join(repo.commonDir, "worktrees")
  for (const name of await readdir(all).catch(() => [])) {
    const dir = join(all, name)
    // Git writes `commondir` one time, when it makes the work tree.
    const fresh = await since(join(dir, "commondir"))
    if (!fresh && !(await moved(dir))) continue
    const link = await readFile(join(dir, "gitdir"), "utf8").catch(() => "")
    const path = dirname(link.trim())
    touched.add(path)
    if (fresh) made.add(path)
  }
  return { touched, made }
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

/**
 * The paths that a commit or a stash entry changed, as `dirtyIn` names them.
 * Git has nothing to say of one that a clean-up took out.
 */
export async function pathsOf(top: string, sha: string): Promise<string[]> {
  const names = (...what: string[]) =>
    readNul(top, [
      "diff-tree",
      "-r",
      "-z",
      "--root",
      "--no-commit-id",
      "--name-only",
      "--no-renames",
      ...what,
    ])
  const [, second, untracked] =
    (
      await readNul(top, ["rev-parse", "-q", "--verify", `${sha}^@`], {
        accept: [1, 128],
      })
    )
      ?.join("")
      .split("\n") ?? []
  // A stash entry is a merge: its files are the changes to its first parent.
  if (!second) return (await names(sha)) ?? []
  return [
    ...((await names(`${sha}^1`, sha)) ?? []),
    ...(untracked ? ((await names(untracked)) ?? []) : []),
  ]
}

/** Those of `list` that no ref of `not` reaches. A missing name reaches none. */
async function outside(
  top: string,
  list: readonly string[],
  not: readonly string[],
): Promise<string[]> {
  if (list.length === 0 || not.length === 0) return [...list]
  const left = new Set(
    // `--not` after `--stdin` leaves the commits of the stdin as they are.
    await lines(
      top,
      ["rev-list", "--ignore-missing", "--stdin", "--not", ...not],
      input(list),
    ),
  )
  return list.filter((sha) => left.has(sha))
}

/**
 * The commits since `from` that `tips` reach, and that neither a remote ref
 * nor the `HEAD` of `top` reaches.
 */
export async function reachedOnlyBy(
  repo: Repo,
  tips: readonly string[],
  from: number,
): Promise<Set<string>> {
  if (tips.length === 0) return new Set()
  const { head } = repo.own
  return new Set(
    await lines(
      repo.top,
      [
        "rev-list",
        "--ignore-missing",
        `--max-age=${Math.floor(from / 1000)}`,
        "--stdin",
        "--not",
        "--remotes",
        ...(head === null ? [] : [head]),
      ],
      input(tips),
    ),
  )
}

/**
 * Where a commit is now. `merged`: the default branch of the remote or the
 * branch of a merged pull request holds it, so nothing can take it away.
 * `remote`: another remote ref holds it, and `ref` names it. `local`: only
 * this machine holds it. `gone`: nothing holds it.
 */
export type CommitPlace = {
  place: "merged" | "remote" | "local" | "gone"
  ref?: string
  /** The push of the runner that holds it, when no remote ref does. */
  push?: Push
}

type Push = NonNullable<WorkFacts["commits"][number]["push"]>

export async function placesOf(
  repo: Repo,
  shas: readonly string[],
  merged: MergedWork,
  /** The pushes of the runner that the last read knew. */
  before: readonly Push[],
): Promise<Map<string, CommitPlace>> {
  const { top, commonDir } = repo
  const places = new Map<string, CommitPlace>()
  if (shas.length === 0) return places
  const heads = new Set(merged.heads)
  // GitHub says it of these by name, also when this machine never got the
  // last commit of the branch.
  const taken = new Set([...merged.heads, ...merged.commits])
  const asked = [...shas, ...heads, ...before.map(({ sha }) => sha)]
  // A commit that `git gc` took out is in no answer of `rev-list`.
  const looked = await lines(
    top,
    ["cat-file", "--batch-check=%(objecttype)"],
    input(asked),
  )
  const isCommit = new Set(asked.filter((_, at) => looked[at] === "commit"))
  const there = shas.filter((sha) => isCommit.has(sha))
  const refs = await refsOf(top, AbortSignal.timeout(CALL_LIMIT_MS))
  const pushed =
    refs.current === null || refs.remote === null
      ? null
      : pushedHead(
          commonDir,
          refs.current.replace(/^refs\/heads\//, ""),
          refs.remote.sha,
        )
  // The runner forgets its pushes when it stops, and the facts keep them.
  const pushes: Push[] =
    pushed === null || refs.remote === null
      ? []
      : [{ sha: pushed, ref: refs.remote.ref, was: refs.remote.sha }]
  const newest = pushes[0]?.ref
  const now = before.length === 0 ? null : await remoteRefs(top)
  for (const push of before) {
    if (push.ref === newest || !isCommit.has(push.sha)) continue
    if ((now?.get(push.ref) ?? null) === push.was) pushes.push(push)
  }
  const base = refs.base?.ref
  const final = [
    ...(base?.startsWith("refs/remotes/") === true ? [base] : []),
    ...[...heads].filter((sha) => isCommit.has(sha)),
  ]
  const open = new Set(await outside(top, there, final))
  const loose = new Set(
    await outside(
      top,
      [...open],
      ["--remotes", ...new Set(pushes.map(({ sha }) => sha))],
    ),
  )
  const free = new Set(await outside(top, [...loose], localRefs(repo)))
  const names = await remoteNames(
    top,
    [...open].filter((sha) => !loose.has(sha)),
  )
  const byPush = new Map<string, Push>()
  for (const push of pushes) {
    const rest = [...open].filter(
      (sha) => !loose.has(sha) && !names.has(sha) && !byPush.has(sha),
    )
    const others = new Set(await outside(top, rest, [push.sha]))
    for (const sha of rest) if (!others.has(sha)) byPush.set(sha, push)
  }
  for (const sha of shas) {
    if (taken.has(sha)) places.set(sha, { place: "merged" })
    else if (!isCommit.has(sha) || free.has(sha)) {
      places.set(sha, { place: "gone" })
    } else if (loose.has(sha)) places.set(sha, { place: "local" })
    else if (open.has(sha)) {
      const ref = names.get(sha)
      const push = byPush.get(sha)
      places.set(sha, {
        place: "remote",
        ...(ref === undefined ? {} : { ref }),
        ...(push === undefined ? {} : { push }),
      })
    } else places.set(sha, { place: "merged" })
  }
  return places
}

/** A remote ref that holds each commit. */
async function remoteNames(
  top: string,
  shas: readonly string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  if (shas.length === 0) return names
  for (const line of await lines(top, [
    "name-rev",
    "--refs=refs/remotes/*",
    ...shas,
  ])) {
    const [sha = "", name = ""] = line.split(" ")
    if (name.startsWith("remotes/")) {
      names.set(sha, `refs/${name.replace(/[~^].*$/, "")}`)
    }
  }
  return names
}

/** The remote refs, each with its commit. */
export async function remoteRefs(top: string): Promise<Map<string, string>> {
  const found = await lines(top, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    "refs/remotes",
  ])
  return new Map(
    found.map((line) => {
      const [sha, ref] = split(line)
      return [ref, sha]
    }),
  )
}
