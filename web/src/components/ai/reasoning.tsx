import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { panelMotion } from "./panel-motion"
import { ThinkingLabel } from "./thinking"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

type ReasoningContext = {
  isStreaming: boolean
  duration: number | undefined
  startedAt: number | null
}
const Ctx = React.createContext<ReasoningContext | null>(null)

function useReasoning() {
  const context = React.useContext(Ctx)
  if (!context) throw new Error("Reasoning parts must be inside Reasoning")
  return context
}

/**
 * The thinking of the model. It is open while the model thinks, and closes
 * once 1s after. Thinking that ended before the page loaded starts closed,
 * so the page does not move on load.
 */
export function Reasoning({
  className,
  isStreaming = false,
  duration,
  startedAt = null,
  children,
}: {
  className?: string
  isStreaming?: boolean
  /** When the thinking began, on the runner clock, for the live count. */
  startedAt?: number | null
  /** Seconds of thinking, when known. */
  duration?: number
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(isStreaming)
  const [streamed, setStreamed] = React.useState(isStreaming)
  if (isStreaming && !streamed) {
    setStreamed(true)
    setOpen(true)
  }
  React.useEffect(() => {
    if (isStreaming || !streamed) return
    const timer = window.setTimeout(() => setOpen(false), 1000)
    return () => window.clearTimeout(timer)
  }, [isStreaming, streamed])
  return (
    <Ctx.Provider value={{ isStreaming, duration, startedAt }}>
      <Collapsible
        data-slot="reasoning"
        open={open}
        onOpenChange={setOpen}
        className={cn("flex min-w-0 flex-col", className)}
      >
        {children}
      </Collapsible>
    </Ctx.Provider>
  )
}

export function ReasoningTrigger({
  className,
  children,
}: {
  className?: string
  children?: React.ReactNode
}) {
  const { isStreaming, duration, startedAt } = useReasoning()
  return (
    <CollapsibleTrigger
      className={cn(
        "group/reasoning -ml-1.5 flex min-h-6 w-fit items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      {children ??
        (isStreaming ? (
          <ThinkingLabel since={startedAt} />
        ) : duration === undefined ? (
          <span>Thought</span>
        ) : (
          <span>Thought for {duration}s</span>
        ))}
      <ChevronRightIcon
        aria-hidden
        className="size-3.5 shrink-0 opacity-70 transition-transform duration-200 group-data-[panel-open]/reasoning:rotate-90"
      />
    </CollapsibleTrigger>
  )
}

export function ReasoningContent({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <CollapsibleContent className={panelMotion}>
      <div
        className={cn(
          "mt-1 border-l pl-3 text-sm leading-6 whitespace-pre-wrap text-muted-foreground italic",
          className,
        )}
      >
        {children}
      </div>
    </CollapsibleContent>
  )
}
