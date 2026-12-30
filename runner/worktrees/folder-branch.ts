// The branch of a folder that has no thread yet, for the branch chip of the
// new thread page (thread protocol 5.27).
import { basename, dirname } from "node:path"

import { checkoutOf, defaultsView } from "../repositories/list"
import { realFolder } from "../repositories/path"
import { operationOf } from "../thread/changes"
import { read } from "./git"
import { commitOf, defaultBranch } from "./place"

import type { FolderBranch, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

/** The most branches of one answer. */
const BRANCHES_MAX = 1000

const HEADS = "refs/heads/"
const REMOTES = "refs/remotes/"

/** A turn runs or waits for the owner, or a background task runs. */
const works = ({ archived, state, tasks = [] }: ThreadSummary) =>
  !archived && (state === "running" || state === "waiting" || tasks.length > 0)

/**
 * The threads that work in the checkout `top`. A repository or a worktree
 * inside the checkout has files of its own, so its threads do not count.
 */
function workingIn(top: string, threads: readonly ThreadSummary[]): number {
  return threads.filter((thread) => {
    if (!works(thread) || thread.place.folder === undefined) return false
    const folder = realFolder(thread.place.folder)
    return folder !== null && checkoutOf(folder) === top
  }).length
}

/** The local branches, and each branch of `origin` that has no local one. */
async function branchesOf(folder: string): Promise<FolderBranch["branches"]> {
  const refs = await read(folder, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)",
    HEADS,
    `${REMOTES}origin/`,
  ])
  const all = (refs ?? "").split("\n").filter((ref) => ref !== "")
  const local = new Set(all.filter((ref) => ref.startsWith(HEADS)))
  const origin = `${REMOTES}origin/`
  return all
    .filter(
      (ref) =>
        local.has(ref) ||
        (ref !== `${origin}HEAD` &&
          !local.has(`${HEADS}${ref.slice(origin.length)}`)),
    )
    .slice(0, BRANCHES_MAX)
    .map((ref) => ({
      name: ref.slice(local.has(ref) ? HEADS.length : REMOTES.length),
      ref,
    }))
}

/**
 * The branch of the trusted folder `folder`, or null for a folder with no git
 * work tree. It fetches nothing, and writes nothing.
 */
export async function readFolderBranch(
  folder: string,
  threads: readonly ThreadSummary[],
): Promise<FolderBranch | null> {
  const found = await read(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
    "--absolute-git-dir",
  ])
  const [shown, common, gitDir] = found?.split("\n") ?? []
  if (shown === undefined || common === undefined || gitDir === undefined) {
    return null
  }
  const top = realFolder(shown)
  if (top === null) return null
  // As `planWorktree` finds it. A submodule or a bare repository has none.
  const main = basename(common) === ".git" ? realFolder(dirname(common)) : null
  const [head, commit, base, branches, operation] = await Promise.all([
    read(folder, ["symbolic-ref", "--quiet", "HEAD"]),
    read(folder, ["rev-parse", "--verify", "--quiet", "--short", "HEAD"]),
    defaultBranch(main ?? folder),
    branchesOf(folder),
    operationOf(gitDir),
  ])
  // The short name of git has more parts when a tag has the same name.
  const current = head?.startsWith(HEADS) ? head.slice(HEADS.length) : null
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
