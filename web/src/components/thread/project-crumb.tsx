import { shortNameIn } from "@jrnxf/tiller/chat/client"

import { useThreadListValue } from "@/app/thread-list"
import { RepoMark } from "@/components/repo-mark"
import { ProjectName } from "@/components/row-fields"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"

/**
 * The project of a thread, or of a new one, before its title: the mark, the name as the
 * sidebar shows it, and a slash. A tooltip and the accessible name give the
 * whole name. In a narrow bar only the mark stays, so the title keeps its room.
 */
export function ProjectCrumb({
  label,
  repository,
}: {
  label: string
  repository: string | undefined
}) {
  const name = useThreadListValue(({ groups }) => shortNameIn(groups, label))
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={label}
              data-slot="thread-project"
              className="inline-flex shrink-0 cursor-default items-center gap-2 rounded-[4px] text-sm font-medium text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          }
        >
          <RepoMark label={label} repository={repository} />
          <span className="hidden max-w-40 min-w-0 @3xl/thread-top-bar:flex">
            <ProjectName name={name} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start">
          {label}
        </TooltipContent>
      </Tooltip>
      <span
        aria-hidden
        className="hidden shrink-0 text-sm text-muted-foreground/60 @3xl/thread-top-bar:inline"
      >
        /
      </span>
    </>
  )
}
