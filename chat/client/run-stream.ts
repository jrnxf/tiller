// The browser side of the run stream (spec 5.4).
//
// The reducer is pure: frames in, state out. It needs no browser, so the
// tests run it with `bun test`. The session hook (session-stream.ts) feeds it
// the frames of each segment of a session.

import {
  cutsOf,
  fromSdkName,
  type ApiClock,
  type ApiCommandDelta,
  type ApiLogged,
  type ApiOutputFormat,
  type ApiRunDelta,
  type ApiRunEnd,
  type ApiStepStart,
  type ApiToolInput,
  type ApiToolOutput,
  type ApprovalPullRequest,
  type ApprovalState,
  type AttachmentRef,
  type ChangeSummary,
  type CheckStepRecord,
  type Cut,
  type JsonObject,
  type RunState,
  type StepKind,
  type StepStatus,
  type StoredEvent,
  type TokenCounts,
} from "../protocol"
import { partialCommandLine } from "./steps"
import { awaitsStoredApproval } from "./transcript"

/* ------------------------------------------------------------------
   The run stream: state
------------------------------------------------------------------ */

export type ApiJsonObject = JsonObject

/** One step of the transcript, in the order the run started it. */
export type StreamStep = {
  step: number
  kind: StepKind
  status: "running" | StepStatus
  /** Set on a tool step. */
  toolName: string | null
  toolUseId: string | null
  /**
   * The tool use id of the Agent call whose subagent made this step (M4 8,
   * E6). Null for a step of the main loop.
   */
  parentToolUseId: string | null
  /** The text of a text or thinking step. It grows with the deltas. */
  text: string
  /** The input of a tool call. Null until `tool.input` arrives. */
  input: ApiJsonObject | null
  /**
   * The argument of a call so far, while the model writes it: the
   * `command.delta` frames joined. That is the command of a Bash call as it
   * grows, or the whole path of a file call. Null before the first one.
   * `input` holds the whole value once it comes.
   */
  partialCommand: string | null
  /**
   * When the command of a Bash call first had text to show while the model
   * wrote it (`partialCommandLine`), on the clock of the runner. The row
   * of the call counts its reveal and its display time from here. Null
   * until then, and when no delta came.
   */
  commandShownAt: number | null
  /** The text of the tool result. Null until the tool returns. */
  output: string | null
  /**
   * The diff of an Edit or Write result, with the line numbers of both
   * files (`tool.result`, thread protocol spec 5.2). Unset when the result
   * has none.
   */
  resultDiff?: string
  /**
   * How the UI shows the result of a tool call (M4 8, E1): the format of its
   * tool, never its name. Null for a text or thinking step, and for a call
   * whose step.start frame gave none.
   */
  format: ApiOutputFormat | null
  /**
   * The output that the tool sent while the call runs (M4 8, E2): at most
   * its last `LIVE_OUTPUT_CHARS` characters. Null before the first chunk, and
   * after the result, which holds the output.
   */
  liveOutput: string | null
  /** True once the live output went over the cap: its start is gone. */
  liveCut: boolean
  /** The time limit of the call in seconds. Null when its tool states none. */
  limitSec: number | null
  isError: boolean
  /**
   * The start of the step, for the duration of a step that runs now. Each
   * time of a step is the time that the log took its event, on the clock of
   * the runner (see `RunView.clockOffsetMs`). Null when the frame had no
   * time. A resume after a wait moves it.
   */
  startedAt: number | null
  /**
   * The first step of the model call that holds this step: one model turn.
   * Null for an event from before the runner named it.
   */
  turn: number | null
  /** When the step began. A resume does not move it. */
  openedAt: number | null
  /** When the input of a tool call was complete, so the tool could start. */
  inputAt: number | null
  /**
   * When the call can start to run: `inputAt`, or a resume after it. The
   * model writes the input after the step starts, and an approval holds the
   * call, so the time bar of a command counts from here. Null while an
   * approval holds the call.
   */
  callStartedAt: number | null
  /**
   * How long the call ran before an approval held it. The clock of the row
   * counts on from here after the resume, as Codex CLI keeps its count
   * across an approval view.
   */
  ranMs: number
  /** When the tool returned. */
  resultAt: number | null
  /** When the usage of the step came: about the end of its model call. */
  usageAt: number | null
  durationMs: number | null
  tokens: TokenCounts | null
  /** An estimate (spec risk R8). */
  costUsd: number | null
  /** The stored approval of a call that waited for the owner. */
  approval: StepApproval | null
  /**
   * True from the approval.request of the call until its stored approval
   * comes, or until the call runs. The request comes a frame or more before
   * the stored approval, with no question and no id, so it opens no card.
   */
  approvalRequested: boolean
  /**
   * True for a step that a retry from the failed step copied from the
   * failed run (spec 5.8). The model did not do it again.
   */
  reused: boolean
  /**
   * The cut strings of the step (protocol issue 08): of its output
   * (`["output"]`), its input (`["input", ...]`) and its text (`["text"]`).
   * Unset when no event of the step was cut.
   */
  cuts?: Cut[]
}

/** The approval of a tool call, as the card shows it. */
export type StepApproval = {
  id: string
  toolName: string
  toolUseId: string
  /** The input without `reason`. */
  input: ApiJsonObject
  state: ApprovalState
  question: string
  effect: string
  fields: { label: string; value: string }[]
  body: string | null
  /** Why the model makes the call. */
  reason: string | null
  /** The note that went to the model with the answer. */
  note: string | null
  /** The calls of the wait that this one answer covers. */
  calls: number
  /** The pull request that the call opens, for a card with a review. */
  pullRequest: ApprovalPullRequest | null
  /** The size of the change that the review shows. Its files load lazily. */
  changes: ChangeSummary | null
}

/** The result of the last query of the run. */
export type RunResult = {
  status: "success" | "error" | "deferred"
  subtype: string
  text: string | null
  errors: string[]
  /** Null for a run in the sandbox: its cost comes from the model proxy. */
  totalCostUsd: number | null
  usage: TokenCounts
}

/** A message that the owner sent into the live run. */
export type RunSteer = {
  id: string
  text: string
  /**
   * The newest step when the message came, and then the newest step when
   * the model read it. Null before the first step.
   */
  afterStep: number | null
  /**
   * `queued` until the model reads it (`read`). The owner can take back a
   * queued steer (`removed`). `dropped`: the run gave its last answer first.
   * `held`: a Send now cut the turn that the message started, during a tool
   * call, so the runner did not send it again. The owner can send it again.
   */
  status: "queued" | "read" | "removed" | "dropped" | "held"
  /**
   * What the Send now of this message stopped: a reply in flight, a tool
   * call or a turn of earlier messages. Unset for a message that the owner
   * did not send now, or before the interrupt result came.
   */
  cut?: "text" | "tool" | "steer"
  /** The files that the message sent, in order. Unset for none. */
  attachments?: AttachmentRef[]
}

/**
 * A model request of the sandbox that the model proxy refused (M4 6.11). It
 * shows after the newest step when it came.
 */
export type RunRefusal = {
  reason: "endpoint" | "model" | "feature" | "cap" | "busy"
  message: string
  afterStep: number | null
}

/** A start of the sandbox at another network level than the one before it. */
export type RunNetworkChange = {
  from: "none" | "limited" | "full"
  to: "none" | "limited" | "full"
  afterStep: number | null
}

/** What a new run says about the run profile of its repository. */
export type RunProfileNotice = {
  notice: "none" | "waiting" | "changed" | "building"
  afterStep: number | null
}

/**
 * A file that the agent showed to the owner with chat.show. It shows after
 * the step of its call, or after the newest step when no step has the call.
 */
export type RunShown = {
  toolUseId: string
  file: AttachmentRef
  caption: string | null
  afterStep: number | null
}

/**
 * One run of the check of the repository (run profile spec 3.5), from
 * check.run or from the gate of pr.open. It shows after the step of its call.
 */
export type RunCheck = {
  toolUseId: string
  source: "check.run" | "pr.open"
  passed: boolean
  steps: CheckStepRecord[]
  afterStep: number | null
}

/** A message for a waiting run. It goes with the coming answer of the owner. */
export type RunNote = {
  id: string
  text: string
  /** The files that the note sent, in order. Unset for none. */
  attachments?: AttachmentRef[]
}

/** Everything the run view needs, built from the frames of one stream. */
export type RunView = {
  /** The highest stored seq applied. A reconnect resumes after it. */
  lastSeq: number
  /** Null until the first event says more than the record does. */
  state: RunState | null
  model: string | null
  /** The steps in the order they started. */
  steps: StreamStep[]
  /** The step that gets the deltas now: started and not ended. */
  openStep: number | null
  result: RunResult | null
  /**
   * The running total of the session. An estimate. For a sandbox run it is
   * the spend of the replies that ended, and it never goes down while the
   * stream plays.
   */
  totalCostUsd: number
  /**
   * The worst cost of the model requests that are open now, which the
   * proxy holds against the spend cap. 0 between two requests, and for a run
   * outside the sandbox.
   */
  heldUsd: number
  /** The messages that the owner steered in, in order. */
  steers: RunSteer[]
  /** The model requests that the proxy refused, in order. */
  refusals: RunRefusal[]
  /** The starts of the sandbox at another network level, in order. */
  networkChanges: RunNetworkChange[]
  /** The lines about the run profile, in order. */
  profileNotices: RunProfileNotice[]
  /** The files that the agent showed to the owner, in order. */
  shown: RunShown[]
  /** The check blocks, in order. */
  checks: RunCheck[]
  /** The notes for the coming answer, in order. A result takes them. */
  notes: RunNote[]
  /** The step the owner cancelled the run at. Null for none, or no step yet. */
  cancelledAtStep: number | null
  /**
   * The state of the container from the last `sandbox` event (interactive
   * session 5.7). Null before the first one. After the end of the run,
   * `ApiRun.workspace` gives the state.
   */
  container: "starting" | "running" | "stopped" | null
  /** True after the `end` frame. The stream is closed and stays closed. */
  ended: boolean
  /** When the first query began, on the clock of the runner. */
  startedAt: number | null
  /**
   * When the run stopped work: the final result of a query, or the end of
   * the last background subagent after it. Null while the run goes on, so a
   * clock runs while a background subagent works after the result.
   */
  endedAt: number | null
  /**
   * The background subagents that run now, from the `background.agents`
   * events. A run from before the event has none, so its clock stops at the
   * result as before.
   */
  backgroundAgents: number
  /** True from a final result to the next step of the main loop. */
  resultEnded: boolean
  /**
   * The waits for the owner: from a deferred result to the resume. `to` is
   * null while the run waits.
   */
  waits: { from: number; to: number | null }[]
  /**
   * True from the last answer of a wait to the next `run.start` or wait.
   * The state is then `running` before the runner starts the resume, so
   * the page changes with the answer. A replay that ends here means the
   * resume did not start yet (session-stream.ts).
   */
  resumeAsked: boolean
  /**
   * The clock of the runner less the clock of the browser, from the clock
   * frame of the newest connection. A clock that runs now counts to
   * `Date.now() + clockOffsetMs`. A time between two events needs none: both
   * are times of the runner. 0 before the first clock frame.
   */
  clockOffsetMs: number
}

/**
 * The last step of the main loop. A steer, note or refusal sits after it, as
 * the steps of a subagent show only under their Agent call.
 */
function lastMainStep(view: RunView): number | null {
  return view.steps.findLast((s) => s.parentToolUseId === null)?.step ?? null
}

export function initialRunView(): RunView {
  return {
    lastSeq: 0,
    state: null,
    model: null,
    steps: [],
    openStep: null,
    result: null,
    totalCostUsd: 0,
    heldUsd: 0,
    steers: [],
    refusals: [],
    networkChanges: [],
    profileNotices: [],
    shown: [],
    checks: [],
    notes: [],
    cancelledAtStep: null,
    container: null,
    ended: false,
    startedAt: null,
    endedAt: null,
    backgroundAgents: 0,
    resultEnded: false,
    waits: [],
    resumeAsked: false,
    clockOffsetMs: 0,
  }
}

/* ------------------------------------------------------------------
   The run stream: frames
------------------------------------------------------------------ */

/**
 * A stored event as the stream sends it. The runner adds the output format
 * to the step.start frame of a tool call, the time limit to a tool.input
 * frame, and the time that the log took it to each.
 */
export type StoredFrame = (StoredEvent | ApiStepStart | ApiToolInput) &
  Partial<ApiLogged>

export type RunStreamData =
  | StoredFrame
  | ApiRunDelta
  | ApiToolOutput
  | ApiCommandDelta
  | ApiRunEnd
  | ApiClock

/**
 * One SSE frame of the run stream. `id` is the `id:` line: set for a stored
 * event (it is the seq) and never for a delta or `end`.
 */
export type RunStreamFrame = {
  event: string
  id?: number
  data: RunStreamData
  /**
   * The browser clock when the frame came, in milliseconds. The clock frame
   * reads it, and a command delta, which has no time of the runner.
   */
  at?: number
}

// The types of the stored events that the reducer knows. Each one has a seq.
const runEventTypes = new Set<string>([
  "run.start",
  "step.start",
  "step.end",
  "tool.input",
  "tool.result",
  "approval.request",
  "approval",
  "approval.update",
  "step.usage",
  "cost",
  "rate_limit.sample",
  "result",
  "background.agents",
  "mirror_error",
  "plan",
  "steer",
  "steer.read",
  "steer.remove",
  "steer.drop",
  "steer.now",
  "note",
  "model.refusal",
  "model.spend",
  "run.cancel",
  "sandbox",
  "sandbox.network",
  "sandbox.profile",
  "chat.show",
  "check",
] satisfies StoredEvent["type"][])

/**
 * A stored event that the run reducer knows, as a session host sends it. The
 * seq is optional: the session reducer counts it in each segment when the
 * host has none (chat/protocol/session.ts).
 */
export type RunEvent = StoredFrame extends infer F
  ? F extends unknown
    ? Omit<F, "seq"> & { seq?: number }
    : never
  : never

/**
 * True for a stored event that the run reducer knows, with or without a seq.
 * Another event of a session, such as a user message or a host event kind,
 * is not one.
 */
export function isRunEvent(event: { type: string }): event is RunEvent {
  return runEventTypes.has(event.type)
}

/* ------------------------------------------------------------------
   The run stream: reducer
------------------------------------------------------------------ */

function newStep(
  step: number,
  kind: StreamStep["kind"],
  toolName: string | null,
  toolUseId: string | null,
  startedAt: number | null,
  reused = false,
  turn: number | null = null,
): StreamStep {
  return {
    step,
    kind,
    status: "running",
    toolName,
    toolUseId,
    parentToolUseId: null,
    text: "",
    input: null,
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt,
    turn,
    openedAt: startedAt,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: null,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused,
  }
}

/**
 * The `cuts` of a step after an event that holds one part of it: the cuts
 * of the event replace the cuts of that part. A step and an event with no
 * cut get no field, so the steps of a log with no cut stay as they were.
 */
function cutPatch(
  step: StreamStep | undefined,
  event: object,
  part: "output" | "input" | "text",
): { cuts?: Cut[] } {
  const now = cutsOf(event).filter((cut) => cut.path[0] === part)
  const before = step?.cuts ?? []
  if (now.length === 0 && !before.some((cut) => cut.path[0] === part)) {
    return {}
  }
  return {
    cuts: [...before.filter((cut) => cut.path[0] !== part), ...now],
  }
}

/**
 * The one state of a call row (spec rule 4): the model writes its input, the
 * call runs, or it finished. A row draws a live timer only while it runs,
 * and its final facts only once it finished, so it never shows both.
 */
export type CallPhase = "writing" | "running" | "finished"

/**
 * Where the clock of a running call counts from: the resume, less the time
 * that the call ran before an approval held it. Null while the approval
 * holds the call.
 */
export function callClockStart(step: StreamStep): number | null {
  return step.callStartedAt === null ? null : step.callStartedAt - step.ranMs
}

/** The time that a call ran, up to `at`, when an approval holds it there. */
function ranUntil(step: StreamStep | undefined, at: number | null): number {
  if (step === undefined) return 0
  if (step.callStartedAt === null || at === null) return step.ranMs
  return step.ranMs + Math.max(0, at - step.callStartedAt)
}

export function callPhase(step: StreamStep): CallPhase {
  if (step.status !== "running" || step.resultAt !== null) return "finished"
  // The input, not its time: a frame with no time still moves the phase.
  return step.input === null ? "writing" : "running"
}

// The stored events carry the SDK name of a tool (`mcp__server__tool`). The UI
// shows the name of the agent definition (spec 12). A name that is not an SDK
// name, as of a tool of the SDK itself, stays as it is.
function definitionToolName(sdkName: string): string {
  // fromSdkName throws for a name with no SDK prefix, and the error and its
  // stack cost more than the rest of the event in a long replay.
  if (!sdkName.startsWith("mcp__")) return sdkName
  try {
    return fromSdkName(sdkName)
  } catch {
    return sdkName
  }
}

// The step of an event: by number, or by tool use id when the number is null.
function indexOfStep(
  steps: StreamStep[],
  step: number | null,
  toolUseId?: string,
): number {
  if (step !== null) {
    // From the end: an event is of a recent step, and a number names one
    // step of a view (step.start keeps the first). A search from the start
    // made a long turn quadratic.
    const byNumber = steps.findLastIndex((s) => s.step === step)
    if (byNumber !== -1) return byNumber
  }
  return toolUseId === undefined
    ? -1
    : steps.findIndex((s) => s.toolUseId === toolUseId)
}

function patchStep(
  view: RunView,
  index: number,
  patch: Partial<StreamStep>,
): RunView {
  const current = view.steps[index]
  if (current === undefined) return view
  const steps = view.steps.slice()
  steps[index] = { ...current, ...patch }
  return { ...view, steps }
}

/** The files of a message, as a field to spread. None gives no field. */
function filesOf(attachments: AttachmentRef[] | undefined): {
  attachments?: AttachmentRef[]
} {
  return attachments !== undefined && attachments.length > 0
    ? { attachments }
    : {}
}

function patchSteer(
  view: RunView,
  id: string,
  patch: Partial<RunSteer>,
): RunView {
  return {
    ...view,
    steers: view.steers.map((s) => (s.id === id ? { ...s, ...patch } : s)),
  }
}

function applyStored(
  view: RunView,
  event: StoredFrame,
  at: number | null,
): RunView {
  switch (event.type) {
    case "run.start": {
      // step.end counts a step that waited for the owner from the resume, so
      // the clock of a step that is still open starts again here. A call
      // with its input runs from the resume too, also one that an approval
      // held.
      const steps = event.resumed
        ? view.steps.map((s) =>
            s.status === "running"
              ? {
                  ...s,
                  startedAt: at,
                  callStartedAt: s.inputAt === null ? null : at,
                  approvalRequested: false,
                }
              : s,
          )
        : view.steps
      const open = view.waits.at(-1)
      const waits =
        event.resumed && open !== undefined && open.to === null && at !== null
          ? [...view.waits.slice(0, -1), { ...open, to: at }]
          : view.waits
      return {
        ...view,
        steps,
        waits,
        state: "running",
        resumeAsked: false,
        model: event.model,
        startedAt: view.startedAt ?? at,
        // A new `claude` has no subagent of the last one. A stream that the
        // end of the runner cut gave no count of 0.
        backgroundAgents: 0,
      }
    }
    case "step.start": {
      if (indexOfStep(view.steps, event.step) !== -1) return view
      const step = {
        ...newStep(
          event.step,
          event.kind,
          event.toolName === undefined
            ? null
            : definitionToolName(event.toolName),
          event.toolUseId ?? null,
          at,
          event.reused === true,
          event.turn ?? null,
        ),
        format: ("output" in event ? event.output : undefined) ?? null,
        parentToolUseId: event.parentToolUseId ?? null,
      }
      const main = step.parentToolUseId === null
      return {
        ...view,
        steps: [...view.steps, step],
        // The deltas are of the main loop: a step of a subagent gets none.
        openStep: main ? event.step : view.openStep,
        // A new turn of the main loop, as the answer to the end of a
        // background subagent, works again after a result.
        ...(main && view.resultEnded && !step.reused
          ? { endedAt: null, resultEnded: false }
          : {}),
      }
    }
    case "step.end": {
      const index = indexOfStep(view.steps, event.step)
      const patched = patchStep(view, index, {
        status: event.status,
        durationMs: event.durationMs,
        // The stored text is the whole text. It replaces what the deltas built.
        ...(event.text === undefined ? {} : { text: event.text }),
        ...cutPatch(view.steps[index], event, "text"),
      })
      return {
        ...patched,
        openStep: view.openStep === event.step ? null : view.openStep,
      }
    }
    case "tool.input": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      const toolName = definitionToolName(event.toolName)
      const limitSec =
        ("limitSec" in event ? event.limitSec : undefined) ?? null
      if (index === -1) {
        const step = {
          ...newStep(event.step, "tool", toolName, event.toolUseId, at),
          input: event.input,
          inputAt: at,
          limitSec,
          callStartedAt: at,
          ...cutPatch(undefined, event, "input"),
        }
        return { ...view, steps: [...view.steps, step] }
      }
      return patchStep(view, index, {
        input: event.input,
        inputAt: at,
        toolName,
        toolUseId: event.toolUseId,
        limitSec,
        callStartedAt: at,
        ...cutPatch(view.steps[index], event, "input"),
      })
    }
    case "tool.result": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      const ended: StreamStep["status"] = event.isError ? "error" : "done"
      return patchStep(view, index, {
        // The result holds the output, so the live copy goes.
        output: event.output,
        ...(event.diff === undefined ? {} : { resultDiff: event.diff }),
        isError: event.isError,
        liveOutput: null,
        resultAt: at,
        approvalRequested: false,
        ...cutPatch(view.steps[index], event, "output"),
        // A result ends the call. Its step.end comes as the next event, and
        // the page can draw a frame between the two: the row then showed
        // its exit code beside a live timer (spec rule 4). The status
        // changes with the result, and step.end confirms it.
        ...(view.steps[index]?.status === "running" ? { status: ended } : {}),
      })
    }
    case "approval.request": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      // The stored approval can come first after a reload. Keep it.
      if (view.steps[index]?.approval != null) {
        return { ...view, state: "waiting", resumeAsked: false }
      }
      // The approval holds the call, so its time bar waits for the resume.
      const patched = patchStep(view, index, {
        callStartedAt: null,
        ranMs: ranUntil(view.steps[index], at),
        approvalRequested: true,
      })
      return { ...patched, state: "waiting", resumeAsked: false }
    }
    case "approval": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      const patched = patchStep(view, index, {
        callStartedAt: null,
        // After a reload, the stored approval can come before the request.
        ranMs: ranUntil(view.steps[index], at),
        approvalRequested: false,
        approval: {
          id: event.id,
          toolName: event.toolName,
          toolUseId: event.toolUseId,
          input: event.input,
          state: event.state,
          question: event.question,
          effect: event.effect,
          fields: event.fields,
          body: event.body,
          reason: event.reason,
          note: null,
          calls: event.calls,
          pullRequest: event.pullRequest ?? null,
          changes: event.changes ?? null,
        },
      })
      return { ...patched, state: "waiting", resumeAsked: false }
    }
    case "approval.update": {
      const index = view.steps.findIndex((s) => s.approval?.id === event.id)
      const current = view.steps[index]?.approval
      const patched =
        current == null
          ? view
          : patchStep(view, index, {
              approval: { ...current, state: event.state, note: event.note },
            })
      if (event.state !== "approved" && event.state !== "denied") return patched
      // The last answer ends the wait: the runner resumes the run now. The
      // run.start of the resume comes tens of milliseconds later, so the
      // header and the composer change in the same frame as the call row,
      // not one or two frames after it.
      // The runner cancels the run instead when the owner denied a budget
      // approval of the wait (budgetDenied). A budget approval sits on the
      // row of the call that asked, so the row alone does not tell. A step
      // that a retry copied keeps the deny of the run before. A request with
      // no approval yet still waits too, while its call runs: a stopped or
      // dropped call keeps the flag, and waits for nothing.
      const answered =
        current != null &&
        view.state === "waiting" &&
        !awaitsStoredApproval(patched.steps) &&
        !patched.steps.some(
          (s) =>
            s.approval?.state === "pending" ||
            (!s.reused &&
              s.approval?.toolName === "budget" &&
              s.approval.state === "denied"),
        )
      // An answer takes the notes that came before it, as the runner does.
      return {
        ...patched,
        notes: [],
        ...(answered ? { state: "running" as const, resumeAsked: true } : {}),
      }
    }
    case "step.usage": {
      const tokens: TokenCounts = {
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens,
        cacheCreationTokens: event.cacheCreationTokens,
        thinkingTokens: event.thinkingTokens,
      }
      return patchStep(view, indexOfStep(view.steps, event.step), {
        tokens,
        usageAt: at,
      })
    }
    case "cost": {
      // The estimate of the SDK can sit under the spend that the model
      // proxy reported, so the live figure keeps the higher one.
      let next: RunView = {
        ...view,
        totalCostUsd: Math.max(view.totalCostUsd, event.totalCostUsd),
      }
      for (const part of event.steps) {
        next = patchStep(next, indexOfStep(next.steps, part.step), {
          costUsd: part.costUsd,
        })
      }
      return next
    }
    case "result":
      return {
        ...view,
        result: {
          status: event.status,
          subtype: event.subtype,
          text: event.text,
          errors: event.errors,
          totalCostUsd: event.totalCostUsd,
          usage: event.usage,
        },
        totalCostUsd: Math.max(
          view.totalCostUsd,
          event.totalCostUsd ?? view.totalCostUsd,
        ),
        state: event.status === "deferred" ? "waiting" : view.state,
        ...(at === null
          ? {}
          : event.status === "deferred"
            ? {
                // A second deferral before the resume (one approval after
                // another) goes on with the same wait.
                waits:
                  view.waits.at(-1)?.to === null
                    ? view.waits
                    : [...view.waits, { from: at, to: null }],
              }
            : {
                // A background subagent that still runs works on.
                endedAt: view.backgroundAgents > 0 ? null : at,
                resultEnded: true,
              }),
        // The notes before a result went with an earlier answer. The runner
        // reads the pending notes in the same way.
        notes: [],
      }
    case "background.agents": {
      const count = Math.max(0, event.count)
      // The last subagent ended after the result, and no new turn started.
      const ends =
        count === 0 && view.resultEnded && view.endedAt === null && at !== null
      return {
        ...view,
        backgroundAgents: count,
        ...(ends ? { endedAt: at } : {}),
      }
    }
    case "steer": {
      const steer: RunSteer = {
        id: event.id,
        text: event.text,
        afterStep: lastMainStep(view),
        status: "queued",
        ...filesOf(event.attachments),
      }
      return { ...view, steers: [...view.steers, steer] }
    }
    case "steer.read":
      // The model reads the message at its next call, so the message sits
      // after the steps that came before that call.
      return patchSteer(view, event.id, {
        status: "read",
        afterStep: lastMainStep(view),
      })
    case "steer.remove":
      return patchSteer(view, event.id, { status: "removed" })
    case "steer.drop":
      return patchSteer(view, event.id, { status: "dropped" })
    case "steer.now": {
      // The interrupt result ended a turn, not the run. The queued
      // messages run next.
      let next: RunView = {
        ...patchSteer(view, event.id, { cut: event.cut }),
        result: null,
        endedAt: null,
        resultEnded: false,
      }
      for (const id of event.resent) {
        next = patchSteer(next, id, { status: "queued" })
      }
      for (const id of event.held) {
        next = patchSteer(next, id, { status: "held" })
      }
      return next
    }
    case "note":
      // After a defer, a steer that the model never read becomes a note
      // with the same id.
      return {
        ...view,
        steers: view.steers.filter((s) => s.id !== event.id),
        notes: [
          ...view.notes,
          { id: event.id, text: event.text, ...filesOf(event.attachments) },
        ],
      }
    case "model.refusal": {
      const refusal: RunRefusal = {
        reason: event.reason,
        message: event.message,
        afterStep: lastMainStep(view),
      }
      return { ...view, refusals: [...view.refusals, refusal] }
    }
    case "model.spend":
      // The cost of a run in the sandbox, from its model proxy. The figure
      // is the spend of the replies that ended, so it only goes up. The
      // worst cost of the open requests stays apart: it drops to 0 between
      // two requests. A line of an older log gives one figure, which stands
      // as it is.
      return event.spentUsd === undefined
        ? { ...view, totalCostUsd: event.usd, heldUsd: 0 }
        : {
            ...view,
            totalCostUsd: Math.max(view.totalCostUsd, event.spentUsd),
            heldUsd: event.heldUsd ?? 0,
          }
    case "question":
    case "question.update":
      // A host run writes no question: only a thread of a runner has one.
      // A reader of a thread rebuilds its cards with replayQuestions.
      return view
    case "run.cancel":
      return { ...view, state: "cancelled", cancelledAtStep: event.step }
    case "sandbox":
      return { ...view, container: event.state }
    case "sandbox.network": {
      const change: RunNetworkChange = {
        from: event.from,
        to: event.to,
        afterStep: lastMainStep(view),
      }
      return { ...view, networkChanges: [...view.networkChanges, change] }
    }
    case "sandbox.profile": {
      const notice: RunProfileNotice = {
        notice: event.notice,
        afterStep: lastMainStep(view),
      }
      return { ...view, profileNotices: [...view.profileNotices, notice] }
    }
    case "chat.show": {
      // A call of a subagent shows under its Agent call, so its file goes
      // after the newest step of the main loop.
      const call = view.steps.find(
        (s) => s.toolUseId === event.toolUseId && s.parentToolUseId === null,
      )
      const shown: RunShown = {
        toolUseId: event.toolUseId,
        file: event.file,
        caption: event.caption,
        afterStep: call?.step ?? lastMainStep(view),
      }
      return { ...view, shown: [...view.shown, shown] }
    }
    case "check": {
      // As chat.show: a call of a subagent puts its block after the newest
      // step of the main loop.
      const call = view.steps.find(
        (s) => s.toolUseId === event.toolUseId && s.parentToolUseId === null,
      )
      const check: RunCheck = {
        toolUseId: event.toolUseId,
        source: event.source,
        passed: event.passed,
        steps: event.steps,
        afterStep: call?.step ?? lastMainStep(view),
      }
      return { ...view, checks: [...view.checks, check] }
    }
    case "rate_limit.sample":
    case "mirror_error":
    case "plan":
      // Not part of the transcript. The plan line reads `plan` from the
      // entries of the thread (chat/client/plan.ts). Only the seq moves.
      return view
  }
}

function applyDelta(view: RunView, delta: ApiRunDelta): RunView {
  const index = indexOfStep(view.steps, delta.step)
  const step = view.steps[index]
  if (step === undefined) return view
  // A delta of a block that ended is late. The step.end event holds its text.
  if (step.status !== "running") return view
  const kind = delta.type === "text.delta" ? "text" : "thinking"
  if (step.kind !== kind) return view
  const text = delta.snapshot ? delta.text : step.text + delta.text
  return { ...patchStep(view, index, { text }), openStep: delta.step }
}

/**
 * The most characters of live output that a step keeps. It is the cap of the
 * runner for the output of one call, so a long command cannot fill the
 * memory of the page.
 */
export const LIVE_OUTPUT_CHARS = 30_000

function applyToolOutput(view: RunView, frame: ApiToolOutput): RunView {
  const index = indexOfStep(view.steps, frame.step, frame.toolUseId)
  const step = view.steps[index]
  if (step === undefined || step.kind !== "tool") return view
  // Output of a call that ended is late. The result of the call holds it.
  if (step.status !== "running" || step.output !== null) return view
  // A snapshot is the output so far, for a client that connects during the
  // call. It replaces what the step has. So does a delta after a skip of the
  // runner: the output between the two is gone.
  const replaces = frame.snapshot === true || frame.cut === true
  const text = replaces ? frame.text : (step.liveOutput ?? "") + frame.text
  const cut =
    frame.cut === true ||
    (!replaces && step.liveCut) ||
    text.length > LIVE_OUTPUT_CHARS
  return patchStep(view, index, {
    liveOutput: text.slice(-LIVE_OUTPUT_CHARS),
    liveCut: cut,
  })
}

function applyCommandDelta(
  view: RunView,
  frame: ApiCommandDelta,
  receivedAt: number | undefined,
): RunView {
  const index = indexOfStep(view.steps, frame.step, frame.toolUseId)
  const step = view.steps[index]
  if (step === undefined || step.kind !== "tool") return view
  // The input holds the whole command, so a late delta adds nothing.
  if (step.status !== "running" || step.input !== null) return view
  // A client that joined, or connected again, while the model wrote the
  // command misses its start. It shows none of it then, not a wrong part,
  // and waits for the input.
  const before = step.partialCommand ?? ""
  if (frame.at !== before.length) return view
  const command = before + frame.text
  // A delta has no time of the runner: the time it came stands in for it.
  const shows =
    step.commandShownAt === null &&
    receivedAt !== undefined &&
    partialCommandLine(command) !== ""
  return patchStep(view, index, {
    partialCommand: command,
    ...(shows ? { commandShownAt: receivedAt + view.clockOffsetMs } : {}),
  })
}

// A delta has no seq. The type check narrows by literal, which a union of two
// literals in one member does not do, so a guard states it.
function isDelta(data: StoredFrame | ApiRunDelta): data is ApiRunDelta {
  return data.type === "text.delta" || data.type === "thinking.delta"
}

/**
 * Applies one frame. A stored event with a seq at or below `lastSeq` is a
 * repeat from a reconnect, so it changes nothing and the same object returns.
 */
export function reduceRunView(view: RunView, frame: RunStreamFrame): RunView {
  const { data } = frame
  if (data.type === "clock") {
    // One offset for the connection. Each frame that came later has its own
    // delay, so an offset per frame would move each clock a little.
    return frame.at === undefined
      ? view
      : { ...view, clockOffsetMs: data.now - frame.at }
  }
  if (data.type === "end") {
    // An ended run has no live step. The runner stops each open step at the
    // end, but the log of a run that ended before that rule has none.
    const steps = view.steps.some((s) => s.status === "running")
      ? view.steps.map((s) =>
          s.status === "running" ? { ...s, status: "stopped" as const } : s,
        )
      : view.steps
    return { ...view, steps, state: data.state, ended: true, openStep: null }
  }
  if (data.type === "tool.output") return applyToolOutput(view, data)
  if (data.type === "command.delta") {
    return applyCommandDelta(view, data, frame.at)
  }
  if (isDelta(data)) return applyDelta(view, data)
  if (data.seq <= view.lastSeq) return view
  // When the event happened, on the clock of the runner. The time the frame
  // came is not used: it differs on each load by the delay of the network.
  return {
    ...applyStored(view, data, data.loggedAt ?? null),
    lastSeq: data.seq,
  }
}

/* ------------------------------------------------------------------
   Hooks
------------------------------------------------------------------ */

/** `not_found`: the runner answered a 4xx that a new try will not change. */
export type Connection = "connecting" | "open" | "closed" | "not_found"
