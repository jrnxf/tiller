import {
  bashView,
  formatDuration,
  isBuiltinStep,
  type CallKind,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"
import { EXIT_PLAN_TOOL, OWNER_PLAN_DENY } from "@jrnxf/tiller/chat/protocol"
import {
  BotIcon,
  DatabaseIcon,
  FilePenLineIcon,
  FileTextIcon,
  FolderIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  ListTodoIcon,
  MailIcon,
  PencilIcon,
  SearchIcon,
  SparklesIcon,
  SquareTerminalIcon,
  Trash2Icon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import { LongText } from "./long-text"
import { MarkdownText } from "@/components/ai/markdown"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useElapsedSecs } from "@/hooks/use-elapsed-ms"

export function toolIcon(tool: string) {
  if (tool === "Agent") return <BotIcon />
  if (tool.includes("search")) return <SearchIcon />
  if (tool.startsWith("fetch") || tool.startsWith("rss")) return <GlobeIcon />
  if (tool.startsWith("memory") || tool.startsWith("kv"))
    return <DatabaseIcon />
  if (tool.startsWith("github") || tool.startsWith("pr.")) {
    return <GitPullRequestArrowIcon />
  }
  if (tool.startsWith("ci")) return <WorkflowIcon />
  if (tool.startsWith("mail")) return <MailIcon />
  return <WrenchIcon />
}

// A step with a block has the icon of its block. The format of the tool
// picks it, as it picks the block (M4 8, E1).
export function stepIcon(step: StreamStep) {
  if (step.format === "terminal") return <SquareTerminalIcon />
  if (step.format === "diff") return <FilePenLineIcon />
  return toolIcon(step.toolName ?? "tool")
}

/**
 * The kind icon of a step row: what the call did (ran, read, edited),
 * from its class. A call of no known kind has the icon of its tool.
 */
export function kindIcon(kind: CallKind, step: StreamStep) {
  switch (kind) {
    case "run":
      return <SquareTerminalIcon />
    case "read":
      return <FileTextIcon />
    case "search":
      return <SearchIcon />
    case "list":
      return <FolderIcon />
    case "edit":
      return <PencilIcon />
    case "delete":
      return <Trash2Icon />
    case "task":
      return <ListTodoIcon />
    case "skill":
      return <SparklesIcon />
    case "other":
      return stepIcon(step)
  }
}

/**
 * The clock of a call row that runs now, from its first whole second, so a
 * fast call never shows "0s" and then no time.
 *
 * An approval holds the call: the stream drops its start until the resume,
 * and keeps the time that it ran before (`ranMs`). The clock stops there,
 * and after the resume it counts on from that time, as Codex CLI keeps its
 * count across an approval view. The time is in the stream, so a row that
 * comes back after the card, or after a reload, keeps it.
 */
export function LiveTimer({
  startedAt,
  ranMs,
}: {
  /** Where the clock counts from (`callClockStart`). */
  startedAt: number | null
  ranMs: number
}) {
  const secs = useElapsedSecs(startedAt) ?? Math.floor(ranMs / 1000)
  if (secs < 1) return null
  return <span className="text-live">{formatDuration(secs)}</span>
}

/* ------------------------------------------------------------------
   Step kinds
------------------------------------------------------------------ */

export function IoBlock({
  label,
  value,
  destructive,
}: {
  label: string
  value: string
  destructive?: boolean
}) {
  return (
    <CodeBlock
      size="sm"
      variant={destructive ? "destructive" : "default"}
      className="bg-background"
    >
      <CodeBlockHeader>
        <CodeBlockTitle>{label}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-56">
        <LongText text={value} />
      </CodeBlockContent>
    </CodeBlock>
  )
}

export function inputText(step: StreamStep): string | null {
  return step.input === null ? null : JSON.stringify(step.input, null, 2)
}

/** The plan that an ExitPlanMode call gave, or null for any other call. */
export function planText(step: StreamStep): string | null {
  if (step.kind !== "tool" || step.toolName !== EXIT_PLAN_TOOL) return null
  const plan = step.input?.["plan"]
  return typeof plan === "string" && plan !== "" ? plan : null
}

/**
 * True for the deny of an ExitPlanMode call in a thread that the owner set
 * to plan mode. The deny kept the mode of the owner, so it is no failure.
 */
export function ownerPlanDeny(step: StreamStep): boolean {
  return (
    step.kind === "tool" &&
    step.toolName === EXIT_PLAN_TOOL &&
    step.output?.trim() === OWNER_PLAN_DENY
  )
}

/** The plan of an ExitPlanMode call, as the Markdown that it is. */
export function PlanBlock({ plan }: { plan: string }) {
  return (
    <CodeBlock size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>Plan</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={plan} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {/* The ring sits on a box around the scroller: the fade mask of the
          scroller would hide its top and bottom edges. */}
      <div className="ring-inset has-[>:focus-visible]:ring-3 has-[>:focus-visible]:ring-ring/50">
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region
          tabIndex={0}
          role="region"
          aria-label="Plan"
          className="max-h-96 scroll-fade-y overflow-auto px-2.5 py-2.5 text-sm outline-none"
        >
          <MarkdownText text={plan} className="[&_h1]:text-sm [&_h2]:text-sm" />
        </div>
      </div>
    </CodeBlock>
  )
}

export function showsError(step: StreamStep): boolean {
  if (ownerPlanDeny(step)) return false
  // A failed command of `claude` is a result with an exit code, or a
  // command that it stopped or moved to the background: its terminal block
  // shows it. A call that `claude` refused, as `<tool_use_error>`, has no
  // such end, so it shows as an error.
  if (
    isBuiltinStep(step) &&
    step.format === "terminal" &&
    step.output !== null
  ) {
    return step.isError && bashView(step).end.kind === "unknown"
  }
  return step.kind === "tool" && (step.status === "error" || step.isError)
}

/** What the model got when a call failed, and why the run failed there. */
export function CallError({
  failureMessage,
  output,
}: {
  failureMessage: string | null
  output: string | null
}) {
  if (!failureMessage && !output) return null
  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted p-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap">
      {/* The error of the tool is the reason of the run. The model gets
          only the result below it. */}
      {failureMessage && <p className="text-destructive">{failureMessage}</p>}
      {output && (
        <p
          className={
            failureMessage ? "text-muted-foreground" : "text-destructive"
          }
        >
          {output}
        </p>
      )}
    </div>
  )
}
