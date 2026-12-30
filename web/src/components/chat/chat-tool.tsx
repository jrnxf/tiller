import {
  agentCall,
  callArgument,
  callClockStart,
  callSummary,
  commandLine,
  partialCommandLine,
  commandOf,
  formatStepDuration,
  toolResultLine,
  type CallGroup,
  type StepApproval,
  type StreamStep,
  type SubagentEntry,
} from "@jrnxf/tiller/chat/client"
import { LoaderCircleIcon } from "lucide-react"
import * as React from "react"

import { ApprovalControlsContext, type HostApprovalCard } from "./approval-card"
import { CallDetail, callDiff, callTerminal, inTerminal } from "./call-detail"
import { useOpenCall } from "./call-sheet"
import { CodeSpans } from "./code-spans"
import { DiffCounts } from "./diff-block"
import {
  CallError,
  IoBlock,
  inputText,
  LiveTimer,
  showsError,
  stepIcon,
  toolIcon,
} from "./steps"
import { TerminalEndNote } from "./terminal-block"
import { panelMotion } from "@/components/ai/panel-motion"
import {
  Tool,
  ToolContent,
  ToolHeader,
  type ToolState,
} from "@/components/ai/tool"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/** The state of one call, in the words of AI Elements. */
export function stepState(step: StreamStep): ToolState {
  if (step.approval?.state === "denied") return "output-denied"
  if (step.approval?.state === "cancelled") return "output-cancelled"
  if (step.status === "running") return "input-available"
  if (showsError(step)) return "output-error"
  if (step.status === "stopped" || step.status === "dropped") {
    return "output-stopped"
  }
  return "output-available"
}

/** The state of the calls of one tool in a turn. */
export function groupState(group: CallGroup): ToolState {
  const [only] = group.steps
  if (group.steps.length === 1 && only !== undefined) return stepState(only)
  if (group.running > 0) return "input-available"
  if (group.errors > 0) return "output-error"
  if (group.ok === 0 && group.stopped > 0) return "output-stopped"
  return "output-available"
}

/** The icon of a call in the timeline: its tool, or a cross when it failed. */
export function groupIcon(group: CallGroup) {
  const [only] = group.steps
  return group.steps.length === 1 && only !== undefined
    ? stepIcon(only)
    : toolIcon(group.toolName)
}

const PILL: Partial<Record<StreamStep["status"], string>> = {
  // The SDK keeps one deferred call of a turn. The model calls the others
  // again after the resume.
  dropped: "Dropped",
  stopped: "Stopped",
}

function pillOf(step: StreamStep): string | undefined {
  if (step.approval?.state === "denied") return undefined
  if (step.approval?.state === "cancelled") return undefined
  if (showsError(step)) return "Failed"
  return PILL[step.status] ?? (step.reused ? "reused" : undefined)
}

const VERB: Partial<Record<ToolState, string>> = {
  "output-denied": "Denied",
  "output-cancelled": "Not run",
}

const NOTE: Partial<Record<ToolState, string>> = {
  "output-denied": "you denied this call",
  "output-cancelled": "the run ended before your answer",
}

/** The calls of a subagent, as its Agent line counts them. */
function subagentCount(group: CallGroup, running: boolean): string {
  const count = group.subagent.filter((e) => e.kind === "call").length
  if (count === 0) return running ? "starting" : ""
  if (running) return `call ${count}`
  return count === 1 ? "1 call" : `${count} calls`
}

/** A step of a subagent that is not a call: what it wrote or thought. */
function SubagentWords({ step }: { step: StreamStep }) {
  const text = step.text.trim()
  const running = step.status === "running"
  if (text === "" && !running) return null
  return (
    <p
      data-slot="subagent-step"
      data-step={step.step}
      className={cn(
        "py-0.5 text-ui leading-5 wrap-break-word whitespace-pre-wrap",
        step.kind === "thinking"
          ? "text-muted-foreground italic"
          : "text-foreground/90",
      )}
    >
      <CodeSpans text={text} />
      {running && <span className="caret" />}
    </p>
  )
}

/**
 * The steps of a subagent, on the rail of its Agent call. Each call opens
 * as a call of the main model does. A subagent of a subagent is one more
 * rail.
 */
function SubagentRail({ entries }: { entries: SubagentEntry[] }) {
  if (entries.length === 0) return null
  return (
    <div
      data-slot="subagent-rail"
      className="ml-[calc(0.4375rem-0.5px)] flex flex-col gap-0.5 border-l pl-[calc(0.9375rem-0.5px)]"
    >
      {entries.map((entry) =>
        entry.kind === "call" ? (
          <div
            key={entry.group.id}
            data-slot="subagent-step"
            data-step={entry.group.steps[0]?.step}
          >
            <ChatTool group={entry.group} failureMessage={null} icon />
          </div>
        ) : (
          <SubagentWords key={entry.step.step} step={entry.step} />
        ),
      )}
    </div>
  )
}

/** What the line of a single call shows after its name. */
function Summary({ step }: { step: StreamStep }) {
  if (step.toolName === "Agent") {
    const agent = agentCall(step.input)
    return (
      <>
        {agent.name !== null && `${agent.name} `}
        {agent.task !== null && (
          <span className="font-sans text-ui">{agent.task}</span>
        )}
      </>
    )
  }
  // The input of a call comes after its start. Until then, a Bash call
  // shows its command as the model writes it, and any other call nothing.
  if (step.input === null && step.status === "running") {
    return partialCommandLine(step.partialCommand ?? "")
  }
  const argument =
    step.format === "terminal"
      ? commandLine(commandOf(step.input))
      : callArgument(step)
  // A result that is not a diff or a terminal, such as "Saved the note
  // trip.", shows on a wide line. The result of an Agent call starts with
  // the hand-back frame of `claude`, so it shows none.
  const result =
    stepState(step) === "output-available" &&
    step.format !== "terminal" &&
    step.format !== "diff"
      ? toolResultLine(step.output)
      : ""
  return (
    <>
      {argument}
      {result !== "" && (
        <span className="hidden font-sans @md/tr:inline">
          {argument !== "" && " · "}
          {result}
        </span>
      )}
    </>
  )
}

/** What the line says after the call: its count, note or result, then its time. */
function callMeta(
  group: CallGroup,
  state: ToolState,
  ms: number | null,
): React.ReactNode {
  const what = metaOf(group, state)
  // A call under 1s gets no time, so the quick calls stay quiet.
  const time = ms !== null && ms >= 1000 ? formatStepDuration(ms) : null
  if (time === null) return what
  if (what === null) return time
  return (
    <>
      {what} · {time}
    </>
  )
}

function metaOf(group: CallGroup, state: ToolState): React.ReactNode {
  const [only] = group.steps
  if (group.steps.length > 1) return `×${group.steps.length}`
  if (only === undefined) return null
  const note = NOTE[state]
  if (note !== undefined) return note
  if (only.toolName === "Agent") {
    return subagentCount(group, group.running > 0) || null
  }
  const diff = callDiff(only)
  if (diff !== null) return <DiffCounts view={diff.view} />
  if (inTerminal(only) && only.output !== null) {
    const { end } = callTerminal(only)
    // A live, stopped or unknown end has no note.
    if (end.kind === "running" || end.kind === "stopped") return null
    if (end.kind === "unknown") return null
    return <TerminalEndNote end={end} />
  }
  return null
}

/** The parts that are set, with " · " between them. */
function joined(parts: React.ReactNode[]): React.ReactNode {
  const set = parts.filter(
    (part) => part !== null && part !== undefined && part !== false,
  )
  return set.map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && " · "}
      {part}
    </React.Fragment>
  ))
}

/** What a single call opens to. */
function Detail({
  group,
  step,
  state,
  failureMessage,
}: {
  group: CallGroup
  step: StreamStep
  state: ToolState
  failureMessage: string | null
}) {
  const input = inputText(step)
  if (state === "output-denied") {
    const note = step.approval?.note
    return (
      <>
        {input && <IoBlock label="Input" value={input} />}
        {step.output !== null ? (
          <IoBlock label="Output" value={step.output} />
        ) : (
          // A dropped call gets no result. The model reads the denial when
          // it makes the call again.
          note && <IoBlock label="Your note" value={note} />
        )}
      </>
    )
  }
  if (state === "output-cancelled") {
    return input && <IoBlock label="Input" value={input} />
  }
  if (step.toolName === "Agent" && group.subagent.length > 0) {
    return (
      <>
        {showsError(step) && (
          <CallError failureMessage={failureMessage} output={step.output} />
        )}
        <SubagentRail entries={group.subagent} />
      </>
    )
  }
  if (state === "output-error") {
    return (
      <>
        <CallError failureMessage={failureMessage} output={step.output} />
        {input && <IoBlock label="Input" value={input} />}
      </>
    )
  }
  // Any tool can send output while it runs.
  if (state === "input-available" && !inTerminal(step)) {
    return step.liveOutput !== null ? (
      <IoBlock label="Output so far" value={step.liveOutput} />
    ) : (
      input && <IoBlock label="Input" value={input} />
    )
  }
  return <CallDetail step={step} />
}

/**
 * One call, or the calls of one tool in a turn, as a quiet line that opens
 * in place. A call stays closed while it runs and after it ends, so the
 * timeline does not grow and shrink under the reader. It opens only on a
 * click, or on the error of the call where the run failed. On a phone, a
 * call that the sheet holds opens there.
 */
export function ChatTool({
  group,
  failureMessage,
  icon = false,
  inSheet = false,
  title,
  summary,
  note,
  recovered = false,
  durationMs,
  after,
  wide = false,
}: {
  group: CallGroup
  /** Why the run failed, when it failed at this call. */
  failureMessage: string | null
  /** Draw the icon in the line. The timeline draws it otherwise. */
  icon?: boolean
  /** The sheet of a phone holds the calls of the group (`sheetCalls`). */
  inSheet?: boolean
  /** In place of the tool name, as "Edit" for a command that edits a file. */
  title?: React.ReactNode
  /** In place of the argument of the call. */
  summary?: React.ReactNode
  /** Before the meta of the call, as "via sed". */
  note?: React.ReactNode
  /** The call failed and the run went on: grey, with no red pill. */
  recovered?: boolean
  /** In place of the time of the group, as a time from the step start. */
  durationMs?: number
  /** After the meta of the call, as a time bar or a live clock. */
  after?: React.ReactNode
  /** The line takes the full width (see `ToolHeader`). */
  wide?: boolean
}) {
  const [only] = group.steps
  const many = group.steps.length > 1
  const state = groupState(group)
  const phone = useIsPhone()
  const openSheet = useOpenCall()
  const [open, setOpen] = React.useState<boolean>()
  const auto = only !== undefined && !many && failureMessage !== null
  if (only === undefined) return null
  const sheet = inSheet && !many && phone
  const verb = many ? undefined : VERB[state]
  const pill = recovered
    ? undefined
    : many
      ? state === "output-error"
        ? `${group.errors} failed`
        : undefined
      : pillOf(only)
  const meta = callMeta(group, state, durationMs ?? group.durationMs)
  return (
    <Tool
      data-call={group.toolName}
      open={open ?? auto}
      onOpenChange={(next) => {
        // The sheet holds this call on a phone, with the calls around it.
        if (next && sheet) {
          openSheet(only.step)
          return
        }
        setOpen(next)
      }}
    >
      <ToolHeader
        state={state}
        icon={icon ? groupIcon(group) : null}
        title={
          <>
            {verb && `${verb} `}
            <span className="font-mono text-ui">{title ?? group.toolName}</span>
          </>
        }
        summary={
          summary ?? (many ? callSummary(group).text : <Summary step={only} />)
        }
        meta={
          note === undefined && !recovered && after === undefined ? (
            meta
          ) : (
            <span className="inline-flex items-center gap-1.5">
              {joined([
                note,
                meta,
                recovered && <span className="italic">recovered</span>,
              ])}
              {after}
            </span>
          )
        }
        pill={pill}
        wide={wide}
      />
      <ToolContent>
        {many ? (
          <div className="flex flex-col gap-0.5 pl-3">
            {group.each.map((one) => (
              <ChatTool
                key={one.id}
                group={one}
                failureMessage={null}
                icon
                inSheet={inSheet}
              />
            ))}
          </div>
        ) : (
          <Detail
            group={group}
            step={only}
            state={state}
            failureMessage={failureMessage}
          />
        )}
      </ToolContent>
    </Tool>
  )
}

/* ------------------------------------------------------------------
   The step row
------------------------------------------------------------------ */

/** How a step row looks: plain, failed, or waiting for the owner. */
export type StepTone = "plain" | "failed" | "waits"

/**
 * The grid of a step row: the kind icon, what the step did, and its result
 * at the right edge. Each row is 38px high: a 22px line and 8px above and
 * below it.
 */
export const STEP_ROW_GRID =
  "grid w-full grid-cols-[1.125rem_minmax(0,1fr)_auto] items-start gap-2.5 px-3 py-2 text-left text-ui leading-5.5"

/** The kind icon at the start of a step row. */
export function StepIcon({
  children,
  tone = "plain",
}: {
  children: React.ReactNode
  tone?: StepTone
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-5.5 items-center [&_svg]:size-3.5",
        tone === "failed"
          ? "text-destructive"
          : tone === "waits"
            ? "text-attn"
            : "text-muted-foreground/70",
      )}
    >
      {children}
    </span>
  )
}

/** The wall clock of a step, as "12:31". It shows on hover only. */
export function StepClock({ at }: { at: number | null }) {
  if (at === null) return null
  const text = new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })
  return (
    <span className="invisible font-mono text-xs group-hover/row:visible max-sm:hidden">
      {text}
    </span>
  )
}

/** "12 lines": the size of an output, for the right edge of its row. */
function outputWords(output: string | null): string {
  if (output === null || output.trim() === "") return ""
  const lines = output.trimEnd().split("\n").length
  return lines === 1 ? "1 line" : `${lines} lines`
}

/**
 * What a step row shows after the tool name: the command, the path or the
 * first plain input value. No result: that goes at the right edge.
 */
function rowArgument(step: StreamStep): string {
  // The input of a call comes after its start. Until then, a Bash call
  // shows its command as the model writes it, and any other call nothing.
  if (step.input === null && step.status === "running") {
    return partialCommandLine(step.partialCommand ?? "")
  }
  return step.format === "terminal"
    ? commandLine(commandOf(step.input))
    : callArgument(step)
}

/** The words of a host card for an answered approval, or null. */
function answeredWords(
  approval: StepApproval | null,
  host: HostApprovalCard | undefined,
): string | null {
  if (approval == null || host === undefined || !host.shows(approval)) {
    return null
  }
  return host.answeredLabel?.(approval) ?? null
}

/** The words of an approved call, or null for a call with no approval. */
function approvedWords(
  approval: StepApproval | null,
  host: HostApprovalCard | undefined,
): string | null {
  if (approval?.state !== "approved") return null
  return answeredWords(approval, host) ?? "approved by you"
}

/** What a step row says at its right edge, before its time. */
function rowResult(
  group: CallGroup,
  state: ToolState,
  tone: StepTone,
  recovered: boolean,
  host: HostApprovalCard | undefined,
): React.ReactNode {
  const [only] = group.steps
  if (only === undefined) return null
  if (tone === "waits") return <span className="text-attn">waits for you</span>
  if (state === "output-denied") {
    return answeredWords(only.approval, host) ?? "denied by you"
  }
  if (state === "output-cancelled") return "not run"
  if (tone === "failed") return <span className="text-destructive">failed</span>
  if (state === "output-error") {
    return recovered ? <span className="italic">recovered</span> : "failed"
  }
  if (state === "output-stopped") return PILL[only.status]?.toLowerCase()
  const meta = metaOf(group, state)
  const approved = approvedWords(only.approval, host)
  if (meta !== null) return joined([meta, approved])
  if (approved !== null) return approved
  if (
    state === "output-available" &&
    only.format !== "terminal" &&
    only.format !== "diff" &&
    only.toolName !== "Agent"
  ) {
    return outputWords(only.output) || null
  }
  return null
}

/**
 * One step of the work, as one row of the box: the kind icon, the tool and
 * its argument, and the result at the right edge (exit 1, +2 −1, 12 lines).
 * A click opens the input and the output of the call under the row. On a
 * phone, a call that the sheet holds opens there.
 */
export function StepRow({
  group,
  icon,
  tone = "plain",
  failureMessage,
  inSheet = false,
  title,
  summary,
  recovered = false,
  durationMs,
  live = false,
  clockAt,
  bare = false,
}: {
  group: CallGroup
  /** The kind icon of the step. */
  icon: React.ReactNode
  tone?: StepTone
  /** Why the run failed, when it failed at this call. */
  failureMessage: string | null
  /** The sheet of a phone holds the call (`sheetCalls`). */
  inSheet?: boolean
  /** In place of the tool name, as "Edit" for a command that edits a file. */
  title?: React.ReactNode
  /** In place of the argument of the call. */
  summary?: React.ReactNode
  /** The call failed and the run went on. */
  recovered?: boolean
  /** The time of the call from its step start. */
  durationMs?: number
  /** The call runs now: a spinner takes the place of the result. */
  live?: boolean
  /** When the step started, on the browser clock, for the hover time. */
  clockAt: number | null
  /**
   * A line of its own outside the box of rows, as a live call under a fold.
   * Its icon lines up with the text of the reply.
   */
  bare?: boolean
}) {
  const [only] = group.steps
  const many = group.steps.length > 1
  const state = groupState(group)
  const phone = useIsPhone()
  const openSheet = useOpenCall()
  const host = React.use(ApprovalControlsContext).card
  const [open, setOpen] = React.useState(false)
  if (only === undefined) return null
  const sheet = inSheet && !many && phone
  const verb = many ? undefined : VERB[state]
  // A denied call never runs, so it shows its answer at once.
  const spinning = live && state !== "output-denied"
  const ms = durationMs ?? group.durationMs
  const time =
    !spinning && ms !== null && ms >= 1000 ? formatStepDuration(ms) : null
  // An approved call that runs keeps "approved by you" beside its spinner,
  // so the words do not go for the frames between the answer and the result.
  const result = spinning
    ? many
      ? null
      : approvedWords(only.approval, host)
    : rowResult(group, state, tone, recovered, host)
  return (
    <Collapsible
      data-slot="step"
      data-step={only.step}
      data-tone={tone}
      open={open}
      onOpenChange={(next) => {
        if (next && sheet) {
          openSheet(only.step)
          return
        }
        setOpen(next)
      }}
      render={
        <div
          className={cn(
            bare && "-mx-3 rounded-md",
            tone === "failed" && "bg-destructive/8",
            tone === "waits" && "bg-attn-soft",
          )}
        />
      }
    >
      <CollapsibleTrigger
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button
            type="button"
            className={cn(
              STEP_ROW_GRID,
              "group/row outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
              bare && "rounded-md",
              tone === "plain" &&
                "hover:bg-muted/60 data-[panel-open]:bg-muted/40",
            )}
          />
        }
      >
        <StepIcon tone={tone}>{icon}</StepIcon>
        <span className="min-w-0 truncate text-muted-foreground">
          <span className="mr-1.5 font-medium text-foreground">
            {verb && `${verb} `}
            {title ?? group.toolName}
          </span>
          <span className="font-mono text-xs text-foreground/85">
            {summary ?? (many ? callSummary(group).text : rowArgument(only))}
          </span>
        </span>
        <span className="flex h-5.5 items-center gap-2.5 text-xs whitespace-nowrap text-muted-foreground num">
          {result !== null && result !== undefined && result !== "" && (
            <span data-slot="step-result" className="max-w-[14rem] truncate">
              {result}
            </span>
          )}
          {spinning && (
            <LoaderCircleIcon
              aria-label="Runs now"
              className="size-3.5 animate-spin text-live motion-reduce:animate-none"
            />
          )}
          {/* The live clock of the call, from when it starts to run (spec
              4.4). While the model writes the input, it has none. */}
          {spinning && !many && (
            <LiveTimer startedAt={callClockStart(only)} ranMs={only.ranMs} />
          )}
          {time !== null && <span>{time}</span>}
          <StepClock at={clockAt} />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className={panelMotion}>
        <div className="flex min-w-0 flex-col gap-2 pr-3 pb-3 pl-10">
          {many ? (
            <div className="flex flex-col gap-0.5">
              {group.each.map((one) => (
                <ChatTool
                  key={one.id}
                  group={one}
                  failureMessage={null}
                  icon
                  inSheet={inSheet}
                />
              ))}
            </div>
          ) : (
            <Detail
              group={group}
              step={only}
              state={state}
              failureMessage={failureMessage}
            />
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
