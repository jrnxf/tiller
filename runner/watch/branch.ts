// The branch of the place of a thread, for the link by branch (tools for
// threads spec 5.9). The agent can make a new branch in the folder of the
// place, so the watch reads the branch that the folder has now, with git.
// The repository is the one of the place, else the GitHub repository of
// the `origin` remote of the folder.
import {
  isBranchName,
  parseRepository,
  type RepositoryName,
} from "@jrnxf/tiller/chat/protocol"

import { repositoryOfRemote } from "../github/client"
import { NO_TRACE, safeGit } from "../github/git"
import { runLimited } from "../github/limited"
import { trustedPath } from "../system/tools"

import type { ThreadPlace } from "@jrnxf/tiller/chat/protocol"

/** The time limit of one git call, in ms. */
const GIT_LIMIT_MS = 5_000

export type PlaceBranch = { repository: RepositoryName; branch: string }

/**
 * Runs git in a folder, with no hook, file system monitor or lazy fetch of
 * its config (`SAFE_CONFIG`) and no trace2 file (`NO_TRACE`). Null when it
 * fails, times out or cannot start.
 */
async function git(folder: string, args: readonly string[]) {
  try {
    const done = await runLimited([...safeGit(), ...args], {
      limitMs: GIT_LIMIT_MS,
      cwd: folder,
      output: "pipe",
      stderr: "ignore",
      env: {
        ...process.env,
        // A program that git runs comes from a trusted folder too.
        PATH: trustedPath(),
        // A read takes no lock of the index, so it never stops a git
        // command of the agent or of the owner.
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
        ...NO_TRACE,
      },
    })
    return done.code === 0 ? done.out.trim() : null
  } catch {
    // No such folder, no git, or the time limit: the group is dead.
    return null
  }
}

/**
 * The branch that the folder of a place has now, and its repository. Null
 * for a place with no folder, a detached head, or a folder outside a
 * GitHub repository.
 */
export async function branchOf(
  place: ThreadPlace,
): Promise<PlaceBranch | null> {
  const folder = place.folder
  if (folder === undefined || folder === "") return null
  const branch = await git(folder, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ])
  if (branch === null || !isBranchName(branch)) return null
  const named =
    place.repository === undefined ? null : parseRepository(place.repository)
  if (named !== null) return { repository: named, branch }
  const remote = await git(folder, ["remote", "get-url", "origin"])
  const repository = remote === null ? null : repositoryOfRemote(remote)
  return repository === null ? null : { repository, branch }
}
