// The row of a pull request that a turn linked (tools for threads, issue
// 08): "Opened #421" or "Linked #421", at the place of the `pr.link` entry.
import { type PullRequestLine } from "@jrnxf/tiller/chat/client"
import { GitPullRequestIcon } from "lucide-react"

/** "Opened #421" or "Linked #421": a pull request that the turn linked. */
export function PullRequestRow({ line }: { line: PullRequestLine }) {
  return (
    <p
      data-slot="thread-pr-link"
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
    >
      <GitPullRequestIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="shrink-0">
        {line.how === "opened" ? "Opened" : "Linked"}
      </span>
      {line.url === null ? (
        <span className="min-w-0 truncate text-foreground">
          <span className="font-medium num">#{line.number}</span> {line.title}
        </span>
      ) : (
        <a
          href={line.url}
          target="_blank"
          rel="noreferrer"
          className="min-w-0 truncate text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
        >
          <span className="font-medium num">#{line.number}</span> {line.title}
        </a>
      )}
    </p>
  )
}
