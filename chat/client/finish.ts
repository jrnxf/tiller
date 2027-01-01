// What a thread with no next step left behind: the one rule of the board and
// of the owner label. "Landed" says that the work is safe, so it holds only
// for work that a pull request merged or that a remote has. A thread with
// something left, or with facts that nobody read, is only done.
import { landedOf } from "../protocol/landed"

import type { PullRequestView, ThreadGitWork } from "../protocol"

export type Finish = {
  /** The work is merged or pushed, and nothing is left. */
  landed: boolean
  /** The runner reads the folder of the turn that just ended. */
  reading: boolean
  /**
   * Work that can still get lost: "Uncommitted: 2 files", or null. During a
   * read it is what the read before found.
   */
  left: string | null
  /** The line of the row: `left`, or what came of the thread. */
  text: string
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** "#12 merged", "2 PRs merged", or null. */
function mergedText(pullRequests: readonly PullRequestView[]): string | null {
  const merged = pullRequests.filter((pr) => pr.state === "merged")
  const [first] = merged
  if (first === undefined) return null
  return merged.length === 1
    ? `#${first.number} merged`
    : `${merged.length} PRs merged`
}

/** The mark of a folder that another thread used at the same time. */
const folderOf = ({ shared }: ThreadGitWork) =>
  shared === true ? " · shared folder" : ""

function leftOf(work: ThreadGitWork): string | null {
  const { uncommitted, stashed = 0, unpushed } = work
  const parts = [
    ...(uncommitted > 0 ? [`Uncommitted: ${count(uncommitted, "file")}`] : []),
    ...(stashed > 0 ? [`Stashed: ${count(stashed, "change")}`] : []),
    ...(unpushed > 0 ? [`Not pushed: ${count(unpushed, "commit")}`] : []),
  ]
  return parts.length === 0 ? null : parts.join(" · ") + folderOf(work)
}

export function finishOf({
  gitWork,
  pullRequests = [],
}: {
  gitWork?: ThreadGitWork | undefined
  pullRequests?: readonly PullRequestView[] | undefined
}): Finish {
  const merged = mergedText(pullRequests)
  // One rule with the needs-you mark of the runner (`landedOf`).
  const landed = landedOf({ gitWork, pullRequests })
  const done = (text: string, more: Partial<Finish> = {}): Finish => ({
    landed,
    reading: false,
    left: null,
    text,
    ...more,
  })
  /** What the counts say is left, or null. */
  const left = gitWork === undefined ? null : leftOf(gitWork)
  if (gitWork?.state === "reading") {
    return done(merged ?? "", { reading: true, left })
  }
  if (gitWork?.state !== "known" && gitWork?.state !== "no-git") {
    return done(merged ?? "Changes not known")
  }
  const { pushed } = gitWork
  if (left !== null) return done(left, { left })
  if (merged !== null) return done(merged)
  if (pushed > 0) {
    // Nothing is left, so it does not matter whose of two threads it was.
    return done(`Pushed · ${count(pushed, "commit")}${folderOf(gitWork)}`)
  }
  if (gitWork.plan === true) return done("Plan only")
  return done(gitWork.state === "no-git" ? "Not in git" : "No changes")
}
