// The owner's git commands (owner git spec 5.2 and 5.3): `git.commit`,
// `git.push` and `pr.create`. The commit is `ownerCommit`. The push and the
// pull request run the same path as the agent's `open` tool, so the safe
// flags, the default branch refusal, the base and the link to the thread
// stay one path. Each one gives null when it landed and a refusal
// otherwise, and never throws: a throw would stop the host.

import {
  REFUSAL,
  type Command,
  type Refusal,
  type ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

import { GithubError } from "../github/client"
import { ownerCommit } from "../github/commit"
import { GitError, HeadMoved } from "../github/git"
import {
  checkedPulls,
  openPullRequest,
  PrRefusal,
  pushPlace,
} from "../tools/pr"

import type { PullRequestAccess } from "../tools/tool"

/** The git commands of the owner that change the repository. */
export type OwnerGitCommand = Extract<
  Command,
  { type: "git.commit" | "git.push" | "pr.create" }
>

/** The git commands of the owner for the thread, for `HostOptions.git`. */
export function ownerGit(
  thread: string,
  pulls: () => PullRequestAccess | null,
): (command: OwnerGitCommand, place: ThreadPlace) => Promise<Refusal | null> {
  return async (command, place) => {
    if (command.type === "git.commit") return ownerCommit(command, place)
    try {
      // No signal for the whole: each network step of the push and each
      // `gh` call has its own limit. One limit for all of them could end
      // the create after the push landed, and the owner would read a
      // failure for a branch that is on origin.
      const request = {
        pulls: await checkedPulls(pulls()),
        place,
        head: command.head,
      }
      if (command.type === "git.push") {
        await pushPlace(request)
      } else {
        await openPullRequest({
          ...request,
          thread,
          title: command.title,
          body: command.body,
          draft: command.draft,
        })
      }
      return null
    } catch (error) {
      return refusalOf(command, error)
    }
  }
}

/** The refusal of a failed push or pull request. */
function refusalOf(command: OwnerGitCommand, error: unknown): Refusal {
  if (error instanceof HeadMoved) {
    return { code: REFUSAL.headMoved, message: error.message }
  }
  if (
    error instanceof PrRefusal ||
    error instanceof GitError ||
    error instanceof GithubError
  ) {
    return { code: REFUSAL.gitFailed, message: error.message }
  }
  return {
    code: REFUSAL.gitFailed,
    message:
      command.type === "pr.create"
        ? "The pull request failed. Look at the changes and the pull requests of the repository again."
        : "The push failed. Look at the changes again.",
  }
}
