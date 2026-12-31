// The worktree place (runner spec 5.12, issue 13). A thread of a repository
// can run in a new git worktree, so two threads of one repository do not
// change the same files. The thread host plans the worktree at
// `thread.create`: the main checkout, the branch, the folder and the base
// commit go in `thread.start`. It makes the worktree before the driver starts
// the first turn, so the driver makes nothing (spec rule 4). A step that fails
// then ends that turn, and `turn.retry` makes it again.
import { REFUSAL, type Refusal } from "@jrnxf/tiller/chat/protocol"
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { basename, dirname, join, relative } from "node:path"

import { fetchOrigin } from "../github/fetch"
import { shellWord } from "../github/network-env"
import { realFolder, realHome } from "../repositories/path"
import {
  countChanged,
  FETCH_LIMIT_MS,
  lastLine,
  read,
  run,
  runNoFilters,
} from "./git"
import { lockReason, lockWorktree } from "./lock"

import type { StoredWorktree } from "../store/store"

/** The prefix of a branch that the runner names (spec section 6, item 7). */
export const BRANCH_PREFIX = "tiller/"

/** The most characters of the slug of a branch name. */
const SLUG_CHARS = 40

/** The tries for a branch name and a folder that are both free. */
const NAME_TRIES = 8

/**
 * The root of new worktrees, the owner's pick of question 7.3:
 * `~/.tiller/worktrees`, under the home folder at its real path.
 */
export function defaultWorktreeRoot(): string {
  return join(realHome(), ".tiller", "worktrees")
}

/** What `thread.create` asks for (`worktree` of the command). */
export type WorktreeAsk = { branch?: string; base?: string }

/** A worktree that the create planned, as the row and the place hold it. */
export type WorktreePlan = {
  /** The main checkout, at its real path. */
  main: string
  /** The top folder of the new worktree. */
  folder: string
  /**
   * The folder of the place: the top of the worktree, or the same folder
   * inside it when the folder of the create was inside the repository.
   */
  place: string
  branch: string
  /** The commit that the branch starts from. */
  base: string
}

/** The slug of a branch name, from the first line of the first message. */
export function branchSlug(text: string): string {
  const first = text.split("\n").find((line) => line.trim() !== "") ?? ""
  const slug = first
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, SLUG_CHARS)
    .replace(/-+$/, "")
  return slug === "" ? "thread" : slug
}

/** The name of the folder of a branch: no prefix, and `-` for each `/`. */
export function folderName(branch: string): string {
  const own = branch.startsWith(BRANCH_PREFIX)
    ? branch.slice(BRANCH_PREFIX.length)
    : branch
  return own.replaceAll("/", "-")
}

function hex4(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

function failed(message: string): { refusal: Refusal } {
  return { refusal: { code: REFUSAL.worktreeFailed, message } }
}

/** The commit that a name of `folder` names, or null. */
export function commitOf(folder: string, name: string): Promise<string | null> {
  return read(folder, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${name}^{commit}`,
  ])
}

/**
 * The default branch of the repository: the `HEAD` of `origin` as the last
 * fetch saw it, else `main` or `master` when one exists, else the branch of
 * the main checkout. Null on a detached head with none of those.
 */
export async function defaultBranch(main: string): Promise<string | null> {
  const head = await read(main, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ])
  if (head !== null && head.startsWith("origin/")) {
    return head.slice("origin/".length)
  }
  for (const name of ["main", "master"]) {
    for (const ref of [`refs/remotes/origin/${name}`, `refs/heads/${name}`]) {
      if ((await commitOf(main, ref)) !== null) return name
    }
  }
  return read(main, ["symbolic-ref", "--quiet", "--short", "HEAD"])
}

/**
 * The base of a new branch with no `base` (spec 5.12, step 2): a fetch of
 * the default branch of `origin`, with a limit of 30s, then
 * `origin/<default branch>`. With no `origin`, or when the fetch fails, the
 * local default branch, so the base is still a commit that the owner had,
 * and a thread can start offline. The log gets the reason of the failure.
 */
async function defaultBase(data: string, main: string): Promise<string | null> {
  const branch = await defaultBranch(main)
  if (branch === null) return commitOf(main, "HEAD")
  const fetched = await fetchOrigin(data, main, branch, FETCH_LIMIT_MS)
  if (fetched.kind === "fetched") return fetched.commit
  if (fetched.kind === "failed") {
    console.log(
      `A new worktree of ${main} starts from the local ${branch}, which can be old: ${fetched.reason}`,
    )
  }
  return (
    (await commitOf(main, `refs/heads/${branch}`)) ?? commitOf(main, "HEAD")
  )
}

/** True when a worktree of the repository has `branch` checked out. */
async function checkedOut(main: string, branch: string): Promise<boolean> {
  const list = await read(main, ["worktree", "list", "--porcelain"])
  return (list ?? "")
    .split("\n")
    .some((line) => line === `branch refs/heads/${branch}`)
}

/** A branch that exists here or on `origin`, with its commit, or null. */
async function existingBranch(
  main: string,
  branch: string,
): Promise<{ ref: string; commit: string } | null> {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const commit = await commitOf(main, ref)
    if (commit !== null) return { ref, commit }
  }
  return null
}

/**
 * Plans the worktree of a new thread in the trusted folder `folder` (spec
 * 5.12, steps 1 to 3). Nothing changes on the disk but the refs of the
 * fetch. A folder in no repository is refused with `not_a_repository`, and
 * a branch or a base that the runner cannot use with `worktree_failed`.
 */
export async function planWorktree(input: {
  folder: string
  ask: WorktreeAsk
  /** The text of the first message, for the name of a new branch. */
  text: string
  root: string
  /** The data folder of the runner, for the fetch. */
  data: string
}): Promise<{ plan: WorktreePlan } | { refusal: Refusal }> {
  const { folder, ask, root, data } = input
  const notRepository = {
    refusal: {
      code: REFUSAL.notARepository,
      message: `${folder} is not in a git repository, so it cannot have a worktree.`,
    },
  }
  const found = await read(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
  ])
  const [top, common] = found?.split("\n") ?? []
  if (top === undefined || common === undefined) return notRepository
  // The main checkout holds the common git folder. A worktree of a bare
  // repository has no main checkout to take settings from.
  if (basename(common) !== ".git") {
    return {
      refusal: {
        code: REFUSAL.notARepository,
        message: `${folder} is in a git repository with no main checkout (a bare repository, a submodule or a separate git folder), so it cannot have a worktree.`,
      },
    }
  }
  const main = realFolder(dirname(common))
  const realTop = realFolder(top)
  const real = realFolder(folder)
  if (main === null || realTop === null || real === null) return notRepository
  const inside = relative(realTop, real)

  let branch: string
  let base: string
  if (ask.branch !== undefined) {
    const valid = await read(main, ["check-ref-format", "--branch", ask.branch])
    if (valid !== ask.branch || ask.branch.startsWith("-")) {
      return failed(`${ask.branch} is not a valid branch name.`)
    }
    branch = ask.branch
    if (await checkedOut(main, branch)) {
      return failed(`${branch} is checked out in another folder already.`)
    }
    // A branch that a teammate pushed since the last fetch is checked out
    // as it is, not started again from the base. With no answer of origin, a
    // branch that is not local can be there with newer commits, or not at
    // all: a guess would start the thread from the wrong commit.
    const fetched = await fetchOrigin(data, main, branch, FETCH_LIMIT_MS)
    if (fetched.kind === "failed") {
      if ((await commitOf(main, `refs/heads/${branch}`)) === null) {
        const cached = await commitOf(main, `refs/remotes/origin/${branch}`)
        const wayOut =
          cached === null
            ? ""
            : ` To start from the last fetched commit, run \`git branch ${shellWord(branch)} ${shellWord(`origin/${branch}`)}\` in ${main}, then try again.`
        return failed(
          `${branch} is not a local branch, and the runner could not look for it on origin. ${fetched.reason}${wayOut}`,
        )
      }
      console.log(
        `The branch ${branch} of ${main} was not fetched, so a worktree takes the local one: ${fetched.reason}`,
      )
    }
    const existing = await existingBranch(main, branch)
    if (existing !== null) {
      base = existing.commit
    } else {
      const from = await baseOf(input, main)
      if ("refusal" in from) return from
      base = from.commit
    }
  } else {
    const from = await baseOf(input, main)
    if ("refusal" in from) return from
    base = from.commit
    const slug = branchSlug(input.text)
    // Git cannot hold a branch `tiller` and a branch `tiller/<slug>`.
    const appBranch = BRANCH_PREFIX.slice(0, -1)
    const prefix =
      (await existingBranch(main, appBranch)) === null
        ? BRANCH_PREFIX
        : `${appBranch}-`
    let free: string | null = null
    for (let i = 0; i < NAME_TRIES && free === null; i += 1) {
      const name = `${prefix}${slug}-${hex4()}`
      const taken =
        (await existingBranch(main, name)) !== null ||
        existsSync(join(root, basename(main), folderName(name)))
      if (!taken) free = name
    }
    if (free === null) {
      return failed("No free branch name was found. Try again.")
    }
    branch = free
  }
  const worktreeTop = join(root, basename(main), folderName(branch))
  if (ask.branch !== undefined && existsSync(worktreeTop)) {
    return failed(`The folder ${worktreeTop} exists already.`)
  }
  return {
    plan: {
      main,
      folder: worktreeTop,
      place: inside === "" ? worktreeTop : join(worktreeTop, inside),
      branch,
      base,
    },
  }
}

/**
 * The commit of the base of a new branch: `base` as the folder of the
 * create reads it, so `HEAD` is the commit of that folder, or the default
 * base.
 */
async function baseOf(
  {
    folder,
    data,
    ask: { base },
  }: { folder: string; data: string; ask: WorktreeAsk },
  main: string,
): Promise<{ commit: string } | { refusal: Refusal }> {
  if (base === undefined) {
    const commit = await defaultBase(data, main)
    return commit === null
      ? failed("The repository has no commit to start a worktree from.")
      : { commit }
  }
  const commit = base.startsWith("-") ? null : await commitOf(folder, base)
  // The new thread page sends the full name of a ref.
  const name = base.replace(/^refs\/(?:heads|remotes)\//, "")
  return commit === null
    ? failed(`${name} is not a branch or a commit of this repository.`)
    : { commit }
}

/**
 * True when `folder` is the top of a checkout of the repository of `main`.
 * A plain folder can lie in another repository, which then answers for it, so
 * the top counts too.
 */
async function isWorktreeOf(main: string, folder: string): Promise<boolean> {
  const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"]
  const [own, found] = await Promise.all([
    read(main, common),
    read(folder, [...common, "--show-toplevel"]),
  ])
  const [shared, top] = found?.split("\n") ?? []
  if (own === null || shared === undefined || top === undefined) return false
  const repository = realFolder(own)
  return (
    repository !== null &&
    realFolder(shared) === repository &&
    realFolder(top) === realFolder(folder)
  )
}

/**
 * Writes the files of a new worktree, with the command that `git worktree
 * add` runs for its own checkout, and each filter driver off. The names of
 * the drivers come from the config as the worktree reads it: an `includeIf`
 * can hold only there. git writes the index last, so a worktree with no index
 * is new, or a crash cut its checkout: git writes each file again. One whose
 * files an agent deleted has an index, and stays as it is. Null when done.
 */
async function checkOut(folder: string): Promise<string | null> {
  const index = await read(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ])
  if (index !== null) {
    if (existsSync(index)) return null
    // A git that was killed leaves its lock, and the next one refuses to run.
    rmSync(`${index}.lock`, { force: true })
  }
  const done = await runNoFilters(folder, [
    "reset",
    "--hard",
    "--quiet",
    "--no-recurse-submodules",
  ])
  return done.code === 0 ? null : lastLine(done)
}

/**
 * Makes the worktree of a row from its main checkout, when its folder does
 * not exist yet or is empty (spec 5.12, step 4). A folder with something else
 * in it is a failure: a turn there would run outside the worktree. A branch that exists is checked out as
 * it is. A new branch starts from the base, with no upstream: its commits
 * are not ahead of the default branch until a push sets one. git makes the
 * worktree with the lock of the thread, so it never stands with none. The
 * checkout is a step of its own and runs no filter program, so a Git LFS
 * file stays a pointer (`checkOut`). Null when the worktree is there, else
 * the reason.
 */
export async function makeWorktree(
  row: Pick<StoredWorktree, "thread" | "main" | "folder" | "branch" | "base">,
  place: string,
): Promise<string | null> {
  const real = realFolder(row.folder)
  if (real === null || readdirSync(real).length === 0) {
    mkdirSync(dirname(row.folder), { recursive: true, mode: 0o700 })
    const existing = await existingBranch(row.main, row.branch)
    const add = [
      "worktree",
      "add",
      "--quiet",
      "--no-checkout",
      "--lock",
      "--reason",
      lockReason(row.thread),
    ]
    const args =
      existing === null
        ? [...add, "--no-track", "-b", row.branch, row.folder, row.base]
        : existing.ref.startsWith("refs/heads/")
          ? [...add, row.folder, row.branch]
          : [...add, "--track", "-b", row.branch, row.folder, existing.ref]
    const done = await run(row.main, args)
    if (done.code !== 0) return lastLine(done)
  } else if (!(await isWorktreeOf(row.main, real))) {
    return `The folder ${row.folder} exists, and it is not a worktree of this repository. Move it away, then try again.`
  } else {
    // The folder of a make that a crash cut, or of an archive that failed
    // half way: it can stand with no lock. A failure stops no thread.
    const open = await lockWorktree(row.main, row.folder, row.thread)
    if (open !== null) {
      console.log(
        `The worktree ${row.folder} of the thread ${row.thread} has no lock: ${open}`,
      )
    }
  }
  // A crash can cut the make before or in the checkout, so a retry checks
  // out too.
  const failure = await checkOut(row.folder)
  if (failure !== null) {
    // As a failed checkout of `git worktree add`: the next try starts again.
    const remove = ["worktree", "remove", "--force", "--force", row.folder]
    await run(row.main, remove)
    return failure
  }
  // A folder inside the repository that the branch does not hold.
  if (realFolder(place) === null) mkdirSync(place, { recursive: true })
  return null
}

/**
 * The changes of a worktree (spec 5.12): the count of changed files, and
 * the count of commits ahead of the upstream branch, null with no
 * upstream. Null when git cannot read the folder.
 */
export async function readWorktree(
  folder: string,
): Promise<{ changed: number; ahead: number | null } | null> {
  if (realFolder(folder) === null) return null
  const changed = await countChanged(folder)
  if (changed === null) return null
  const ahead = await read(folder, ["rev-list", "--count", "@{upstream}..HEAD"])
  return { changed, ahead: ahead === null ? null : Number(ahead) }
}
