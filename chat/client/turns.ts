// The steps of a run as model turns, for the run view. One turn is one model
// call: what the model thought and wrote, and the tool calls it made, up to
// the next call. The times are wall times, so the turns add up to the run:
// tool calls that ran at the same time count once, and a wait for the owner
// counts in none. No React and no DOM, so `bun test` covers it.
import { stepArgument } from "../protocol"
import { firstLine } from "../protocol/title"
import { commandLine, toolArgument } from "./steps"

import type { RunView, StreamStep } from "./run-stream"

// The runner gives a summary its title by this rule too, so it lives in the
// protocol (thread screens spec 5.2).
export { firstLine }

type Wait = RunView["waits"][number]

/** The calls of one tool in a turn, as one line. A single call is a group of one. */
export type CallGroup = {
  id: string
  toolName: string
  steps: StreamStep[]
  ok: number
  errors: number
  running: number
  /** Calls that stopped or were dropped before a result. */
  stopped: number
  /** Wall time from the first input to the last result. Null when not known. */
  durationMs: number | null
  /** True when two calls of the group ran at the same time. */
  parallel: boolean
  /** Each call as a group of one, when the group has more. */
  each: CallGroup[]
  /** The call stays a line of its own, as a call with its approval card. */
  apart: boolean
  /**
   * The steps of the subagent of a single Agent call, in order (M4 8, E6).
   * Empty for any other group.
   */
  subagent: SubagentEntry[]
}

/**
 * One step of a subagent, on the rail of its Agent call: a tool call as a
 * group of one, which can hold a subagent of its own, or what the subagent
 * wrote or thought.
 */
export type SubagentEntry =
  | { kind: "call"; group: CallGroup }
  | { kind: "text" | "thinking"; step: StreamStep }

/**
 * A step of a subagent, with the steps of the subagent that it starts when
 * it is an Agent call too.
 */
export type SubagentStep = { step: StreamStep; subagent: SubagentStep[] }

/** The one empty list, so a row with no subagent keeps its props. */
const NO_STEPS: SubagentStep[] = []
const NO_ENTRIES: SubagentEntry[] = []

/**
 * Where each step shows. A step of a subagent shows on the rail of the Agent
 * call that started it (M4 8, E6), and a subagent of a subagent is one more
 * rail. The turns hold only the steps of the main model. A step of a
 * subagent that has an approval, or is running and has asked for one, shows
 * in the main list, where its card can show. So does a step whose parent is
 * no step of the run.
 */
export function placeSteps(steps: readonly StreamStep[]): {
  main: StreamStep[]
  subagentOf: (step: StreamStep) => SubagentStep[]
} {
  if (steps.every((s) => s.parentToolUseId === null)) {
    return { main: [...steps], subagentOf: () => NO_STEPS }
  }
  const byCall = new Map<string, StreamStep>()
  for (const step of steps) {
    if (step.toolUseId !== null) byCall.set(step.toolUseId, step)
  }
  // False when a parent above the step is no step of the run, or when the
  // parents make a loop.
  const reachesMain = (step: StreamStep): boolean => {
    const visited = new Set<StreamStep>()
    let at = step
    while (at.parentToolUseId !== null) {
      const parent = byCall.get(at.parentToolUseId)
      if (parent === undefined || visited.has(parent)) return false
      visited.add(parent)
      at = parent
    }
    return true
  }
  const main: StreamStep[] = []
  const byParent = new Map<string, StreamStep[]>()
  for (const step of steps) {
    const parent = step.parentToolUseId
    if (
      parent === null ||
      step.approval !== null ||
      (step.approvalRequested && step.status === "running") ||
      !reachesMain(step)
    ) {
      main.push(step)
      continue
    }
    const list = byParent.get(parent) ?? []
    list.push(step)
    byParent.set(parent, list)
  }
  const tree = new Map<string, SubagentStep[]>()
  const subagentOf = (step: StreamStep): SubagentStep[] => {
    const id = step.toolUseId
    const children = id === null ? undefined : byParent.get(id)
    if (id === null || children === undefined) return NO_STEPS
    const known = tree.get(id)
    if (known !== undefined) return known
    const list = children.map((child) => ({
      step: child,
      subagent: subagentOf(child),
    }))
    tree.set(id, list)
    return list
  }
  return { main, subagentOf }
}

export type Turn = {
  /** From 1, in the order of the run. */
  index: number
  /** `turn-<first step>`, stable while the run goes on. */
  id: string
  steps: StreamStep[]
  /** The text that the model wrote in the turn, in order. */
  text: string
  /** The text below the title: all of it, less the line the title shows. */
  body: string
  /** The thinking with text. Empty when the model shared none. */
  thinking: string
  calls: CallGroup[]
  /** One line for the turn: its first text line, else its tools. */
  title: string
  /** When the turn began, on the runner clock. */
  startedAt: number | null
  /**
   * The waits of its run for the owner, so a clock inside the turn can
   * leave them out.
   */
  waits: readonly Wait[]
  /** Wall time of the turn, waits left out. Null when the events had no time. */
  durationMs: number | null
  /** The part of `durationMs` before the model call ended. */
  modelMs: number | null
  /** The rest: the tools ran, or the runner waited for them. */
  toolMs: number | null
  /** Null until a cost event names a step of the turn. */
  costUsd: number | null
  inputTokens: number
  outputTokens: number
  /** A step of the turn runs now. */
  live: boolean
  /**
   * The result sentence of a run that passed, on its last turn. Null on any
   * other turn.
   */
  result: string | null
}

/* ------------------------------------------------------------------
   Grouping
------------------------------------------------------------------ */

function readInput(step: StreamStep): number {
  const t = step.tokens
  return t === null
    ? 0
    : t.inputTokens + t.cacheReadTokens + t.cacheCreationTokens
}

/**
 * The steps in turns. The runner names the first step of each model call
 * on step.start (`turn`). An older event has none, so two fallbacks:
 * - the first block of a model call holds what the call read, so a step
 *   with input tokens starts a turn;
 * - with no tokens, as for a sandbox run, a step starts a turn when the
 *   turn before it made tool calls and each of them returned first.
 * The steps that a retry reused from the failed run are one turn: they came
 * with no times, and the failed run shows their turns.
 */
export function groupTurns(steps: readonly StreamStep[]): StreamStep[][] {
  const turns: StreamStep[][] = []
  let current: StreamStep[] = []
  let tools = emptyTools()
  for (const step of steps) {
    if (current.length > 0 && startsTurn(step, current, tools)) {
      turns.push(current)
      current = []
      tools = emptyTools()
    }
    current.push(step)
    if (step.kind === "tool") {
      tools.count++
      if (step.resultAt === null) tools.open++
      else tools.lastResult = Math.max(tools.lastResult, step.resultAt)
    }
  }
  if (current.length > 0) turns.push(current)
  return turns
}

/**
 * The tool calls of the turn that `groupTurns` builds, kept as it goes, so
 * a turn of many calls is not read again for each new step.
 */
type ToolTally = {
  count: number
  /** The calls with no result yet. */
  open: number
  /** The latest result time. */
  lastResult: number
}

function emptyTools(): ToolTally {
  return { count: 0, open: 0, lastResult: Number.NEGATIVE_INFINITY }
}

function startsTurn(
  step: StreamStep,
  current: StreamStep[],
  tools: ToolTally,
): boolean {
  const last = current.at(-1)
  if (last === undefined) return true
  if (step.reused !== last.reused) return true
  if (step.reused) return false
  if (step.turn !== null && last.turn !== null) return step.turn !== last.turn
  if (step.tokens !== null) return readInput(step) > 0
  if (tools.count === 0 || last.kind !== "tool") return false
  if (step.kind !== "tool") return true
  // Each call of the turn returned before this step opened.
  const opened = step.openedAt
  return opened !== null && tools.open === 0 && tools.lastResult <= opened
}

/* ------------------------------------------------------------------
   Time
------------------------------------------------------------------ */

/**
 * Milliseconds from `from` to `to`, less the time that the run waited.
 *
 * An open wait holds all of the span after its start. The result of an
 * approved call comes before the resume that closes the wait, so it falls
 * in the wait, and the time does not change when the resume comes.
 */
export function activeMs(
  from: number,
  to: number,
  waits: readonly Wait[],
): number {
  if (to <= from) return 0
  let ms = to - from
  for (const wait of waits) {
    const overlap = Math.min(to, wait.to ?? to) - Math.max(from, wait.from)
    if (overlap > 0) ms -= overlap
  }
  return Math.max(0, ms)
}

const maxOf = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null)
  return known.length === 0 ? null : Math.max(...known)
}

const minOf = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null)
  return known.length === 0 ? null : Math.min(...known)
}

/** The last time that an event of the step came. */
function lastSeen(step: StreamStep): number | null {
  return maxOf([
    step.openedAt,
    step.inputAt,
    step.resultAt,
    step.usageAt,
    step.startedAt !== null && step.durationMs !== null
      ? step.startedAt + step.durationMs
      : null,
  ])
}

// The model call ends with its usage. A run in the sandbox gives no usage,
// so then the call ends when its last block ended: the input of a tool call
// is complete, or a text block stopped.
function modelEnd(steps: StreamStep[]): number | null {
  const usage = maxOf(steps.map((s) => s.usageAt))
  if (usage !== null) return usage
  return maxOf(
    steps.map((s) =>
      s.kind === "tool"
        ? s.inputAt
        : s.openedAt !== null && s.durationMs !== null
          ? s.openedAt + s.durationMs
          : null,
    ),
  )
}

type GroupContext = {
  waits: readonly Wait[]
  now: number
  live: boolean
  subagentOf: (step: StreamStep) => SubagentStep[]
}

function subagentEntries(
  steps: SubagentStep[],
  ctx: GroupContext,
): SubagentEntry[] {
  if (steps.length === 0) return NO_ENTRIES
  return steps.map(({ step, subagent }): SubagentEntry => {
    if (step.kind !== "tool") return { kind: step.kind, step }
    const group = callGroup(step.toolName ?? "tool", [step], {
      ...ctx,
      subagentOf: () => subagent,
    })
    return { kind: "call", group }
  })
}

function callGroup(
  toolName: string,
  steps: StreamStep[],
  ctx: GroupContext,
): CallGroup {
  const { waits, now, live } = ctx
  const running = steps.filter((s) => s.status === "running").length
  const errors = steps.filter(
    (s) => s.status === "error" || (s.kind === "tool" && s.isError),
  ).length
  const ok = steps.filter(
    (s) => s.status === "done" && !s.isError && s.output !== null,
  ).length
  const stopped = steps.filter(
    (s) => s.status === "stopped" || s.status === "dropped",
  ).length
  const from = minOf(steps.map((s) => s.inputAt))
  const results = steps.map((s) => s.resultAt)
  const to =
    running > 0 && live
      ? now
      : results.every((r) => r !== null)
        ? maxOf(results)
        : null
  let durationMs: number | null = null
  if (from !== null && to !== null) durationMs = activeMs(from, to, waits)
  else if (steps.length === 1) durationMs = steps[0]?.durationMs ?? null
  const sorted = steps
    .filter((s) => s.inputAt !== null)
    .toSorted((a, b) => (a.inputAt ?? 0) - (b.inputAt ?? 0))
  let parallel = false
  let reach = -Infinity
  for (const s of sorted) {
    if ((s.inputAt ?? 0) < reach) parallel = true
    reach = Math.max(reach, s.resultAt ?? now)
  }
  return {
    id: `call-${steps[0]?.step ?? 0}`,
    toolName,
    steps,
    ok,
    errors,
    running,
    stopped,
    durationMs,
    parallel,
    each:
      steps.length > 1 ? steps.map((s) => callGroup(toolName, [s], ctx)) : [],
    apart: false,
    subagent:
      steps.length === 1 && steps[0] !== undefined
        ? subagentEntries(ctx.subagentOf(steps[0]), ctx)
        : NO_ENTRIES,
  }
}

export { toolArgument }

/**
 * What the line of one call shows after the tool name. A built-in tool of
 * `claude` shows its command, its path, its pattern or its skill (M4 8, E1).
 * An Agent call shows its subagent and its task. Any other tool shows its
 * first plain input value.
 */
export function callArgument(step: StreamStep): string {
  // The argument of `stepArgument`, as `latestEvent` names it too.
  const arg = stepArgument(step.toolName, step.input)
  return step.toolName === "Bash" ? commandLine(arg) : arg
}

/* ------------------------------------------------------------------
   Turns
------------------------------------------------------------------ */

/** "kv.get, rss.fetch ×13", for a turn with no text. */
function toolsTitle(calls: CallGroup[]): string {
  return calls
    .map((c) =>
      c.steps.length > 1 ? `${c.toolName} ×${c.steps.length}` : c.toolName,
    )
    .join(", ")
}

export type TurnsInput = {
  view: Pick<RunView, "steps" | "startedAt" | "endedAt" | "waits">
  /** The run goes on, so a turn with no end runs to now. */
  live: boolean
  now: number
  /**
   * The result sentence of a run that passed. Its last turn reads
   * 'Finished: "<sentence>"'.
   */
  finished: string | null
  /** A step that must stay a line of its own, as a call with its approval card. */
  keepApart?: (step: StreamStep) => boolean
  /**
   * The steps of the subagent of an Agent call (placeSteps). `view.steps`
   * then holds only the steps of the main model.
   */
  subagentOf?: (step: StreamStep) => SubagentStep[]
}

/**
 * The turns of one run. A turn ends where the next one starts, so the steps
 * of two runs with a wait between them make a last turn that counts the
 * wait. For a segment with several runs, use `sessionItems` (./items), which
 * builds the turns one run at a time.
 */
/**
 * The turns of the last call of `buildTurns` with this cache, by the
 * number of the first step of each. A turn whose steps and times did not
 * change keeps its object, and is not built again: a long run builds only
 * its newest turns for each new event.
 */
export type TurnsCache = Map<number, { key: readonly unknown[]; turn: Turn }>

function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
}

export function buildTurns(input: TurnsInput, cache?: TurnsCache): Turn[] {
  const { view, live, now } = input
  const { waits } = view
  const ctx: GroupContext = {
    waits,
    now,
    live,
    subagentOf: input.subagentOf ?? (() => NO_STEPS),
  }
  const groups = groupTurns(view.steps)
  const starts = groups.map((g, i) =>
    i === 0
      ? (minOf([view.startedAt, g[0]?.openedAt ?? null]) ?? null)
      : (g[0]?.openedAt ?? null),
  )
  const waitsKey = cache === undefined ? "" : JSON.stringify(waits)
  const used = new Set<number>()
  const turns = groups.map((steps, i): Turn => {
    const last = i === groups.length - 1
    const start = starts[i] ?? null
    const end = last
      ? (view.endedAt ?? (live ? now : maxOf(steps.map(lastSeen))))
      : (starts[i + 1] ?? maxOf(steps.map(lastSeen)))
    const first = steps[0]?.step
    // A turn with a subagent call gets new subagent steps for each call,
    // so it is built each time.
    const kept =
      cache === undefined ||
      first === undefined ||
      steps.some((s) => s.kind === "tool" && ctx.subagentOf(s).length > 0)
        ? null
        : first
    if (kept === null || cache === undefined) {
      return buildTurn(steps, i, last, start, end)
    }
    // The time now reaches a turn that can still run: the last one, and
    // one with a call that has no result.
    const usesNow =
      last ||
      steps.some(
        (s) =>
          s.status === "running" || (s.kind === "tool" && s.resultAt === null),
      )
    const key = [
      i,
      start,
      end,
      live,
      last,
      last ? input.finished : null,
      usesNow ? now : null,
      input.keepApart,
      waitsKey,
      ...steps,
    ]
    used.add(kept)
    const cached = cache.get(kept)
    if (cached !== undefined && sameValues(cached.key, key)) return cached.turn
    const turn = buildTurn(steps, i, last, start, end)
    cache.set(kept, { key, turn })
    return turn
  })
  if (cache !== undefined) {
    for (const step of cache.keys()) if (!used.has(step)) cache.delete(step)
  }
  return turns

  function buildTurn(
    steps: StreamStep[],
    i: number,
    last: boolean,
    start: number | null,
    end: number | null,
  ): Turn {
    const turnLive = live && steps.some((s) => s.status === "running")

    const calls: CallGroup[] = []
    const byName = new Map<string, CallGroup>()
    for (const step of steps) {
      if (step.kind !== "tool") continue
      const name = step.toolName ?? "tool"
      const apart = input.keepApart?.(step) === true
      const group = apart ? undefined : byName.get(name)
      if (group === undefined) {
        const made = { ...callGroup(name, [step], ctx), apart }
        calls.push(made)
        if (!apart) byName.set(name, made)
      } else {
        group.steps.push(step)
      }
    }
    // Each group with more calls gets its numbers again. Reused calls ran
    // in the failed run, so they have no time here.
    const reused = steps.every((s) => s.reused)
    for (let c = 0; c < calls.length; c++) {
      const group = calls[c]
      if (group === undefined) continue
      const made =
        group.steps.length > 1
          ? callGroup(group.toolName, group.steps, ctx)
          : group
      calls[c] = reused
        ? {
            ...made,
            durationMs: null,
            each: made.each.map((e) => ({ ...e, durationMs: null })),
          }
        : made
    }

    let durationMs: number | null = null
    let modelMs: number | null = null
    if (start !== null && end !== null && !reused) {
      durationMs = activeMs(start, end, waits)
      const callEnd = modelEnd(steps)
      const modelTo =
        callEnd === null
          ? steps.some((s) => s.kind === "tool")
            ? start
            : end
          : Math.min(callEnd, end)
      modelMs = Math.min(durationMs, activeMs(start, modelTo, waits))
    }

    const text = steps
      .filter((s) => s.kind === "text")
      .map((s) => s.text.trim())
      .filter((t) => t !== "")
      .join("\n\n")
    const thinking = steps
      .filter((s) => s.kind === "thinking")
      .map((s) => s.text.trim())
      .filter((t) => t !== "")
      .join("\n\n")
    let title = firstLine(text) || toolsTitle(calls)
    let body = text
    // A title cut to fit keeps the whole text below it.
    if (title !== "" && title === firstLine(text) && !title.endsWith("…")) {
      const lines = text.split("\n")
      const at = lines.findIndex((l) => l.trim() !== "")
      body = lines
        .slice(at + 1)
        .join("\n")
        .trim()
    }
    // A title that is not the first line of the text keeps all the text below.
    if (reused) {
      const first = steps[0]?.step
      const final = steps.at(-1)?.step
      title =
        first === final
          ? `Step ${first}, reused`
          : `Steps ${first} to ${final}, reused`
      body = text
    } else if (last && input.finished !== null) {
      title = `Finished: "${input.finished}"`
      body = text
    } else if (title === "") {
      title = turnLive ? "Thinking" : "Thought"
    }
    const costs = steps.map((s) => s.costUsd)
    return {
      index: i + 1,
      id: `turn-${steps[0]?.step ?? i}`,
      steps,
      text,
      body,
      thinking,
      calls,
      title,
      startedAt: start,
      waits,
      durationMs,
      modelMs,
      toolMs:
        durationMs === null || modelMs === null ? null : durationMs - modelMs,
      costUsd: costs.some((c) => c !== null)
        ? costs.reduce<number>((sum, c) => sum + (c ?? 0), 0)
        : null,
      inputTokens: steps.reduce((sum, s) => sum + readInput(s), 0),
      outputTokens: steps.reduce(
        (sum, s) => sum + (s.tokens?.outputTokens ?? 0),
        0,
      ),
      live: turnLive,
      result: last ? resultSentence(steps, input.finished) : null,
    }
  }
}

/**
 * The result sentence of the run. The run row cuts it to 200 characters, so
 * the StructuredOutput call of the turn gives the whole of it. The call
 * counts only when the run row holds its sentence: the runner can refuse
 * the output with the result schema of the agent, and then keeps the text.
 */
function resultSentence(
  steps: readonly StreamStep[],
  finished: string | null,
): string | null {
  if (finished === null) return null
  const call = steps.findLast(
    (s) =>
      s.toolName === "StructuredOutput" && s.status === "done" && !s.isError,
  )
  const said = call?.input?.sentence
  if (typeof said !== "string") return finished
  const whole = said.trim()
  const cut = finished.endsWith("...") ? finished.slice(0, -3) : null
  const kept =
    whole === finished || (cut !== null && cut !== "" && whole.startsWith(cut))
  return kept ? whole : finished
}

/**
 * What a call line shows after the tool name. A few calls show their
 * arguments ("last-mail, seen"). More calls show a count ("×13") and how
 * they went ("13 ok, in parallel").
 */
export function callSummary(group: CallGroup): {
  times: boolean
  text: string
} {
  const [only] = group.steps
  if (group.steps.length === 1 && only !== undefined) {
    return {
      times: false,
      // The result of an Agent call starts with the hand-back frame of
      // `claude`, not with the reply of the subagent, so it shows no result.
      text:
        callArgument(only) ||
        (only.toolName === "Agent" ? "" : toolResultLine(only.output)),
    }
  }
  if (group.steps.length <= 3 && group.errors === 0 && group.running === 0) {
    const args = group.steps.map(callArgument).filter(Boolean)
    if (args.length === group.steps.length) {
      return { times: false, text: args.join(", ") }
    }
  }
  const parts: string[] = []
  if (group.ok > 0) parts.push(`${group.ok} ok`)
  if (group.errors > 0) {
    parts.push(`${group.errors} ${group.errors === 1 ? "error" : "errors"}`)
  }
  if (group.running > 0) parts.push(`${group.running} running`)
  if (group.stopped > 0) parts.push(`${group.stopped} stopped`)
  const head = parts.join(", ")
  if (head === "") return { times: true, text: "" }
  return { times: true, text: group.parallel ? `${head}, in parallel` : head }
}

const RESULT_LINE_MAX = 48

/** The first line of a tool result with text, cut to fit the tool line. */
export function toolResultLine(output: string | null): string {
  const line =
    output
      ?.split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? ""
  return line.length > RESULT_LINE_MAX
    ? `${line.slice(0, RESULT_LINE_MAX - 1)}…`
    : line
}

/* ------------------------------------------------------------------
   Reply
------------------------------------------------------------------ */

/** One turn of a reply, with the step where the run failed in it. */
export type ReplyTurn = { turn: Turn; failedStep: number | null }

/** The call that hands the result of the run to the runner. */
export const RESULT_TOOL = "StructuredOutput"

/**
 * What shows as the reply, outside the timeline, once the run has no next
 * turn on its way:
 * - `turn`: the last turn, when it holds text and no calls but the result
 *   call (the summary that a run writes before it hands its result over);
 * - `result`: the result sentence of the run, when its last turn made other
 *   calls. The turn then stays in the timeline with its calls.
 */
export type Reply =
  | { kind: "turn"; item: ReplyTurn }
  | { kind: "result"; text: string }

export function replyOf(
  turns: readonly ReplyTurn[],
  thinking: boolean,
): { work: readonly ReplyTurn[]; reply: Reply | null } {
  const none = { work: turns, reply: null }
  const last = turns.at(-1)
  if (last === undefined || thinking) return none
  const { turn, failedStep } = last
  if (failedStep !== null || turn.steps.every((s) => s.reused)) return none
  const ends = turn.calls.every((group) => group.toolName === RESULT_TOOL)
  if (ends && turn.text !== "") {
    return { work: turns.slice(0, -1), reply: { kind: "turn", item: last } }
  }
  if (turn.result !== null) {
    return { work: turns, reply: { kind: "result", text: turn.result } }
  }
  return none
}
