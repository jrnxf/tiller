import {
  bashView,
  builtinDiff,
  diffView,
  formatStepDuration,
  isBuiltinStep,
  terminalView,
  type DiffView,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"

import { DiffBlock } from "./diff-block"
import { IoBlock, inputText, PlanBlock, planText, showsError } from "./steps"
import { TerminalBlock } from "./terminal-block"

import type * as React from "react"

/** The time of a call. A call of a few milliseconds must not read as no time. */
export function callDuration(ms: number | null): string {
  if (ms === null) return ""
  return ms < 50 ? "<0.1s" : formatStepDuration(ms)
}

/**
 * The diff of a call with the diff format: from its result, or from the
 * input of an Edit or Write of `claude`. A failed Edit or Write changed
 * nothing, so it has no diff and shows its error.
 */
export function callDiff(
  step: StreamStep,
): { view: DiffView; text: string | null } | null {
  if (step.format !== "diff") return null
  if (isBuiltinStep(step)) return showsError(step) ? null : builtinDiff(step)
  const view = diffView(step)
  return view === null ? null : { view, text: step.output }
}

/** The terminal of a call with the terminal format, as `claude` or a tool wrote it. */
export function callTerminal(step: StreamStep) {
  return isBuiltinStep(step) ? bashView(step) : terminalView(step)
}

/**
 * True when the call shows in its terminal block: live, then with its
 * result, and with what came when the run ended before it. A failed call
 * has no command result, so it shows as any tool. So does a dropped call,
 * except one whose live output is here: it keeps that output.
 */
export function inTerminal(step: StreamStep): boolean {
  return (
    step.format === "terminal" &&
    !showsError(step) &&
    (step.output !== null ||
      step.status === "running" ||
      step.status === "stopped" ||
      (step.liveOutput ?? "") !== "")
  )
}

/**
 * What the call sent and got: its diff, its terminal or its input and output.
 * `inputAction` is a row under the input, as the cut marker of Codex sits
 * under the command. The terminal and the diff hold the input, so the row
 * sits under them. With no row, the markup is the same as before.
 */
export function CallDetail({
  step,
  inputAction,
  foot = "",
}: {
  step: StreamStep
  inputAction?: React.ReactNode
  /** One line under the output, as "Ran for 2s". */
  foot?: string
}) {
  const withAction = (block: React.ReactNode) =>
    // A plain value that React renders as nothing (undefined, null, a boolean
    // or an empty string) gets no wrapper.
    inputAction === undefined ||
    inputAction === null ||
    typeof inputAction === "boolean" ||
    inputAction === "" ? (
      block
    ) : (
      <div className="flex flex-col gap-1">
        {block}
        {inputAction}
      </div>
    )
  if (inTerminal(step)) {
    return withAction(
      <TerminalBlock
        view={callTerminal(step)}
        startedAt={step.callStartedAt}
        limitSec={step.limitSec}
        foot={foot}
      />,
    )
  }
  const diff = callDiff(step)
  // The thread view does not reach this wrap today: a thread `step.start`
  // has no format. It stays so a format tag keeps the action.
  if (diff !== null && diff.text !== null) {
    return withAction(<DiffBlock view={diff.view} text={diff.text} />)
  }
  // The plan of an ExitPlanMode call is Markdown, so it shows formatted.
  const plan = planText(step)
  const input = inputText(step)
  return (
    <div className="flex flex-col gap-2">
      {plan !== null
        ? withAction(<PlanBlock plan={plan} />)
        : input && withAction(<IoBlock label="Input" value={input} />)}
      {step.output !== null && (
        <IoBlock
          label="Output"
          value={step.output}
          destructive={showsError(step)}
        />
      )}
      {foot !== "" && (
        <p className="meta-size leading-4 text-muted-foreground">{foot}</p>
      )}
    </div>
  )
}
