// The subagents of a turn that runs, as the rows of the thread view: the
// title of each with the time of all its work, and under it what it does now.
// They stand while the turn runs, a done one too, so no row jumps up. Only
// Claude Code tells the steps of a subagent: Codex drops them, and OpenCode
// sends none. No React and no DOM, so `bun test` covers it.
import { z } from "zod"

import {
  backgroundAgentsEventSchema,
  taskEndedEventSchema,
  type SessionEvent,
} from "../protocol"
import { activeMs, firstLine } from "./turns"

import type { StreamStep } from "./run-stream"
import type { ThreadEntry } from "./thread-log"

/** The tool of Claude Code that starts a subagent. */
const START_TOOL = "Agent"
/** The tool of Claude Code that sends a message to a subagent. */
const MESSAGE_TOOL = "SendMessage"

/** How long the words of a call stay after its end, with no light. */
export const CALL_STAYS_MS = 1000
/** How long the words of a new message stay, unless a call comes. */
export const MESSAGE_STAYS_MS = 3000

/** The words of a call, as its row has them in the thread. */
type Words = { verb: string; argument: string }

/** What a subagent does now. `key` names it, so a clock changes no row. */
export type SubagentLine = Words & {
  key: string
  kind: "call" | "thinking" | "message" | "waits" | "done" | "failed" | "ended"
  /** The time of the line. Null for a line with no clock. */
  ms: number | null
}

export type ThreadSubagent = {
  /** The id of the call that started it. */
  id: string
  title: string
  /** The time of all its work, also after a new message. */
  ms: number
  line: SubagentLine
  /**
   * Words that stand in place of `line` for `forMs` more: those of the call
   * that just ended, or of a new message. Null when none do.
   */
  still: { line: SubagentLine; forMs: number } | null
  /**
   * How many end lines, as "Finished: …", its work gives the turn: one each
   * time it works in the background.
   */
  endLines: number
}

export type SubagentsInput = {
  /** The entries of the turn, in order. */
  entries: readonly ThreadEntry[]
  /** All steps of the turn, also those of the subagents. */
  steps: readonly StreamStep[]
  /** The approvals that wait for the owner, by the id of their call. */
  pending: ReadonlySet<string>
  now: number
  wordsOf: (step: StreamStep) => Words
  /** The title of a subagent of an earlier turn, by the id of its agent. */
  titleOf: (agent: string) => string | null
}

/** A time that a subagent worked. `to` is null while it works. */
type Span = {
  from: number
  to: number | null
  /** The message that started it again. Null for its first work. */
  message: { step: number; text: string } | null
}

type Found = {
  root: StreamStep
  spans: Span[]
  /** The call that started it still runs. */
  called: boolean
  /** It is in the last list of the background. */
  listed: boolean
  /** How many times it came into that list. */
  listings: number
  end: "done" | "failed" | "ended"
  reason: string
}

function textOf(step: StreamStep, name: string): string {
  const value = step.input?.[name]
  return typeof value === "string" ? value : ""
}

function stepOf(event: SessionEvent): unknown {
  return (event as Record<string, unknown>)["step"]
}

/** The message of a `SendMessage` call. */
function messageOf(step: StreamStep): Span["message"] {
  const text = textOf(step, "message") || textOf(step, "summary")
  return { step: step.step, text: firstLine(text) }
}

/**
 * What Claude Code puts before the words of an error, with its status. A
 * colon or a status must follow "API Error", as an error can begin with it.
 */
const ERROR_PREFIX =
  /^\s*(?:Agent terminated early due to an API error:\s*)?(?:API Error(?:\s*:\s*(\d{3}\b)?|\s+(\d{3})(?=[\s:]|$))[\s:]*)?/i

/** The JSON of an API error. */
const apiErrorSchema = z.looseObject({
  error: z.looseObject({
    type: z.string().catch(""),
    message: z.string().catch(""),
  }),
})

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The words of an error that can be the JSON of the API, whole or cut. */
function errorWords(text: string): string {
  const { data } = apiErrorSchema.safeParse(parseJson(text))
  if (data !== undefined) {
    return data.error.message.trim() || data.error.type.trim()
  }
  const message =
    /^\s*\{.*?"message"\s*:\s*"((?:[^"\\]|\\u[\da-f]{4}|\\[^u])+)/is.exec(
      text,
    )?.[1]
  if (message === undefined) return text
  const decoded = parseJson(`"${message}"`)
  return typeof decoded === "string" ? decoded : message
}

/**
 * Why a subagent failed, on one line. Claude Code sends "Agent terminated
 * early due to an API error: API Error: 400 …", and the words can be the
 * JSON of the API. With no words left, the line names the API error.
 */
function reasonOf(text: string | null | undefined): string {
  const all = text ?? ""
  const prefix = ERROR_PREFIX.exec(all)
  const words = firstLine(errorWords(all.slice(prefix?.[0].length ?? 0)))
  if (words !== "" || firstLine(all) === "") return words
  const status = prefix?.[1] ?? prefix?.[2]
  return status === undefined ? "API error" : `API error ${status}`
}

/**
 * The calls of the main agent that started a subagent, in the order of their
 * start. A message to a subagent of an earlier turn is one too: the steps of
 * the subagent come under it.
 */
function rootsOf({ steps, entries }: SubagentsInput): StreamStep[] {
  const listed = new Set<string>()
  for (const { event } of entries) {
    if (event.type !== "background.agents") continue
    const parsed = backgroundAgentsEventSchema.safeParse(event)
    for (const id of parsed.data?.ids ?? []) listed.add(id)
  }
  return steps.filter(
    (step) =>
      step.kind === "tool" &&
      step.parentToolUseId === null &&
      step.toolUseId !== null &&
      step.input !== null &&
      (step.toolName === START_TOOL ||
        (step.toolName === MESSAGE_TOOL && listed.has(step.toolUseId))),
  )
}

/** The steps under each root, also those of a subagent of a subagent. */
function stepsUnder(
  roots: readonly StreamStep[],
  steps: readonly StreamStep[],
): Map<string, StreamStep[]> {
  const under = new Map<string, StreamStep[]>()
  const rootOf = new Map<string, string>()
  for (const { toolUseId } of roots) {
    if (toolUseId === null) continue
    under.set(toolUseId, [])
    rootOf.set(toolUseId, toolUseId)
  }
  // A parent comes before its steps.
  for (const step of steps) {
    const root =
      step.parentToolUseId === null
        ? undefined
        : rootOf.get(step.parentToolUseId)
    if (root === undefined) continue
    under.get(root)?.push(step)
    if (step.toolUseId !== null) rootOf.set(step.toolUseId, root)
  }
  return under
}

/**
 * Whether a call started this task. Claude Code gives its id in the output of
 * the call: `agentId: …`, or `resumedAgentId` for a message.
 */
function startedTask(root: StreamStep, task: string): boolean {
  return task !== "" && (root.output ?? "").includes(task)
}

/** Whether the call itself failed, so it may have started no subagent. */
function didFail(root: StreamStep): boolean {
  return root.isError || root.status === "error"
}

/** When each subagent worked, and how it ended, from the log of the turn. */
function workOf(
  roots: readonly StreamStep[],
  { entries, steps }: SubagentsInput,
): Found[] {
  const found = roots.map((root): Found => ({
    root,
    spans: [],
    called: false,
    listed: false,
    listings: 0,
    end: "done",
    reason: "",
  }))
  const messages = steps.filter(
    (step) => step.kind === "tool" && step.toolName === MESSAGE_TOOL,
  )
  const used = new Set<StreamStep>()
  /** The message that started a subagent again at `at`. */
  const messageAt = (one: Found, at: number): Span["message"] => {
    const sent = messages.filter(
      (step) => !used.has(step) && step.inputAt !== null && step.inputAt <= at,
    )
    const call =
      sent.findLast((step) => {
        const to = textOf(step, "to")
        return (
          to !== "" &&
          (to === textOf(one.root, "name") ||
            (one.root.output ?? "").includes(to))
        )
      }) ?? sent.at(-1)
    if (call === undefined) return null
    used.add(call)
    return messageOf(call)
  }
  const note = (one: Found, at: number) => {
    const last = one.spans.at(-1)
    const works = one.called || one.listed
    if (works && (last === undefined || last.to !== null)) {
      const message =
        one.root.toolName === MESSAGE_TOOL && last === undefined
          ? messageOf(one.root)
          : last === undefined
            ? null
            : messageAt(one, at)
      one.spans.push({ from: at, to: null, message })
    } else if (!works && last?.to === null) {
      last.to = at
    }
  }
  // The list of the background does not say why a subagent failed. The end
  // of its task does. The title is no key: two subagents can share it.
  const reasons = new Map<string, string>()
  let time = 0
  for (const { event, at } of entries) {
    time = at ?? time
    if (event.type === "tool.input" || event.type === "tool.start") {
      const one = found.find(({ root }) => root.step === stepOf(event))
      if (one === undefined || one.spans.length > 0) continue
      one.called = true
      note(one, time)
    } else if (event.type === "step.end") {
      const one = found.find(({ root }) => root.step === stepOf(event))
      if (one === undefined) continue
      one.called = false
      if (!one.listed) {
        one.end = didFail(one.root)
          ? "failed"
          : one.root.status === "stopped"
            ? "ended"
            : "done"
      }
      note(one, time)
    } else if ((event.type as string) === "task.ended") {
      const { data } = taskEndedEventSchema.safeParse(event)
      if (data?.kind === "agent") {
        reasons.set(
          data.task,
          data.status === "failed" ? reasonOf(data.output) : "",
        )
      }
    } else if (event.type === "background.agents") {
      const { data } = backgroundAgentsEventSchema.safeParse(event)
      if (data?.ids === undefined) continue
      for (const one of found) {
        const listed = data.ids.includes(one.root.toolUseId ?? "")
        if (one.listed && !listed) {
          one.end =
            data.end === "error"
              ? "failed"
              : data.end === "stopped"
                ? "ended"
                : "done"
        }
        if (listed && !one.listed) one.listings += 1
        one.listed = listed
        note(one, time)
      }
    }
  }
  for (const one of found) {
    for (const [task, reason] of reasons) {
      if (startedTask(one.root, task)) one.reason = reason
    }
    // A call that could not start one has no task, also in the background.
    if (one.reason === "" && didFail(one.root)) {
      one.reason = reasonOf(one.root.output)
    }
  }
  return found
}

/** The waits of one call for the owner. */
function waitsOf(entries: readonly ThreadEntry[], toolUseId: string | null) {
  const waits: { from: number; to: number | null }[] = []
  const open = new Map<unknown, { from: number; to: number | null }>()
  for (const { event, at } of entries) {
    if (at === null) continue
    const { id, toolUseId: call } = event as Record<string, unknown>
    if (event.type === "approval" && call === toolUseId) {
      const wait = { from: at, to: null }
      open.set(id, wait)
      waits.push(wait)
    } else if (event.type === "approval.update") {
      const wait = open.get(id)
      if (wait !== undefined && wait.to === null) wait.to = at
    }
  }
  return waits
}

/** The end of a call, or null while it runs. */
function endOf(step: StreamStep): number | null {
  if (step.status === "running") return null
  return step.startedAt !== null && step.durationMs !== null
    ? step.startedAt + step.durationMs
    : step.resultAt
}

function lineOf(
  one: Found,
  under: readonly StreamStep[],
  input: SubagentsInput,
): Pick<ThreadSubagent, "line" | "still"> {
  const { now, wordsOf, pending, entries } = input
  const span = one.spans.at(-1)
  const calls = under.filter((step) => step.kind === "tool")
  const plain = (
    kind: SubagentLine["kind"],
    verb: string,
    argument: string,
    key: string = kind,
  ): SubagentLine => ({ key, kind, verb, argument, ms: null })
  if (span !== undefined && span.to !== null) {
    if (one.end === "done") {
      const count = `${calls.length} ${calls.length === 1 ? "call" : "calls"}`
      return { line: plain("done", "Done", `· ${count}`), still: null }
    }
    const reason = one.reason === "" ? "" : `· ${one.reason}`
    return {
      line:
        one.end === "failed"
          ? plain("failed", "Failed", reason)
          : plain("ended", "Stopped", ""),
      still: null,
    }
  }
  const open = calls.filter(
    (step) => step.status === "running" && step.input !== null,
  )
  const asks = open.find(
    ({ toolUseId }) => toolUseId !== null && pending.has(toolUseId),
  )
  if (asks !== undefined) {
    const { verb, argument } = wordsOf(asks)
    const from = waitsOf(entries, asks.toolUseId).at(-1)?.from ?? now
    return {
      line: {
        key: `waits:${asks.step}`,
        kind: "waits",
        verb: "Wants to run",
        argument: verb === "Run" ? argument : `${verb} ${argument}`.trim(),
        ms: Math.max(0, now - from),
      },
      still: null,
    }
  }
  // As in the row of the main agent: a call that began comes before a newer
  // one that waits for its turn.
  const call = open.findLast((s) => s.beganAt !== undefined) ?? open.at(-1)
  if (call !== undefined) {
    const from = call.beganAt ?? call.openedAt ?? now
    const { verb, argument } = wordsOf(call)
    return {
      line: {
        key: `step:${call.step}`,
        kind: "call",
        verb,
        argument,
        ms: activeMs(from, now, waitsOf(entries, call.toolUseId)),
      },
      still: null,
    }
  }
  const from = span?.from ?? now
  let last: { step: StreamStep; at: number } | null = null
  for (const step of calls) {
    const at = endOf(step)
    if (at === null || at < from || step.input === null) continue
    if (last === null || at >= last.at) last = { step, at }
  }
  const since = Math.max(0, now - (last?.at ?? from))
  const line: SubagentLine = {
    ...plain("thinking", "Thinking", ""),
    ms: since,
  }
  const stays = (words: SubagentLine, forMs: number) => ({
    line,
    still: forMs > 0 ? { line: words, forMs } : null,
  })
  if (last !== null) {
    const { verb, argument } = wordsOf(last.step)
    return stays(
      plain("call", verb, argument, `step:${last.step.step}`),
      CALL_STAYS_MS - since,
    )
  }
  const message = span?.message ?? null
  if (message === null) return { line, still: null }
  return stays(
    plain(
      "message",
      "New message",
      message.text === "" ? "" : `· ${message.text}`,
      `message:${message.step}`,
    ),
    MESSAGE_STAYS_MS - since,
  )
}

/**
 * The subagents of a turn that runs, in the order of their start, and the
 * steps that their rows show, which the row of the main agent leaves out.
 */
export function threadSubagents(input: SubagentsInput): {
  subagents: ThreadSubagent[]
  shown: ReadonlySet<StreamStep>
  /** The main agent waits for a call that started one. */
  waited: boolean
  /** Whether a task of the background is one of these subagents. */
  hasTask: (task: string) => boolean
} {
  const roots = rootsOf(input)
  const under = stepsUnder(roots, input.steps)
  const shown = new Set<StreamStep>(roots)
  const work = workOf(roots, input)
  const subagents = work.flatMap((one) => {
    const { root, spans } = one
    const id = root.toolUseId
    if (id === null) return []
    const own = under.get(id) ?? []
    for (const step of own) shown.add(step)
    return [
      {
        id,
        title:
          root.toolName === MESSAGE_TOOL
            ? (input.titleOf(textOf(root, "to")) ??
              firstLine(textOf(root, "summary") || textOf(root, "message")))
            : firstLine(textOf(root, "description")) ||
              input.wordsOf(root).argument ||
              "Subagent",
        ms: spans.reduce(
          (sum, { from, to }) => sum + Math.max(0, (to ?? input.now) - from),
          0,
        ),
        ...lineOf(one, own, input),
        endLines: one.listings,
      },
    ]
  })
  return {
    subagents,
    shown,
    // One in the background is in the list before its call runs.
    waited: work.some(({ called, listed }) => called && !listed),
    hasTask: (task) => roots.some((root) => startedTask(root, task)),
  }
}
