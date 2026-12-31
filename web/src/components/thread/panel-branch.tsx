// The branch of a thread under the Changes head of its panel (thread screens
// spec 5.7): the name, which a press copies, then its commits past the base
// and where the thread works.
import { CheckIcon, CopyIcon, GitBranchIcon } from "lucide-react"
import * as React from "react"

import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"

import type { BranchLines } from "@jrnxf/tiller/chat/client"

const NAME = "flex h-7 max-w-full items-center gap-1.5 self-start"

export function PanelBranch({ name, none, detail }: BranchLines) {
  const [copied, setCopied] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (copied === null) return
    const timer = setTimeout(() => setCopied(null), 2_000)
    return () => clearTimeout(timer)
  }, [copied])
  const done = copied !== null && copied === name
  return (
    <div data-slot="thread-panel-branch" className="mb-1.5 flex flex-col">
      {name === null ? (
        <p className={NAME}>
          <GitBranchIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate" title={none}>
            {none}
          </span>
        </p>
      ) : (
        <button
          type="button"
          data-slot="thread-panel-copy-branch"
          title={name}
          aria-label={`Copy the branch name ${name}`}
          onClick={() => {
            navigator.clipboard.writeText(name).then(
              () => setCopied(name),
              () =>
                toast.add({
                  title: "Could not copy the branch name",
                  description: name,
                  timeout: 8_000,
                }),
            )
          }}
          className={cn(
            NAME,
            "relative -ml-1.5 rounded px-1.5 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-0.5 pointer-coarse:after:-bottom-3.5",
          )}
        >
          <GitBranchIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate font-mono text-xs">{name}</span>
          {done ? (
            <CheckIcon aria-hidden className="size-3 shrink-0" />
          ) : (
            <CopyIcon
              aria-hidden
              className="size-3 shrink-0 text-muted-foreground"
            />
          )}
        </button>
      )}
      <p className="meta-size text-muted-foreground">{detail}</p>
      <span role="status" className="sr-only">
        {done && "Branch name copied"}
      </span>
    </div>
  )
}
