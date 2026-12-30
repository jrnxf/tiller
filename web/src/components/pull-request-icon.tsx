// The icon of a pull request, and the badge of the pull requests of a row.
import {
  pullRequestStatus,
  type PullRequestView,
} from "@jrnxf/tiller/chat/client"
import {
  CircleXIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "lucide-react"

export function PullRequestIcon({ pr }: { pr: PullRequestView }) {
  if (pr.state === "merged") return <GitMergeIcon className="text-merged" />
  if (pr.state === "closed") {
    return <GitPullRequestClosedIcon className="text-muted-foreground" />
  }
  const status = pullRequestStatus(pr)
  if (status === "failed") return <CircleXIcon className="text-fail" />
  // A draft is not ready, and an unknown state is no good news: no green.
  if (pr.draft === true) {
    return <GitPullRequestDraftIcon className="text-muted-foreground" />
  }
  if (pr.state === "unknown") {
    return <GitPullRequestIcon className="text-muted-foreground" />
  }
  return (
    <GitPullRequestIcon
      className={status === "running" ? "text-live" : "text-pass"}
    />
  )
}

/**
 * The pull requests of a row: the number of the one, or "5 PRs" for more. As
 * an icon, "+4" counts the others, as T3 Code does.
 * The icon is the one that matters most: a failed one, else the newest open
 * one, else the newest.
 */
export function PullRequestBadge({
  pullRequests,
  iconOnly = false,
}: {
  pullRequests: readonly PullRequestView[] | undefined
  /** The icon with no number of the pull request. */
  iconOnly?: boolean
}) {
  // The runner sends them in the order of their link to the thread.
  const newest = (pullRequests ?? []).toReversed()
  const open = newest.filter((pr) => pr.state === "open")
  const pr =
    open.find((each) => pullRequestStatus(each) === "failed") ??
    open[0] ??
    newest[0]
  if (pr === undefined) return null
  const many = newest.length > 1
  if (iconOnly) {
    const label = many
      ? `${newest.length} pull requests`
      : `#${pr.number} ${pr.title}`
    return (
      <span
        role="img"
        data-slot="row-pull-requests"
        aria-label={label}
        title={label}
        className="flex shrink-0 items-center gap-0.75 num [&>svg]:size-3.25"
      >
        <PullRequestIcon pr={pr} />
        {many && `+${newest.length - 1}`}
      </span>
    )
  }
  return (
    <span
      data-slot="row-pull-requests"
      title={many ? `${newest.length} pull requests` : pr.title}
      className="flex min-w-0 items-center gap-0.75 text-xs text-muted-foreground num [&>svg]:size-3 [&>svg]:shrink-0"
    >
      <PullRequestIcon pr={pr} />
      <span className="truncate">
        {many ? `${newest.length} PRs` : `#${pr.number}`}
      </span>
    </span>
  )
}
