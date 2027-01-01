// Whether the work of a thread is safe (thread screens spec 5.8, "Landed"):
// a pull request merged it or a remote has it, and the folder holds nothing
// that can still get lost. The owner label and the needs-you mark read it.
import type { PullRequestView, ThreadGitWork } from "./thread"

export type LandedInput = {
  gitWork?: ThreadGitWork | undefined
  pullRequests?: readonly Pick<PullRequestView, "state">[] | undefined
}

/** The folder holds files, stashes or commits that no remote has. */
export function workLeft(work: ThreadGitWork): boolean {
  return work.uncommitted > 0 || (work.stashed ?? 0) > 0 || work.unpushed > 0
}

/**
 * Only counts that hold can say that work is safe: a read that goes on, a
 * failed read and a word of a newer runner never land.
 */
export function landedOf({ gitWork, pullRequests = [] }: LandedInput): boolean {
  if (gitWork?.state !== "known" && gitWork?.state !== "no-git") return false
  if (workLeft(gitWork)) return false
  return gitWork.pushed > 0 || pullRequests.some((pr) => pr.state === "merged")
}
