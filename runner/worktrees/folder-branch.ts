// The branch of a folder that has no thread yet, for the branch chip of the
// new thread page (thread protocol 5.27).
import { movedCreate } from "@jrnxf/tiller/chat/client/branch-chip"
import { REFUSAL } from "@jrnxf/tiller/chat/protocol"
import { basename, dirname } from "node:path"

import { GitError, safeGit } from "../github/git"
import { checkoutOf, defaultsView } from "../repositories/list"
import { realFolder } from "../repositories/path"
import { MissingTool } from "../system/tools"
import { operationOf } from "../thread/changes"
import { lastLine, pathBytes, read, readNul, run } from "./git"
import { commitOf, defaultBranch } from "./place"

import type {
  Command,
  FolderBranch,
  Refusal,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

/** The most branches of one answer, the current and the default one apart. */
const BRANCHES_MAX = 1000

const HEADS = "refs/heads/"
const REMOTES = "refs/remotes/"
const ORIGIN = `${REMOTES}origin/`

/** What the count of `working` reads of a thread. */
export type WorkingThread = Pick<
  ThreadSummary,
  "archived" | "state" | "tasks" | "place"
>

/** A turn runs or waits for the owner, or a background task runs. */
const works = ({ archived, state, tasks = [] }: WorkingThread) =>
  !archived && (state === "running" || state === "waiting" || tasks.length > 0)

/**
 * The threads that work in the checkout `top`. A repository or a worktree
 * inside the checkout has files of its own, so its threads do not count.
 */
export function workingIn(
  top: string,
  threads: readonly WorkingThread[],
): number {
  return threads.filter((thread) => {
    if (!works(thread) || thread.place.folder === undefined) return false
    const folder = realFolder(thread.place.folder)
    return folder !== null && checkoutOf(folder) === top
  }).length
}

/**
 * The newest local branches, and each branch of `origin` that has no local
 * one. The branches `current` and `base` are always in the list. The output
 * of git streams, so a repository can have any number of them.
 *
 * One ref to an object that is missing stops the sort by date, so the list
 * then comes in the order of the names. With no list at all, it has the
 * current branch alone: the thread can still start.
 */
async function branchesOf(
  folder: string,
  current: string | null,
  base: string | null,
): Promise<FolderBranch["branches"]> {
  const list = (...sort: string[]) =>
    readNul(folder, [
      "for-each-ref",
      ...sort,
      "--format=%(refname)%00",
      HEADS,
      ORIGIN,
    ])
  const refs =
    (await list("--sort=-committerdate")) ??
    (await list()) ??
    (current === null ? [] : [`${HEADS}${current}`])
  // Each name comes as bytes, after the line end of the one before it.
  const all = refs
    .map((ref) => pathBytes(ref).toString("utf8").trim())
    .filter((ref) => ref !== "")
  const local = new Set(all.filter((ref) => ref.startsWith(HEADS)))
  const always = new Set(
    [current, base].flatMap((name) =>
      name === null ? [] : [`${HEADS}${name}`, `${ORIGIN}${name}`],
    ),
  )
  return all
    .filter(
      (ref) =>
        local.has(ref) ||
        (ref !== `${ORIGIN}HEAD` &&
          !local.has(`${HEADS}${ref.slice(ORIGIN.length)}`)),
    )
    .filter((ref, at) => at < BRANCHES_MAX || always.has(ref))
    .map((ref) => ({
      name: ref.slice(local.has(ref) ? HEADS.length : REMOTES.length),
      ref,
    }))
}

/** What git says of a folder with no git work tree. */
const NO_WORK_TREE = /not a git repository|must be run in a work tree/

/** True when the machine has a git that the runner can use. */
function hasGit(): boolean {
  try {
    safeGit()
    return true
  } catch (error) {
    if (error instanceof MissingTool) return false
    throw error
  }
}

/**
 * The branch of the trusted folder `folder`, or null for a folder with no git
 * work tree. It fetches nothing, and writes nothing. A git that fails is a
 * `GitError`: the page must not take it for a folder with no git.
 */
export async function readFolderBranch(
  folder: string,
  threads: readonly WorkingThread[],
): Promise<FolderBranch | null> {
  if (!hasGit()) return null
  const found = await run(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
    "--absolute-git-dir",
  ])
  if (found.code !== 0) {
    if (NO_WORK_TREE.test(found.err)) return null
    throw new GitError(lastLine(found))
  }
  const [shown, common, gitDir] = found.out.trim().split("\n")
  if (shown === undefined || common === undefined || gitDir === undefined) {
    return null
  }
  const top = realFolder(shown)
  if (top === null) return null
  // As `planWorktree` finds it. A submodule or a bare repository has none.
  const main = basename(common) === ".git" ? realFolder(dirname(common)) : null
  const [head, commit, base, operation] = await Promise.all([
    read(folder, ["symbolic-ref", "--quiet", "HEAD"]),
    read(folder, ["rev-parse", "--verify", "--quiet", "--short", "HEAD"]),
    defaultBranch(main ?? folder),
    operationOf(gitDir),
  ])
  // The short name of git has more parts when a tag has the same name.
  const current = head?.startsWith(HEADS) ? head.slice(HEADS.length) : null
  const branches = await branchesOf(folder, current, base)
  // With no commit of the base, a worktree starts from the head.
  const canStart =
    commit !== null ||
    (base !== null &&
      ((await commitOf(folder, `${HEADS}${base}`)) !== null ||
        (await commitOf(folder, `${REMOTES}origin/${base}`)) !== null))
  const noWorktree = main === null ? "checkout" : canStart ? null : "commit"
  return {
    ...(current === null ? {} : { current }),
    ...(current !== null || commit === null ? {} : { commit }),
    ...(commit === null ? { unborn: true as const } : {}),
    ...(operation === null ? {} : { operation }),
    ...(base === null ? {} : { base }),
    branches,
    ...(noWorktree === null ? {} : { noWorktree }),
    ...(main === null ? {} : { defaults: defaultsView(main) }),
    working: workingIn(top, threads),
  }
}

/** What the owner can do when git gives no branch. */
const WAY_OUT = "Pick “This checkout” to start there, or send it again."

/**
 * Reads the folder of a `thread.create` for the check of `expects` (thread
 * protocol 5.27). Gives the check, which the caller runs with no wait before
 * it starts the thread: `working` is the count of that moment.
 */
export async function placeCheck(
  folder: string,
  command: Extract<Command, { type: "thread.create" }>,
): Promise<(working: number) => Refusal | null> {
  const { expects, worktree } = command
  // The owner picked the place, and the chip named no branch.
  if (expects === undefined || (expects.picked && expects.branch === undefined))
    return () => null
  let read: FolderBranch | null
  try {
    read = await readFolderBranch(folder, [])
  } catch (error) {
    if (!(error instanceof GitError)) throw error
    if (expects.picked && worktree === undefined) return () => null
    const refusal = {
      code: REFUSAL.gitFailed,
      message: `The branch of this folder did not load. ${WAY_OUT} ${error.message}`,
    }
    return () => refusal
  }
  return (working) => {
    const branch = read === null ? null : { ...read, working }
    const moved = movedCreate(command, branch)
    return moved === null
      ? null
      : {
          code: REFUSAL.placeMoved,
          message: `The place changed to “${moved.label}”. Send it again to start there.`,
          branch,
        }
  }
}
