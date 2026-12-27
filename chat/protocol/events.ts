// The run events of the chat protocol: what the runner tells the rest of the
// service and each chat client about a run (spec 5.4). The mapper in
// platform/runtime makes them from SDK messages. They are plain JSON, so the
// event log, the SSE stream, the fake runner and the browser can share them.
// This file imports nothing from the platform (the chat-wall lint rule), so
// no app that imports the protocol door needs the SDK or tiller code.
//
// Left out on purpose:
// - Tool input deltas (input_json_delta), except the command of a Bash
//   call (CommandDeltaEvent), and thinking signatures. The full input comes
//   with tool.input.
// - system:status, system:thinking_tokens (an estimate that the final usage
//   replaces), hook attachments and the other SDK progress messages. The
//   runner reads command_lifecycle for the steer events, and maps no frame
//   of it.
// - Subagent frames (parent_tool_use_id set). V1 agents get no Task tool.
// - The usage snapshot on each assistant message. The SDK sends the
//   output count of the message start there, so step.usage reads the final
//   message_delta.
// - A live cost during a query. Cost arrives with each result. The budget
//   (spec 5.10) estimates the open query from its step.usage events
//   (platform/budget/rules.ts).

import type { Note } from "./session"

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json }

export type JsonObject = { [key: string]: Json }

export type StepKind = "text" | "thinking" | "tool"

/**
 * - done: the block ended, or the tool returned a result.
 * - error: the tool result was an error, a denial included.
 * - dropped: the SDK keeps only the last deferred call of a turn, so it
 *   dropped this call. The model calls it again after the resume (spec 5.7).
 * - stopped: the query ended before the step ended.
 */
export type StepStatus = "done" | "error" | "dropped" | "stopped"

export type TokenCounts = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  /** Already counted inside outputTokens. */
  thinkingTokens: number
}

export type RunStartEvent = {
  type: "run.start"
  model: string
  /** The tool list of system:init. T10 checks it against the definition. */
  tools: string[]
  sessionId: string
  /** True when the stream continues a run from a saved mapper state. */
  resumed: boolean
  /**
   * Who started the turn, when it was not a message (runner spec 5.13).
   * `task`: Claude Code started it by itself at the end of a task in the
   * background. A reader treats a value that it does not know as no origin.
   */
  origin?: string
}

/**
 * `reused` marks a step that a retry from the failed step copied from the
 * failed run (spec 5.8). The mapper never sets it.
 *
 * `turn` is the first step of the model call that holds this step, so the
 * steps of one call share it. The run page groups the steps by it. Events
 * from before the field have none, and neither has a step of a subagent.
 *
 * `parentToolUseId` marks a step of a subagent: it is the id of the Agent
 * call that started the subagent (M4 8, E6).
 */
export type StepStartEvent =
  | {
      type: "step.start"
      step: number
      kind: "text" | "thinking"
      toolName?: undefined
      toolUseId?: undefined
      turn?: number
      reused?: true
      parentToolUseId?: string
    }
  | {
      type: "step.start"
      step: number
      kind: "tool"
      toolName: string
      toolUseId: string
      turn?: number
      reused?: true
      parentToolUseId?: string
    }

export type StepEndEvent = {
  type: "step.end"
  step: number
  kind: StepKind
  status: StepStatus
  /**
   * The time from step start to step end. A tool step that waited for the
   * owner counts from the resume, so the wait is not part of it.
   */
  durationMs: number
  /** The full text of a text or thinking step. Deltas are not stored. */
  text?: string
}

export type ToolInputEvent = {
  type: "tool.input"
  step: number
  toolName: string
  toolUseId: string
  input: JsonObject
}

export type ToolResultEvent = {
  type: "tool.result"
  /** Null when the mapper does not know the call, as after a lost state. */
  step: number | null
  toolUseId: string
  isError: boolean
  /** The text of the result. Other blocks show as a type name. */
  output: string
  /**
   * The diff of an edit, as unified diff text from its first `@@`, with the
   * line numbers of both files. Left out when the tool gives no hunks, and
   * for a diff over 32,000 bytes of JSON. It is never cut.
   */
  diff?: string
}

export type ApprovalRequestEvent = {
  type: "approval.request"
  step: number | null
  toolName: string
  toolUseId: string
  input: JsonObject
}

/** The tokens of one step, from the final usage of its model call. */
export type StepUsageEvent = TokenCounts & {
  type: "step.usage"
  step: number
}

/**
 * The cost of one query, from its result, split over the steps of the
 * query by token weight. Each step cost is an estimate (risk R8).
 */
export type CostEvent = {
  type: "cost"
  /** The cost of this query: the change of totalCostUsd. */
  queryCostUsd: number
  /** The running total of the session, as the SDK reports it. */
  totalCostUsd: number
  steps: { step: number; costUsd: number }[]
  estimate: true
}

export type RateLimitSampleEvent = {
  type: "rate_limit.sample"
  /** The window name, such as "seven_day". Null when the event names none. */
  window: string | null
  /** A fraction from 0 to 1. Null when the event holds no value. */
  utilization: number | null
  /** Unix seconds. */
  resetsAt: number | null
  status: string
}

/**
 * The result of one query. "deferred" means the run waits for the owner.
 * A tool_deferred_unavailable result is not mapped: it is the replay of
 * the defer at the start of a resumed stream, not the end of the run.
 */
export type ResultEvent = {
  type: "result"
  status: "success" | "error" | "deferred"
  subtype: string
  stopReason: string | null
  terminalReason: string | null
  /**
   * The HTTP status of the model API error that ended the turn. Absent when
   * none is known, and always for a stream from the sandbox.
   */
  apiErrorStatus?: number | null
  /**
   * The running total of the session, as the SDK reports it. Null for a
   * stream from the sandbox (M4 6.11): code there can forge it, so the
   * records of the model proxy give the cost of such a run.
   */
  totalCostUsd: number | null
  costIsEstimate: true
  /**
   * The tokens of every model call of the session, side calls of the SDK
   * included, so this can be more than the sum of the step usage.
   */
  usage: TokenCounts
  text: string | null
  structuredOutput: Json | null
  errors: string[]
}

/**
 * The count of the background subagents that run now changed. `claude`
 * 2.1.332 gives the result of the main turn while a background subagent
 * still runs, so the run page keeps its clock running while the count is
 * above 0. A background Agent call adds one, its task_notification takes it
 * away, and the end of the stream sets 0. The count stops at
 * MAX_LIVE_AGENTS. A run from before the event has none.
 */
export type BackgroundAgentsEvent = {
  type: "background.agents"
  count: number
}

/** The session store failed to save a part of the transcript. */
export type MirrorErrorEvent = {
  type: "mirror_error"
  error: string
  sessionId: string
}

/**
 * A message that the owner sent into the live run (spec 5.8). The runner
 * records it when the message goes into the queue of the CLI. It is not in
 * the context yet: steer.read marks that, steer.remove and steer.drop end it
 * without a read.
 */
/**
 * A file that a message of the owner sent (interactive session spec 6.2). An
 * event keeps this reference, never the bytes. `bytes` is the size.
 */
export type AttachmentRef = {
  id: string
  name: string
  kind: "image" | "file"
  bytes: number
}

export type SteerEvent = {
  type: "steer"
  /** The id that steer() of the runner gave. */
  id: string
  text: string
  /** The files that the steer sent, in order. */
  attachments?: AttachmentRef[]
  /** The owner's notes that the steer sent (notes spec 5.2). */
  notes?: Note[]
  /** The time zone of the device that sent it (`Draft`). */
  timeZone?: string
  /**
   * The `Attached:` lines of its files in the sandbox. A Send now after a
   * restart sends them again (spec 5.3).
   */
  lines?: string[]
}

/**
 * The CLI took the steer out of its queue for the next model call, so the
 * model reads it. It sits before the step.start of that call.
 */
export type SteerReadEvent = {
  type: "steer.read"
  id: string
}

/** The owner took the steer back before the model read it. */
export type SteerRemoveEvent = {
  type: "steer.remove"
  id: string
}

/**
 * The run ended before the model read the steer. The executor writes it for
 * an outcome that is not a defer, before the cancel marker of a cancel.
 */
export type SteerDropEvent = {
  type: "steer.drop"
  id: string
}

/**
 * The owner sent the steer `id` now, and the interrupt result came
 * (interactive session spec 5.3). `cut` says what the interrupt stopped: a
 * reply in flight (`text`), a tool call (`tool`), or a turn of steers that
 * had started (`steer`). `resent` names the steers that the runner pushed
 * again, whole. `held` names the steers that it did not push again, because
 * a tool of the cut turn may have run.
 */
export type SteerNowEvent = {
  type: "steer.now"
  id: string
  cut: "text" | "tool" | "steer"
  resent: string[]
  held: string[]
}

/**
 * A message for the coming answer of the owner (spec 5.8). A message sent
 * while the run waits is a note, and so is a steer that a defer left
 * undelivered, with the id of that steer. The resume (T26) reads the notes
 * after the last result and gives them to the model with the answer.
 */
export type NoteEvent = {
  type: "note"
  id: string
  text: string
  /**
   * The files of the note, or of the steer that became the note. The first
   * message of the resume sends them again.
   */
  attachments?: AttachmentRef[]
}

/**
 * The end marker of a cancelled run (spec 5.8). The service writes it, not
 * the runner: a queued run and a waiting run have no stream. It comes after
 * the last event of the stream, so the transcript ends with it.
 */
export type RunCancelEvent = {
  type: "run.cancel"
  /** The state the run was in when the owner cancelled it. */
  from: "queued" | "running" | "waiting"
  /** The last step the run had, or null when it had none. */
  step: number | null
  /**
   * Why the run stopped (thread protocol spec 5.19): `stop` or `send_now`.
   * A free string, so a newer cause still passes; `causeOf` reads it. A
   * runner of today leaves it out.
   */
  cause?: string
}

/** The causes of a `run.cancel` that this reader knows (spec 5.19). */
export type RunCancelCause = "stop" | "send_now"

/**
 * The cause of a `run.cancel`: a known one, `unknown` for a value that this
 * reader does not know, or null when the runner wrote none.
 */
export function causeOf(
  event: RunCancelEvent,
): RunCancelCause | "unknown" | null {
  const { cause } = event
  if (cause === undefined) return null
  return cause === "stop" || cause === "send_now" ? cause : "unknown"
}

/** The states of an approval (spec 5.7). */
export type ApprovalState =
  | "pending"
  | "approved"
  | "denied"
  /** Approved, but the model did not make the call again. */
  | "not_used"
  /** The run ended before the owner answered. */
  | "cancelled"

export type ApprovalField = { label: string; value: string }

/** The pull request that a card of `pr.open` opens or adds a commit to. */
export type ApprovalPullRequest = {
  /** `owner/name` on GitHub. */
  repository: string
  title: string
  /** In Markdown. */
  body: string
  /** The branch of the chat. */
  head: string
  /** The default branch, or null when GitHub did not name it. */
  base: string | null
  /** The open pull request of the chat, or null. */
  number: number | null
}

/**
 * How an option of an approval answers it (thread protocol spec 5.2). Codex
 * and ACP both give such a list.
 */
export type ApprovalOptionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always"

/** One answer that an approval offers. `approval.answer` names it by `id`. */
export type ApprovalOption = {
  id: string
  label: string
  kind: ApprovalOptionKind
}

/** The size of the changes of a card. */
export type ChangeSummary = { files: number; added: number; removed: number }

/**
 * One changed file of a card, for its review. The card holds the summary,
 * and GET /api/approvals/:id/changes gives the files.
 */
export type FileChange = {
  path: string
  /** A rename is a delete and an add. */
  status: "added" | "modified" | "deleted" | "type_changed"
  /** The lines added and removed. Null for a binary file. */
  added: number | null
  removed: number | null
  /**
   * The unified diff of the file with every line as context, from its first
   * `@@` line, so the old and the new text both come from it. Empty for a
   * change with no line, such as a new empty file or a mode change. Null
   * when `omitted` says why.
   */
  patch: string | null
  /** Why the patch is not here: a binary file, or a file over a cap. */
  omitted: "binary" | "large" | null
}

/**
 * A piece of a text of a card: a run of plain text, or one hidden
 * character (a control, a bidi or a zero-width character) that the app
 * draws as a chip with its code point. Model text is always a string
 * piece, so it cannot make a chip.
 */
export type TextPart = string | { hidden: number }

/**
 * The texts of an approval in pieces, for a card that shows hidden
 * characters as chips. Each list matches the text of the same name, where
 * the text holds each chip as an escape such as `⟨U+202E⟩`. A reader
 * that does not know this field reads the texts. A list that is absent,
 * or that does not match its field or option, leaves that text as it is.
 */
export type ApprovalParts = {
  question?: TextPart[]
  effect?: TextPart[]
  /** The value of each field, in the order of `fields`. */
  fields?: TextPart[][]
  /** The label of each option, in the order of `options`. */
  options?: TextPart[][]
}

/**
 * The service stored an approval for an `ask` call, and the owner can answer
 * it. It comes after the result of the turn. The approval.request event of
 * the mapper only says that the call was deferred.
 */
export type ApprovalEvent = {
  type: "approval"
  id: string
  /** The step of the call, or null when no step was stored. */
  step: number | null
  /** The platform name, as `demo.save_note`. */
  toolName: string
  /** The id of the last call of the approval. */
  toolUseId: string
  /** The input without `reason`. */
  input: JsonObject
  reason: string | null
  question: string
  effect: string
  fields: ApprovalField[]
  body: string | null
  /** The pull request of a `pr.open` card. Absent in an older event. */
  pullRequest?: ApprovalPullRequest | null
  /** The size of the changed files of the card. Absent in an older event. */
  changes?: ChangeSummary | null
  /** The calls of the turn that this one answer covers. */
  calls: number
  state: "pending"
  /**
   * The answers that the approval offers. With no list, the two answers of
   * today (approve and deny) stand.
   */
  options?: ApprovalOption[]
  /**
   * The texts of the card in pieces, with each hidden character apart.
   * Absent in an older event, and when no text holds one.
   */
  parts?: ApprovalParts
}

/** An approval got an answer, or the end of its run marked it. */
export type ApprovalUpdateEvent = {
  type: "approval.update"
  id: string
  state: Exclude<ApprovalState, "pending">
  /** The note of the owner that went with the answer. */
  note: string | null
  /**
   * The `id` of the option of the `approval` that the owner chose, as
   * `approval.answer` names it. Absent or null for a plain approve or deny,
   * and in an older event. A reader finds the label and the kind in the
   * `options` of the approval, and reads an id it cannot find as a plain
   * answer by `state`.
   */
  option?: string | null
}

/**
 * One choice of a question. The shape of an option of the Agent SDK's
 * AskUserQuestion input. `preview` is content to show when the owner looks
 * at the option, such as a code snippet.
 */
export type QuestionOption = {
  label: string
  description: string
  preview?: string
}

/**
 * One question of a `question` event. Claude is told to keep `header` at 12
 * characters or fewer, but Claude Code does not check it, so a reader cuts
 * a longer one. The labels of a question are unique, and so are the
 * question texts of one event (Claude Code checks both).
 */
export type QuestionItem = {
  /** The provider's id for this question, when supplied. */
  id?: string
  question: string
  /** A short label for a chip, as "Library". */
  header: string
  /** 0 to 4 choices. The owner may also give a text of their own. */
  options: QuestionOption[]
  /** The owner may pick more than one option. False with no options. */
  multiSelect: boolean
}

/**
 * The answer of the owner to one question: the labels of the options that
 * they picked, a text of their own (the "Other" of Claude Code), or a skip
 * of that one question. Each reply holds exactly one of these fields.
 */
export type QuestionReply =
  | { labels: string[] }
  | { text: string }
  | { skipped: true }

/** The states of a question of the agent. */
export type QuestionState =
  | "pending"
  | "answered"
  /** The owner skipped it, so the agent goes on with no answer. */
  | "skipped"
  /** The turn ended before the owner answered. */
  | "cancelled"

/**
 * The agent asks the owner one to four questions, and its turn waits for
 * the answer (thread protocol question 7.6). The runner writes it when the
 * agent calls its question tool (AskUserQuestion for Claude). A
 * `question.update` closes it.
 */
export type QuestionEvent = {
  type: "question"
  id: string
  /** The step of the call, or null when no step was stored. */
  step: number | null
  /** The id of the tool call of the question. */
  toolUseId: string
  /** 1 to 4 questions, in order. */
  questions: QuestionItem[]
  state: "pending"
}

/**
 * A question got an answer or a skip, or the end of its turn closed it. It
 * holds the answers, so a reader of the log shows the card in its final
 * state. A reader that meets a state it does not know closes the card.
 */
export type QuestionUpdateEvent =
  | {
      type: "question.update"
      id: string
      state: "answered"
      /** One reply for each question, in the order of the questions. */
      answers: QuestionReply[]
    }
  | {
      type: "question.update"
      id: string
      state: "skipped" | "cancelled"
      answers: null
    }

/**
 * The model proxy of the run refused a request of `claude` in the sandbox
 * (M4 6.11, the Log rule). The service writes it from the host, so it is
 * not a claim of the sandbox. It holds no credential and no request body.
 */
export type ModelRefusalEvent = {
  type: "model.refusal"
  reason: "endpoint" | "model" | "feature" | "cap" | "busy"
  /** The HTTP status that the sandbox got. */
  status: number
  /** The message that the sandbox got. */
  message: string
}

/**
 * The spend of a sandbox run so far, from its model proxy (M4 6.11). The
 * service writes it from the host each time a figure changes, so the run
 * page shows it live. The run row holds the cost of the written records.
 */
export type ModelSpendEvent = {
  type: "model.spend"
  /**
   * The figure of the spend cap: `spentUsd` plus `heldUsd`. A line of an
   * older log has only this figure.
   */
  usd: number
  /** The cost of the replies that ended. It never goes down. */
  spentUsd?: number
  /**
   * The worst cost of the requests that are open, held against the cap. It
   * is 0 between two requests.
   */
  heldUsd?: number
}

/**
 * The service saw the container of the run change state (interactive
 * session spec 5.7). `starting`: an open of the workspace began, at the
 * first stream or at the start after a wait. `running`: `claude` is
 * attached to the container. `stopped`: the run waits, and its container
 * stopped. The service writes it from the host (platform/runs/workspace.ts),
 * never from the stream of `claude`, so code in the sandbox cannot forge it.
 * After the end of the run, `ApiRun.workspace` gives the state.
 */
export type SandboxEvent = {
  type: "sandbox"
  state: SandboxState
}

export type SandboxState = "starting" | "running" | "stopped"

/**
 * What a process in the sandbox reaches through the egress proxy (M4 6.8).
 * The type lives here, as the protocol imports nothing from the platform.
 * `platform/sandbox/network.ts` holds the rules of the levels.
 */
export type NetworkLevel = "none" | "limited" | "full"

/**
 * A start of the sandbox at another network level than the start before it
 * (M4 6.15): the owner lowered the level of the repository while the run
 * waited. A raise applies only to a new run, so a resume never goes up. The
 * service writes it from the host, as `sandbox`.
 */
export type SandboxNetworkEvent = {
  type: "sandbox.network"
  from: NetworkLevel
  to: NetworkLevel
}

/**
 * What a new run says about the run profile of its repository (run profile
 * spec 3.7), at its first start. `none`: the default branch has no profile,
 * so the run gets the platform defaults. `waiting`: the default branch has a
 * profile with no approval, so the run gets the defaults. `changed`: the
 * default branch holds other content than the approved profile, which the
 * run gets. `building`: the start builds the image of the profile (3.6),
 * at any start. The service writes it from the host, as `sandbox`.
 */
export type SandboxProfileEvent = {
  type: "sandbox.profile"
  notice: "none" | "waiting" | "changed" | "building"
}

/**
 * The agent showed a file of its sandbox to the owner with chat.show. The
 * service stored the bytes as an attachment, and writes this from the host,
 * as `sandbox`. It keeps the reference, never the bytes. The transcript
 * shows the file at the call `toolUseId`.
 */
export type ChatShowEvent = {
  type: "chat.show"
  toolUseId: string
  file: AttachmentRef
  /** The caption of the call, or null for none. */
  caption: string | null
}

/**
 * How one step of a check ended (run profile spec 3.5). `memory_kill`: the
 * kernel killed a process of the step for memory. `not_run`: an earlier step
 * failed, so this one did not run.
 */
export type CheckStepState =
  | "pass"
  | "fail"
  | "timeout"
  | "memory_kill"
  | "not_run"

/** One step of a check block. */
export type CheckStepRecord = {
  name: string
  state: CheckStepState
  /** The time of the step in ms. Null for a step that did not run. */
  durationMs: number | null
  /** The exit code. Null for a pass, a step that did not run, or a lost one. */
  exitCode: number | null
  /** The memory peak of the sandbox at a memory kill, in bytes, or null. */
  peakBytes: number | null
}

/**
 * One run of the check of the repository (run profile spec 3.5): from the
 * tool check.run, or from the gate of pr.open. The service writes it from the
 * host, as `chat.show`. The transcript shows it at the call `toolUseId`.
 */
export type CheckEvent = {
  type: "check"
  toolUseId: string
  source: "check.run" | "pr.open"
  passed: boolean
  steps: CheckStepRecord[]
}

/**
 * The plan of the agent (more drivers spec 5.9): the whole plan, which
 * replaces the plan of the last `plan` event of the thread. A Codex or ACP
 * driver writes it. The Claude driver writes none: its log holds the real
 * tool calls.
 */
export type PlanItemState =
  | "pending"
  | "in_progress"
  | "completed"
  | "cancelled"

export type PlanEvent = {
  type: "plan"
  items: { text: string; state: PlanItemState }[]
  /** The explanation of the agent, as Codex gives it. */
  note?: string
}

/** A line that the service writes into the stream of a live run. */
export type ServiceLineEvent =
  | ChatShowEvent
  | CheckEvent
  | ModelRefusalEvent
  | ModelSpendEvent
  | RateLimitSampleEvent
  | SandboxEvent

export type StoredEventBody =
  | RunStartEvent
  | StepStartEvent
  | StepEndEvent
  | ToolInputEvent
  | ToolResultEvent
  | ApprovalRequestEvent
  | ApprovalEvent
  | ApprovalUpdateEvent
  | QuestionEvent
  | QuestionUpdateEvent
  | StepUsageEvent
  | CostEvent
  | RateLimitSampleEvent
  | ResultEvent
  | BackgroundAgentsEvent
  | MirrorErrorEvent
  | SteerEvent
  | SteerReadEvent
  | SteerRemoveEvent
  | SteerDropEvent
  | SteerNowEvent
  | NoteEvent
  | RunCancelEvent
  | ModelRefusalEvent
  | ModelSpendEvent
  | SandboxEvent
  | SandboxNetworkEvent
  | SandboxProfileEvent
  | ChatShowEvent
  | CheckEvent
  | PlanEvent

/** An event for the event log, with its sequence number in the run. */
export type StoredEvent = StoredEventBody & { seq: number }

/** A delta goes to live clients only. It is not in the event log. */
export type TextDeltaEvent = {
  type: "text.delta"
  step: number
  text: string
  stored: false
}

export type ThinkingDeltaEvent = {
  type: "thinking.delta"
  step: number
  text: string
  stored: false
}

/**
 * Output of a tool call while it runs (M4 8, E2). No runner sends it now.
 * The result of the call holds what the model got, so the log needs no
 * copy of it.
 */
export type ToolOutputEvent = {
  type: "tool.output"
  step: number
  toolUseId: string
  text: string
  /** The output before this text is gone: this text replaces it. */
  cut?: true
  stored: false
}

/**
 * The argument of a call while the model writes it: the next characters of
 * the `command` field of a Bash call, or the whole path of a file call
 * (Read, Edit, Write), decoded from the partial JSON of the input. The
 * texts of one step join into a prefix of the final value, so the live row
 * can show it before tool.input holds the whole input.
 */
export type CommandDeltaEvent = {
  type: "command.delta"
  step: number
  toolUseId: string
  // How many characters of the command went out before this text.
  at: number
  text: string
  stored: false
}

export type DeltaEvent =
  | TextDeltaEvent
  | ThinkingDeltaEvent
  | ToolOutputEvent
  | CommandDeltaEvent

export type PlatformEvent = StoredEvent | DeltaEvent

export function isStored(event: PlatformEvent): event is StoredEvent {
  return "seq" in event
}

// Protocol issue 08: the size limit of an entry (spec 5.15).

/**
 * The size of the JSON of one event, in UTF-8: the measure of the size
 * limit of an entry (`ENTRY_MAX_BYTES`, spec 5.15).
 */
export function eventBytes(event: unknown): number {
  return new TextEncoder().encode(JSON.stringify(event)).byteLength
}

/**
 * One cut string of an event. A runner that cut an event over the limit
 * lists each cut string in the `cut` field of the event.
 */
export type Cut = {
  /** The place of the string, as keys and indexes: `["output"]`. */
  path: (string | number)[]
  /** The size of the whole string, in UTF-8 bytes. */
  bytes: number
  /**
   * The id of the whole string in the file store of the runner
   * (`GET /v1/attachments/:id`), or null when the store refused it.
   */
  file: string | null
}
