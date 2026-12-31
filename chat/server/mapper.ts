// Maps SDK messages to platform events (spec 5.4). The mapper is pure: it
// reads no clock of its own and does no I/O. It is stateful, because steps,
// sequence numbers and cost run across the messages of a run.
//
// A run can span several streams: a defer ends the process, and the resume
// starts a new query() in a new one. state() gives a JSON value to store at
// the end of a stream. A mapper made from it continues the numbers.

import { JSONParser } from "@streamparser/json"
import { formatPatch, OMIT_HEADERS } from "diff"
import { z } from "zod"

import type {
  SDKAssistantMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKRateLimitEvent,
  SDKResultMessage,
  SDKTaskStartedMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"

import type {
  BackgroundAgentsEvent,
  Json,
  JsonObject,
  PlatformEvent,
  RateLimitSampleEvent,
  SteerEvent,
  SteerReadEvent,
  SteerRemoveEvent,
  SteerNowEvent,
  ServiceLineEvent,
  StepKind,
  StepStatus,
  StoredEvent,
  StoredEventBody,
  TokenCounts,
  ToolOutputEvent,
} from "../protocol"

export type MapperState = {
  nextSeq: number
  nextStep: number
  /** The totalCostUsd of the last result, to find the cost of a query. */
  costBaselineUsd: number
  /** Tool steps that wait for the owner, to end at the resume. */
  waitingTools: {
    step: number
    toolName: string
    toolUseId: string
    /** The Agent call of a call of a subagent. */
    parentToolUseId?: string
  }[]
  /**
   * The background Agent calls of the main model whose subagent still ran
   * when the stream ended. The end of the stream stopped each one, and a
   * resume does not bring it back, so the first message of the next stream
   * names them (spec M4 4.4). A background Agent call of a subagent is not
   * in the list, as the main model never saw it. Absent in a state saved
   * before the field.
   */
  backgroundAgents?: string[]
  /**
   * True when a recovery rebuilt `backgroundAgents` from the log. The log
   * does not show the end of a subagent, so the list can hold one that
   * ended. A mapper never sets it.
   */
  backgroundAgentsUnsure?: boolean
}

export type EventMapper = {
  map(message: SDKMessage): PlatformEvent[]
  /**
   * Gives a steer event of the runner its seq number. The SDK stream does
   * not echo a steer, so the runner tells the mapper. JS runs one callback
   * at a time, so a call from steer() outside the pump cannot split a map.
   * A line of the runner, as a refusal of the model proxy, takes a seq in
   * the same way.
   */
  record(
    body:
      | SteerEvent
      | SteerReadEvent
      | SteerRemoveEvent
      | SteerNowEvent
      | ServiceLineEvent,
  ): StoredEvent
  state(): MapperState
  /**
   * Stops new steps. An open step still ends, and a tool result, the usage
   * of the open call and the cost still map. Any later model call maps to
   * nothing, so a run that stops on a failure holds no step after it.
   */
  seal(): void
  /**
   * The live output of a Bash call as a delta of its step (M4 8, E2). Null
   * when no step of the call is open: the call has its result, or the
   * stream never started its step. Its result then holds the output.
   */
  toolOutput(
    toolUseId: string,
    text: string,
    cut?: boolean,
  ): ToolOutputEvent | null
  /**
   * Stops the open calls of the background subagents that still run, at the
   * end of the stream. Their `claude` is gone, so no result comes for them,
   * as recovery stops the calls of a subagent with no result.
   */
  endBackground(): PlatformEvent[]
}

/** The token counts of one step, by the kinds that have their own price. */
export type WeightedTokens = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWrite5mTokens: number
  cacheWrite1hTokens: number
}

/**
 * The relative price of a set of tokens. The mapper splits the cost of a
 * query over its steps by it. The app owns its price table, so it passes
 * the function in.
 */
export type CostWeight = (tokens: WeightedTokens) => number

type Step = {
  step: number
  kind: StepKind
  startedAt: number
  text: string
  /** The length of the content, to split the output tokens of a call. */
  size: number
  toolName?: string
  toolUseId?: string
  /** The Agent call of a step of a subagent. */
  parentToolUseId?: string
  /**
   * The reader of the argument of a call while the model writes it (the
   * command of a Bash call, the path of a file call), and how many
   * characters of it went out as `command.delta`. Unset on other steps, and
   * after the input of the call is complete.
   */
  command?: CommandStream
}

/** The command of a Bash call as it streams: its reader, and what went out. */
type CommandStream = { read: (chunk: string) => string; sent: number }

type StreamEvent = SDKPartialAssistantMessage["event"]
type MessageStart = Extract<StreamEvent, { type: "message_start" }>
type MessageDelta = Extract<StreamEvent, { type: "message_delta" }>

// One model call: one message of the API, which can hold several blocks.
type Call = { start: MessageStart["message"]["usage"]; steps: Step[] }

export const initialMapperState: MapperState = {
  nextSeq: 1,
  nextStep: 1,
  costBaselineUsd: 0,
  waitingTools: [],
}

export function createEventMapper(options: {
  state?: MapperState
  /** Milliseconds. The runner passes Date.now, the tests a fake clock. */
  now: () => number
  /**
   * False for a stream from the sandbox (M4 6.11). Code in the sandbox can
   * forge it, so the mapper takes no tokens, no cost and no rate limit
   * sample from it: no `step.usage`, no `cost` event, a result with no total
   * and zero tokens, and no `rate_limit.sample`. The model proxy of the run gives the cost,
   * the tokens and the plan windows of the run from the host.
   */
  trusted?: boolean
  /**
   * The lowest seq of the stream, over the saved one: the runner can write
   * events after the saved state, as at the open of the sandbox.
   */
  firstSeq?: number
  /**
   * The relative price of the tokens of a step. Without it, each step of a
   * query gets an equal part of the cost of the query.
   */
  costWeight?: CostWeight
}): EventMapper {
  const { now } = options
  const costWeight = options.costWeight ?? (() => 0)
  const trusted = options.trusted ?? true
  const resumed = options.state !== undefined
  const saved = options.state ?? initialMapperState
  let nextSeq = Math.max(saved.nextSeq, options.firstSeq ?? 1)
  let nextStep = saved.nextStep
  let costBaseline = saved.costBaselineUsd
  let started = false
  let sealed = false
  let call: Call | null = null
  let block: Step | null = null
  let pending: { step: number; weight: number }[] = []
  // A waiting tool step starts again at the resume, so the duration does not
  // hold the wait for the owner.
  const tools = new Map<string, Step>(
    saved.waitingTools.map((tool) => [
      tool.toolUseId,
      { ...tool, kind: "tool", startedAt: now(), text: "", size: 1 },
    ]),
  )

  // A waiting tool of a resume gets its result before the first model call
  // of the stream, as the call that the owner answered runs first. A call
  // that a stop of the runner cut off gets no result, so it stops at that
  // model call.
  const waitsForResult = new Set(tools.keys())

  // The ids of the tool calls of this mapper, open or ended. Only a frame
  // whose parent is one of them maps to a step of a subagent.
  const savedBackground = saved.backgroundAgents ?? []
  const seen = new Set([...tools.keys(), ...savedBackground])
  // The messages of subagents that this mapper mapped, by uuid.
  const subagentMessages = new Set<string>()
  // The background calls: the ones that ask for it (run_in_background), and
  // each Agent call that Claude Code says it started in the background. A
  // background Agent call gives its result at the start, while its subagent
  // still runs. Its subagent ends at the task_notification of the call.
  const background = new Set<string>(savedBackground)
  // The background Agent calls whose subagent has not ended.
  const backgroundAgents = new Set<string>(savedBackground)
  // The background Agent calls that this stream started and whose subagent
  // runs now. The run page keeps its clock running while one runs, so each
  // change of the count gives a `background.agents` event. A saved call is
  // not in it: its `claude` ended, so its subagent is gone until a frame
  // names it again.
  const liveAgents = new Set<string>()
  // The call that each subagent hangs under, by its task id. A message to a
  // subagent that ended starts it again: its task then names the call of the
  // message, but its steps still name the Agent call. In the same turn they
  // stay under the Agent call. In a later turn they go under the message, as
  // this mapper has no Agent call.
  const agentCalls = new Map<string, string>()
  // The Agent call of each call of a subagent, open or ended, so a call of
  // a nested subagent finds the background Agent call above it.
  const parentOf = new Map<string, string>()
  for (const tool of saved.waitingTools) {
    if (tool.parentToolUseId !== undefined) {
      parentOf.set(tool.toolUseId, tool.parentToolUseId)
    }
  }

  let out: PlatformEvent[] = []
  const emit = (body: StoredEventBody): void => {
    out.push({ ...body, seq: nextSeq++ })
  }

  // A step of a subagent has the id of its Agent call. Its model calls are
  // not the calls of the main loop, so it takes no share of their tokens.
  function openStep(
    kind: StepKind,
    toolName = "",
    toolUseId = "",
    parentToolUseId?: string,
  ): Step {
    const step: Step = {
      step: nextStep++,
      kind,
      startedAt: now(),
      text: "",
      size: 1,
    }
    // A block with no open call, as without stream events, is a turn of
    // its own. A step of a subagent is in no turn of the main loop: the
    // run page shows it under its Agent call.
    const parent =
      parentToolUseId === undefined
        ? { turn: call?.steps[0]?.step ?? step.step }
        : { parentToolUseId }
    if (kind === "tool") {
      step.toolName = toolName
      step.toolUseId = toolUseId
      if (parentToolUseId !== undefined) {
        step.parentToolUseId = parentToolUseId
        parentOf.set(toolUseId, parentToolUseId)
      }
      tools.set(toolUseId, step)
      seen.add(toolUseId)
      emit({
        type: "step.start",
        step: step.step,
        kind,
        toolName,
        toolUseId,
        ...parent,
      })
    } else {
      emit({ type: "step.start", step: step.step, kind, ...parent })
    }
    if (parentToolUseId === undefined) call?.steps.push(step)
    return step
  }

  function endStep(step: Step, status: StepStatus): void {
    if (step.toolUseId) tools.delete(step.toolUseId)
    emit({
      type: "step.end",
      step: step.step,
      kind: step.kind,
      status,
      durationMs: now() - step.startedAt,
      ...(step.kind === "tool" ? {} : { text: step.text }),
    })
  }

  function onStream(event: StreamEvent): void {
    switch (event.type) {
      case "message_start":
        // A call after the seal has no steps, so its usage maps to nothing.
        if (sealed) {
          call = null
          return
        }
        call = { start: event.message.usage, steps: [] }
        for (const id of waitsForResult) {
          const step = tools.get(id)
          if (step) endStep(step, "stopped")
        }
        waitsForResult.clear()
        return
      case "content_block_start": {
        if (sealed) return
        const content = event.content_block
        if (content.type === "text" || content.type === "thinking") {
          block = openStep(content.type)
        } else if (content.type === "tool_use") {
          block = openStep("tool", content.name, content.id)
          const read = argumentReader(content.name)
          if (read !== null) block.command = { read, sent: 0 }
        }
        return
      }
      case "content_block_delta": {
        const delta = event.delta
        if (!block) return
        if (delta.type === "text_delta" && block.kind === "text") {
          block.text += delta.text
          out.push({
            type: "text.delta",
            step: block.step,
            text: delta.text,
            stored: false,
          })
        } else if (
          delta.type === "thinking_delta" &&
          block.kind === "thinking"
        ) {
          block.text += delta.thinking
          out.push({
            type: "thinking.delta",
            step: block.step,
            text: delta.thinking,
            stored: false,
          })
        } else if (
          delta.type === "input_json_delta" &&
          block.command !== undefined
        ) {
          onCommandDelta(block, block.command, delta.partial_json)
        }
        return
      }
      case "content_block_stop":
        // A tool step ends at its result, which comes after the call.
        if (block && block.kind !== "tool") endStep(block, "done")
        if (block) block.command = undefined
        block = null
        return
      case "message_delta":
        if (call) onCallUsage(call, event.usage)
        return
      case "message_stop":
        call = null
        return
    }
  }

  // The live command of a Bash call (spec live run stability, rule 1). Each
  // delta is the next characters of the decoded command, with the count
  // that went out before it, so a client that missed some can tell.
  function onCommandDelta(
    step: Step,
    command: CommandStream,
    json: string,
  ): void {
    const text = command.read(json)
    if (text === "") return
    out.push({
      type: "command.delta",
      step: step.step,
      toolUseId: step.toolUseId ?? "",
      at: command.sent,
      text,
      stored: false,
    })
    command.sent += text.length
  }

  // The SDK sends one assistant message for each block, before the
  // content_block_stop of that block. It holds the full block, so it gives
  // the final text and the tool input. Without stream events, a block that
  // has no open step opens and ends its step here.
  function onAssistant(message: SDKAssistantMessage): void {
    for (const content of message.message.content) {
      if (content.type === "text" || content.type === "thinking") {
        const text = content.type === "text" ? content.text : content.thinking
        const open = block?.kind === content.type ? block : null
        if (sealed && !open) continue
        const step = open ?? openStep(content.type)
        step.text = text
        step.size = Math.max(1, text.length)
        if (!open) endStep(step, "done")
      } else if (content.type === "tool_use") {
        const known = tools.get(content.id)
        if (sealed && !known) continue
        const step = known ?? openStep("tool", content.name, content.id)
        const input = toJsonObject(content.input)
        step.size = Math.max(1, JSON.stringify(input).length)
        if (input.run_in_background === true) {
          background.add(content.id)
          if (isAgentTool(content.name)) addBackgroundAgent(content.id)
        }
        emit({
          type: "tool.input",
          step: step.step,
          toolName: content.name,
          toolUseId: content.id,
          input,
        })
      }
    }
  }

  // A message of a subagent (M4 8, E6). It comes whole, with no stream
  // events, so each block opens its step here. A text or thinking block
  // also ends its step here.
  function onSubagentAssistant(
    message: SDKAssistantMessage,
    parentToolUseId: string,
  ): void {
    if (sealed) return
    // A message that comes again, as in a replay, maps to no second step.
    const id: unknown = message.uuid
    if (typeof id === "string" && id !== "") {
      if (subagentMessages.has(id)) return
      subagentMessages.add(id)
    }
    for (const content of message.message.content) {
      if (content.type === "text" || content.type === "thinking") {
        const step = openStep(content.type, "", "", parentToolUseId)
        step.text = content.type === "text" ? content.text : content.thinking
        endStep(step, "done")
      } else if (content.type === "tool_use") {
        // A frame that comes again opens no second step for its call.
        if (seen.has(content.id)) continue
        const step = openStep("tool", content.name, content.id, parentToolUseId)
        const input = toJsonObject(content.input)
        if (input.run_in_background === true) {
          background.add(content.id)
          if (isAgentTool(content.name)) addBackgroundAgent(content.id)
        }
        emit({
          type: "tool.input",
          step: step.step,
          toolName: content.name,
          toolUseId: content.id,
          input,
        })
      }
    }
  }

  function onUser(message: SDKUserMessage): void {
    const content = message.message.content
    if (typeof content === "string") return
    // The result object of the message belongs to its one tool result.
    const results = content.filter((part) => part.type === "tool_result")
    const diff =
      results.length === 1 ? resultDiff(message.tool_use_result) : null
    for (const part of content) {
      if (part.type !== "tool_result") continue
      const step = tools.get(part.tool_use_id)
      const isError = part.is_error === true
      emit({
        type: "tool.result",
        step: step?.step ?? null,
        toolUseId: part.tool_use_id,
        isError,
        output: resultText(part.content),
        ...(diff === null ? {} : { diff }),
      })
      if (step) endStep(step, isError ? "error" : "done")
      if (!background.has(part.tool_use_id)) endSubagentCalls(part.tool_use_id)
      // A background Agent call that fails starts no subagent, so no
      // task_notification ends it.
      else if (isError) endBackgroundAgent(part.tool_use_id, "error")
    }
  }

  // Claude Code can start a subagent in the background with no word of it in
  // the call: the default of 2.1.353. Only the start of its task says so, and
  // it comes before the result of the call.
  function onTaskStarted(message: SDKTaskStartedMessage): void {
    if (message.task_type !== "local_agent" || message.ambient === true) return
    const toolUseId = agentCalls.get(message.task_id) ?? message.tool_use_id
    if (toolUseId === undefined || !seen.has(toolUseId)) return
    agentCalls.set(message.task_id, toolUseId)
    if (message.is_backgrounded === true) moveToBackground(toolUseId)
  }

  function moveToBackground(toolUseId: string): void {
    background.add(toolUseId)
    addBackgroundAgent(toolUseId)
  }

  // The end of a background task. For a background Agent call, its subagent
  // ended, so its open calls stop as at the end of a foreground Agent call.
  function onTaskNotification(message: SDKMessage): void {
    const task = field(message, "task_id")
    const toolUseId =
      (typeof task === "string" ? agentCalls.get(task) : undefined) ??
      field(message, "tool_use_id")
    if (typeof toolUseId !== "string") return
    const status = field(message, "status")
    endBackgroundAgent(
      toolUseId,
      status === "failed"
        ? "error"
        : status === "stopped"
          ? "stopped"
          : undefined,
    )
  }

  function endBackgroundAgent(
    toolUseId: string,
    end?: BackgroundAgentsEvent["end"],
  ): void {
    if (!backgroundAgents.has(toolUseId)) return
    backgroundAgents.delete(toolUseId)
    endSubagentCalls(toolUseId)
    if (liveAgents.delete(toolUseId)) emitBackgroundAgents(end)
  }

  function addBackgroundAgent(toolUseId: string): void {
    backgroundAgents.add(toolUseId)
    // Code in the sandbox can forge any number of calls. The count only
    // needs to say that one runs, so the set stops at a cap.
    if (liveAgents.has(toolUseId) || liveAgents.size >= MAX_LIVE_AGENTS) return
    liveAgents.add(toolUseId)
    emitBackgroundAgents()
  }

  function emitBackgroundAgents(end?: BackgroundAgentsEvent["end"]): void {
    emit({
      type: "background.agents",
      count: liveAgents.size,
      ids: [...liveAgents],
      ...(end === undefined ? {} : { end }),
    })
  }

  // True for a call of a background subagent that still runs, or of a
  // subagent under it. The end of a main turn does not end such a call.
  function underLiveBackground(step: Step): boolean {
    const passed = new Set<string>()
    let parent = step.parentToolUseId
    while (parent !== undefined && !passed.has(parent)) {
      if (backgroundAgents.has(parent)) return true
      passed.add(parent)
      parent = parentOf.get(parent)
    }
    return false
  }

  // A subagent that its Agent call cut gives no result for its open calls.
  // They stop with the Agent call, as recovery stops them, so no call runs
  // on under an Agent call that ended or waits at the next pause.
  function endSubagentCalls(toolUseId: string): void {
    // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the map
    for (const child of [...tools.values()]) {
      if (child.parentToolUseId !== toolUseId || child.toolUseId === undefined)
        continue
      if (!tools.has(child.toolUseId)) continue
      endStep(child, "stopped")
      endSubagentCalls(child.toolUseId)
    }
  }

  // The final usage of a call comes with message_delta. The input and cache
  // tokens go to the first step of the call, because the call reads its
  // prompt once. The thinking tokens go to the thinking steps. The other
  // output tokens split over the other steps by the length of their content.
  function onCallUsage(current: Call, final: MessageDelta["usage"]): void {
    const { start, steps } = current
    if (steps.length === 0 || !trusted) return
    const input = final.input_tokens ?? start.input_tokens
    const cacheRead =
      final.cache_read_input_tokens ?? start.cache_read_input_tokens ?? 0
    const cacheCreation =
      final.cache_creation_input_tokens ??
      start.cache_creation_input_tokens ??
      0
    const oneHour = Math.min(
      cacheCreation,
      start.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    )
    const output = final.output_tokens
    const thinking =
      numberField(field(final, "output_tokens_details"), "thinking_tokens") ?? 0

    const thinkingSteps = steps.filter((s) => s.kind === "thinking")
    const otherSteps = steps.filter((s) => s.kind !== "thinking")
    const thinkingOut =
      thinkingSteps.length > 0 ? Math.min(thinking, output) : 0
    const outputs = new Map<Step, number>()
    const thinkings = new Map<Step, number>()
    for (const [i, n] of share(thinkingOut, thinkingSteps).entries()) {
      const step = thinkingSteps[i]
      if (!step) continue
      outputs.set(step, n)
      thinkings.set(step, n)
    }
    const rest = output - thinkingOut
    const restSteps = otherSteps.length > 0 ? otherSteps : thinkingSteps
    for (const [i, n] of share(rest, restSteps).entries()) {
      const step = restSteps[i]
      if (step) outputs.set(step, (outputs.get(step) ?? 0) + n)
    }

    for (const [i, step] of steps.entries()) {
      const first = i === 0
      const counts: TokenCounts = {
        inputTokens: first ? input : 0,
        outputTokens: outputs.get(step) ?? 0,
        cacheReadTokens: first ? cacheRead : 0,
        cacheCreationTokens: first ? cacheCreation : 0,
        thinkingTokens: thinkings.get(step) ?? 0,
      }
      emit({ type: "step.usage", step: step.step, ...counts })
      pending.push({
        step: step.step,
        weight: costWeight({
          inputTokens: counts.inputTokens,
          outputTokens: counts.outputTokens,
          cacheReadTokens: counts.cacheReadTokens,
          cacheWrite5mTokens: first ? cacheCreation - oneHour : 0,
          cacheWrite1hTokens: first ? oneHour : 0,
        }),
      })
    }
  }

  // total_cost_usd is a running total for the session, and a resumed
  // session starts from the saved total. So the cost of a query is the
  // change of the total. The query cost holds side calls of the SDK that
  // have no step, so the split by weight gives them to the steps.
  function emitCost(total: number): void {
    // A total below the baseline means the SDK started a new count.
    const queryCost = total >= costBaseline ? total - costBaseline : total
    costBaseline = total
    if (pending.length === 0 && queryCost === 0) return
    const weight = pending.reduce((sum, p) => sum + p.weight, 0)
    const steps = pending.map((p) => ({
      step: p.step,
      costUsd:
        weight > 0
          ? (queryCost * p.weight) / weight
          : queryCost / pending.length,
    }))
    // The last step takes the rounding, so the steps sum to the query cost.
    const last = steps.at(-1)
    if (last) {
      const others = steps.slice(0, -1).reduce((sum, s) => sum + s.costUsd, 0)
      last.costUsd = queryCost - others
    }
    pending = []
    if (!trusted) return
    emit({
      type: "cost",
      queryCostUsd: queryCost,
      totalCostUsd: total,
      steps,
      estimate: true,
    })
  }

  function onResult(result: SDKResultMessage): void {
    // A resumed stream starts with a replay of the defer as a
    // tool_deferred_unavailable result. It is not the end of the run: the
    // stream goes on to the tool result and to the last result.
    const reason = result.terminal_reason ?? result.stop_reason
    if (reason === "tool_deferred_unavailable") {
      costBaseline = result.total_cost_usd
      return
    }
    emitCost(result.total_cost_usd)

    const deferred =
      result.subtype === "success" ? result.deferred_tool_use : undefined
    if (deferred) {
      const step = tools.get(deferred.id)
      emit({
        type: "approval.request",
        step: step?.step ?? null,
        toolName: deferred.name,
        toolUseId: deferred.id,
        input: toJsonObject(deferred.input),
      })
      // A block that the defer cuts off has no stop of its own.
      if (block && block.kind !== "tool") endStep(block, "stopped")
      for (const [id, other] of tools) {
        if (id !== deferred.id) endStep(other, "dropped")
      }
    } else {
      if (block && block.kind !== "tool") endStep(block, "stopped")
      // `claude` 2.1.332 keeps a background subagent running after the
      // result of the main turn, so its calls stay open until they end or
      // until its task_notification.
      // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the map
      for (const open of [...tools.values()]) {
        if (!underLiveBackground(open)) endStep(open, "stopped")
      }
    }
    block = null

    const success = result.subtype === "success"
    emit({
      type: "result",
      status: deferred
        ? "deferred"
        : success && !result.is_error
          ? "success"
          : "error",
      subtype: result.subtype,
      stopReason: result.stop_reason,
      terminalReason: result.terminal_reason ?? null,
      // Only when known, so the events of a clean end stay as they were.
      ...(trusted &&
      result.subtype === "success" &&
      typeof result.api_error_status === "number"
        ? { apiErrorStatus: result.api_error_status }
        : {}),
      totalCostUsd: trusted ? result.total_cost_usd : null,
      costIsEstimate: true,
      usage: trusted ? runUsage(result) : noTokens(),
      text: success && result.result !== "" ? result.result : null,
      structuredOutput: success ? toJson(result.structured_output) : null,
      errors: success
        ? uncheckedActions(result)
        : diagnosticsLast(result.errors),
    })
  }

  // The typed utilization comes first, then the untyped unifiedWindows that
  // check C2 found (spec 5.10). Each window gives one sample.
  function onRateLimit(message: SDKRateLimitEvent): void {
    if (!trusted) return
    const info = message.rate_limit_info
    const samples = new Map<string, Omit<RateLimitSampleEvent, "type">>()
    if (info.rateLimitType) {
      samples.set(info.rateLimitType, {
        window: info.rateLimitType,
        utilization: info.utilization ?? null,
        resetsAt: info.resetsAt ?? null,
        status: info.status,
      })
    }
    const windows = field(info, "unifiedWindows")
    if (isRecord(windows)) {
      for (const [name, window] of Object.entries(windows)) {
        const typed = samples.get(name)
        samples.set(name, {
          window: name,
          utilization:
            typed?.utilization ?? numberField(window, "utilization") ?? null,
          resetsAt: typed?.resetsAt ?? numberField(window, "resetsAt") ?? null,
          status: typed?.status ?? stringField(window, "status") ?? info.status,
        })
      }
    }
    if (samples.size === 0) {
      samples.set("", {
        window: null,
        utilization: info.utilization ?? null,
        resetsAt: info.resetsAt ?? null,
        status: info.status,
      })
    }
    for (const sample of samples.values()) {
      emit({ type: "rate_limit.sample", ...sample })
    }
  }

  function map(message: SDKMessage): PlatformEvent[] {
    out = []
    // The frames of a subagent carry the id of its Agent call. Its calls
    // and results map to steps with that id (M4 8, E6). Its other frames,
    // as the prompt of the subagent, map to nothing. A frame whose parent is
    // no tool call of this run maps to nothing too, so each step of a
    // subagent hangs under a step that exists. The exception is a subagent of
    // an earlier turn that a message started again: its steps go under that
    // message. Its frames carry its task id as `agent_id`, which the types of
    // the SDK leave out (measured on claude 2.1.353).
    if ("parent_tool_use_id" in message && message.parent_tool_use_id) {
      const agent = field(message, "agent_id")
      const parent = seen.has(message.parent_tool_use_id)
        ? message.parent_tool_use_id
        : typeof agent === "string"
          ? agentCalls.get(agent)
          : undefined
      if (parent === undefined) return out
      if (message.type === "assistant") {
        onSubagentAssistant(message, parent)
      } else if (message.type === "user") {
        onUser(message)
      }
      return out
    }
    switch (message.type) {
      case "system":
        if (message.subtype === "init" && !started) {
          started = true
          emit({
            type: "run.start",
            model: message.model,
            tools: message.tools,
            sessionId: message.session_id,
            resumed,
          })
        } else if (message.subtype === "task_started") {
          onTaskStarted(message)
        } else if (message.subtype === "task_updated") {
          // A subagent that held its call goes on in the background.
          const toolUseId = agentCalls.get(message.task_id)
          if (toolUseId !== undefined && message.patch.is_backgrounded === true)
            moveToBackground(toolUseId)
        } else if (message.subtype === "task_notification") {
          onTaskNotification(message)
        } else if (message.subtype === "mirror_error") {
          emit({
            type: "mirror_error",
            error: message.error,
            sessionId: message.key.sessionId,
          })
        }
        break
      case "stream_event":
        onStream(message.event)
        break
      case "assistant":
        onAssistant(message)
        break
      case "user":
        onUser(message)
        break
      case "result":
        onResult(message)
        break
      case "rate_limit_event":
        onRateLimit(message)
        break
      case "conversation_reset":
        emit({ type: "context.clear" })
        break
    }
    return out
  }

  function record(
    body:
      | SteerEvent
      | SteerReadEvent
      | SteerRemoveEvent
      | SteerNowEvent
      | ServiceLineEvent,
  ): StoredEvent {
    return { ...body, seq: nextSeq++ }
  }

  function seal(): void {
    sealed = true
  }

  function endBackground(): PlatformEvent[] {
    out = []
    // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the map
    for (const open of [...tools.values()]) {
      if (underLiveBackground(open)) endStep(open, "stopped")
    }
    // The end of `claude` ends its subagents.
    if (liveAgents.size > 0) {
      liveAgents.clear()
      emitBackgroundAgents("stopped")
    }
    const ended = out
    out = []
    return ended
  }

  function state(): MapperState {
    const mainBackgroundAgents = [...backgroundAgents].filter(
      (id) => !parentOf.has(id),
    )
    return {
      nextSeq,
      nextStep,
      costBaselineUsd: costBaseline,
      waitingTools: [...tools.values()].map((tool) => ({
        step: tool.step,
        toolName: tool.toolName ?? "",
        toolUseId: tool.toolUseId ?? "",
        ...(tool.parentToolUseId === undefined
          ? {}
          : { parentToolUseId: tool.parentToolUseId }),
      })),
      ...(mainBackgroundAgents.length === 0
        ? {}
        : { backgroundAgents: mainBackgroundAgents }),
    }
  }

  function toolOutput(
    toolUseId: string,
    text: string,
    cut = false,
  ): ToolOutputEvent | null {
    const step = tools.get(toolUseId)
    if (step === undefined || text === "") return null
    return {
      type: "tool.output",
      step: step.step,
      toolUseId,
      text,
      ...(cut ? { cut: true as const } : {}),
      stored: false,
    }
  }

  return { map, record, state, seal, toolOutput, endBackground }
}

/** The most background subagents that the count of the run page counts. */
export const MAX_LIVE_AGENTS = 64

// The tool that starts a subagent. `claude` 2.1.332 names it Agent, and an
// older one Task.
export function isAgentTool(name: string): boolean {
  return name === "Agent" || name === "Task"
}

const DIAGNOSTIC = "[ede_diagnostic]"

/**
 * The thread shows the first error as the cause. Claude Code can start the
 * list with a line for its developers (`[ede_diagnostic] ...`), so that line
 * goes after the errors that a person can read.
 */
function diagnosticsLast(errors: string[]): string[] {
  return [
    ...errors.filter((error) => !error.startsWith(DIAGNOSTIC)),
    ...errors.filter((error) => error.startsWith(DIAGNOSTIC)),
  ]
}

/**
 * The error of a turn that ended well, but in which a call got no safety
 * check, so Claude Code refused it (`auto_mode_unchecked`, claude 2.1.337 and
 * later). The `is_error` of its result is true, and its text is the whole
 * answer. So with no error here, the thread shows the first line of the answer
 * as the cause. A call that a retry ran is not in the list. A turn that an API
 * error ended keeps the text of that error. After an outage of the check
 * (`no_verdict`), a second try can be enough.
 */
function uncheckedActions(
  result: Extract<SDKResultMessage, { subtype: "success" }>,
): string[] {
  if (!result.is_error || result.terminal_reason !== "completed") return []
  const refused = result.permission_denials.filter(
    (denial) => denial.auto_mode_unchecked !== undefined,
  )
  if (refused.length === 0) return []
  const names = [...new Set(refused.map((denial) => denial.tool_name))]
  const outage = refused.some(
    (denial) => denial.auto_mode_unchecked === "no_verdict",
  )
  return [
    `Some actions got no safety check, so they did not run: ${names.join(", ")}. To run them, ${outage ? "try again or " : ""}use another permission mode.`,
  ]
}

function noTokens(): TokenCounts {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    thinkingTokens: 0,
  }
}

function runUsage(result: SDKResultMessage): TokenCounts {
  const counts = noTokens()
  for (const usage of Object.values(result.modelUsage)) {
    counts.inputTokens += usage.inputTokens
    counts.outputTokens += usage.outputTokens
    counts.cacheReadTokens += usage.cacheReadInputTokens
    counts.cacheCreationTokens += usage.cacheCreationInputTokens
    counts.thinkingTokens += usage.thinkingTokens ?? 0
  }
  return counts
}

// Splits a whole number over steps by the size of each step, so that the
// parts are whole numbers and sum to the total (largest remainder).
function share(total: number, steps: Step[]): number[] {
  if (steps.length === 0) return []
  const size = steps.reduce((sum, s) => sum + s.size, 0)
  const exact = steps.map((s) => (total * s.size) / size)
  const parts = exact.map(Math.floor)
  let left = total - parts.reduce((sum, n) => sum + n, 0)
  const order = exact
    .map((value, i) => ({ i, rest: value - Math.floor(value) }))
    .toSorted((a, b) => b.rest - a.rest || a.i - b.i)
  for (const { i } of order) {
    if (left <= 0) break
    parts[i] = (parts[i] ?? 0) + 1
    left--
  }
  return parts
}

type ToolResultContent = Extract<
  Exclude<SDKUserMessage["message"]["content"], string>[number],
  { type: "tool_result" }
>["content"]

function resultText(content: ToolResultContent): string {
  if (content === undefined) return ""
  if (typeof content === "string") return content
  return content
    .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
    .join("\n")
}

/**
 * The longest diff that a tool result keeps, in bytes of its JSON (the
 * measure of the entry limit, thread protocol spec 5.15). It is not the cap
 * of the diff copy of a note, which counts characters (`NOTE_LIMITS`). A
 * longer diff is left out for good, and the client shows the diff of the
 * input, as GitHub does not render a large diff. A cut
 * (protocol issue 08) would keep the start and the end of it, a diff with
 * wrong line numbers. Under the cap the cut never reaches it: it cuts the
 * longest string first, so a longer output goes first, and a shorter one
 * leaves the event under the limit.
 */
export const RESULT_DIFF_MAX_BYTES = 32_000

// The hunks of an Edit or Write result of `claude` (`structuredPatch`).
const patchHunksSchema = z.array(
  z.object({
    oldStart: z.number().int(),
    oldLines: z.number().int(),
    newStart: z.number().int(),
    newLines: z.number().int(),
    lines: z.array(z.string()),
  }),
)

/**
 * The diff of a tool result, as unified diff text from its first `@@`, with
 * the line numbers of both files (thread protocol spec, `tool.result`).
 * Null for a result with no hunks, as a new file, and for a diff over the
 * cap.
 */
function resultDiff(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null
  if (!("structuredPatch" in result)) return null
  const hunks = patchHunksSchema.safeParse(result.structuredPatch)
  if (!hunks.success || hunks.data.length === 0) return null
  const files = resultFiles(result)
  // jsdiff, as `claude` uses to make the hunks. It writes the start of an
  // empty side one lower, as the unified diff format does.
  const diff = formatPatch(
    {
      oldFileName: "",
      newFileName: "",
      oldHeader: undefined,
      newHeader: undefined,
      hunks: hunks.data.map((hunk) => withFileText(hunk, files)),
    },
    OMIT_HEADERS,
  )
  const bytes = new TextEncoder().encode(JSON.stringify(diff)).byteLength
  return bytes > RESULT_DIFF_MAX_BYTES ? null : diff
}

type PatchHunk = z.infer<typeof patchHunksSchema>[number]

const editResultSchema = z.object({
  originalFile: z.string(),
  oldString: z.string(),
  newString: z.string(),
  replaceAll: z.boolean().optional(),
})
const writeResultSchema = z.object({
  type: z.literal("update"),
  originalFile: z.string(),
  content: z.string(),
})

/** The lines of a file, with no line end: CRLF and LF each end a line. */
function linesOf(text: string): string[] {
  return text.split(/\r?\n/)
}

/**
 * The lines of the old and the new file of an Edit or a Write update, or
 * null for a side that the result does not hold. An Edit gives the new file
 * as its replace of the old one.
 */
function resultFiles(result: object): {
  old: string[] | null
  new: string[] | null
} {
  const write = writeResultSchema.safeParse(result)
  if (write.success) {
    return {
      old: linesOf(write.data.originalFile),
      new: linesOf(write.data.content),
    }
  }
  const edit = editResultSchema.safeParse(result)
  if (!edit.success) return { old: null, new: null }
  const { originalFile, oldString, newString, replaceAll } = edit.data
  // A function, so a `$` in the new text is no pattern.
  const updated =
    replaceAll === true
      ? originalFile.replaceAll(oldString, () => newString)
      : originalFile.replace(oldString, () => newString)
  return { old: linesOf(originalFile), new: linesOf(updated) }
}

/** The text of a line with no blank space, to tell that two are one line. */
function bare(line: string): string {
  return line.replaceAll(/\s/g, "")
}

/**
 * A hunk with the text of each line from its file. `claude` writes each
 * leading tab of a hunk line as two spaces, and reads CRLF as LF, so a hunk
 * line can differ from the file in its blank space. A line of the file
 * takes the place of a hunk line only when the two differ in blank space
 * alone, so a file that does not match keeps the hunk as it is.
 */
function withFileText(
  hunk: PatchHunk,
  files: { old: string[] | null; new: string[] | null },
): PatchHunk {
  let oldAt = hunk.oldStart - 1
  let newAt = hunk.newStart - 1
  const lines = hunk.lines.map((line) => {
    const mark = line.slice(0, 1)
    const from =
      mark === "+"
        ? files.new?.[newAt]
        : mark === " " || mark === "-"
          ? (files.old?.[oldAt] ?? (mark === " " ? files.new?.[newAt] : null))
          : null
    if (mark === " " || mark === "-") oldAt += 1
    if (mark === " " || mark === "+") newAt += 1
    return typeof from === "string" && bare(from) === bare(line.slice(1))
      ? `${mark}${from}`
      : line
  })
  return { ...hunk, lines }
}

// The file calls, by the field that holds their path.
const PATH_FIELDS: Record<string, string> = {
  Read: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
}

/**
 * The reader of the argument that the live row of a call shows while the
 * model writes its input, or null for a call with none. A Bash call streams
 * its command as it grows. A file call sends its path once the path is
 * complete, often long before the rest of the input: a part of a path
 * would change its words when the folder of the work comes off its front.
 */
function argumentReader(tool: string): ((chunk: string) => string) | null {
  if (tool === "Bash") return fieldReader("command")
  const key = PATH_FIELDS[tool]
  return key === undefined ? null : fieldReader(key, { whole: true })
}

/**
 * Reads the string value of a top-level field of a JSON object while the
 * object is being written. Each call takes the next chunk of the JSON and
 * gives the new characters of the value, or "" when none came.
 *
 * `@streamparser/json` emits the value so far after each chunk. It decodes
 * each character once, and it holds back an escape or a high surrogate that
 * is not complete yet, so the text that went out never changes. A value
 * that is no string, or JSON that is not valid, gives nothing more. With
 * `whole`, the value goes out in one piece once it is complete.
 */
export function fieldReader(
  key: string,
  { whole = false }: { whole?: boolean } = {},
): (chunk: string) => string {
  const parser = new JSONParser({
    paths: [`$.${key}`],
    keepStack: false,
    emitPartialTokens: true,
    emitPartialValues: true,
  })
  let value = ""
  // The value is complete.
  let complete = false
  // No more text comes: the value is complete, or the JSON is not valid.
  let done = false
  parser.onValue = (info) => {
    if (typeof info.value !== "string") return
    value = info.value
    if (info.partial !== true) {
      complete = true
      done = true
    }
  }
  parser.onError = () => {
    done = true
  }
  let sent = 0
  return (chunk) => {
    if (done) return ""
    parser.write(chunk)
    // With `whole`, the value goes out in one piece once it is complete.
    if (whole && !complete) return ""
    const text = value.slice(sent)
    sent = value.length
    return text
  }
}

function toJsonObject(value: unknown): JsonObject {
  const json = JSON.parse(JSON.stringify(value ?? null)) as Json
  return json !== null && typeof json === "object" && !Array.isArray(json)
    ? json
    : {}
}

function toJson(value: unknown): Json {
  if (value === undefined) return null
  return JSON.parse(JSON.stringify(value)) as Json
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

// Reads a field that sdk.d.ts does not list, such as unifiedWindows.
function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function numberField(value: unknown, key: string): number | undefined {
  const found = field(value, key)
  return typeof found === "number" ? found : undefined
}

function stringField(value: unknown, key: string): string | undefined {
  const found = field(value, key)
  return typeof found === "string" ? found : undefined
}
