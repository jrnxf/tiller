// The map of ACP session updates to the events of a turn (more drivers
// spec, section 5.4). It skips a kind that it does not know, with one log
// line per kind (rule 4).
//
// A text or a thought streams as deltas. Its step ends, with the whole text,
// when the next kind of update comes, or at the end of the turn.
import { isDeepStrictEqual } from "node:util"

import { writable } from "../../thread/cut"
import { contentSays, inputSays, locationsSay } from "./details"

import type {
  ContentBlock,
  PlanEntry,
  SessionUpdate,
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk"
import type {
  DeltaEvent,
  JsonObject,
  PlanEvent,
  StoredEventBody,
  TokenCounts,
  ToolOutputEvent,
} from "@jrnxf/tiller/chat/protocol"

export type MapOut =
  | { kind: "event"; event: StoredEventBody }
  | { kind: "live"; delta: DeltaEvent }

type ModelStep = {
  step: number
  kind: "text" | "thinking"
  text: string
  startedAt: number
}

/** All that the agent said so far of one call. */
export type SaidCall = {
  call: ToolCallUpdate
  /** What the SDK could not read of the call, and dropped. */
  lost: Lost
}

/** The lists of a call that the SDK reads item by item. */
const LISTS = ["content", "locations"] as const
type List = (typeof LISTS)[number]
/** The fields of a call that the SDK drops alone when it cannot read them. */
const FIELDS = ["title", "kind", "name"] as const
export type Lost = Record<List, number> & {
  fields: readonly (typeof FIELDS)[number][]
}
export const NOTHING_LOST: Lost = { content: 0, locations: 0, fields: [] }

/** All the parts of a call that the card cannot show. */
export const lostParts = ({ content, locations, fields }: Lost) =>
  content + locations + fields.length

type ToolStep = {
  step: number
  toolUseId: string
  toolName: string
  startedAt: number
  /** The fields of the call so far: an update holds only what changed. */
  said: SaidCall
  /** The name and the input that went out last, or null before the first. */
  sent: ToolView | null
  /** How many went out. */
  inputs: number
  /** The text of the content of the call so far. */
  output: string
  /** The text of the content that went out live. */
  live: string
}

// OpenCode sends the last 30,000 characters of a longer output, with this in
// front, so its content moves with each update.
const tailMark = "...\n\n"

// An agent that keeps only the end of an output keeps more than this, so a
// shorter content that changed is whole: a progress bar wrote its line again.
const wholeMax = 4096

/**
 * The live output that takes a client from the content `before` to the
 * content `now`, or null when nothing changed. ACP sends the whole content
 * of a call each time: a content that only grew adds its end, and another
 * one replaces what the client has.
 */
function liveOf(
  before: string,
  now: string,
): Pick<ToolOutputEvent, "text" | "cut" | "replace"> | null {
  if (now === "" || now === before) return null
  if (now.startsWith(tailMark) && now.length > wholeMax) {
    return { text: now.slice(tailMark.length), cut: true }
  }
  if (now.startsWith(before)) return { text: now.slice(before.length) }
  return now.length > wholeMax
    ? { text: now, cut: true }
    : { text: now, replace: true }
}

/** The name and the input of a tool step. */
export type ToolView = { name: string; input: JsonObject }

export const noTokens = (): TokenCounts => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
})

// The names that the clients know, by the ACP kind. A kind with no name
// here takes the title of the call.
const kindNames: Partial<Record<ToolKind, string>> = {
  read: "Read",
  edit: "Edit",
  execute: "Bash",
  search: "Grep",
  fetch: "WebFetch",
  think: "Think",
  delete: "Delete",
  move: "Move",
  switch_mode: "SwitchMode",
}

const planStates: Record<string, PlanEvent["items"][number]["state"]> = {
  pending: "pending",
  in_progress: "in_progress",
  completed: "completed",
  cancelled: "cancelled",
}

// Kinds that need no event and no log line: the message of the user is the
// entry of the queue, and the command list has no place in the protocol.
const silent = new Set(["user_message_chunk", "available_commands_update"])

function planOf(entries: readonly PlanEntry[]): PlanEvent {
  return {
    type: "plan",
    items: entries.map((entry) => ({
      text: entry.content,
      state: planStates[entry.status] ?? "pending",
    })),
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function textOf(block: ContentBlock | undefined): string {
  if (block === undefined) return ""
  if (block.type === "text") return block.text
  if (block.type === "resource_link") return block.uri
  return `[${block.type}]`
}

function contentText(content: readonly ToolCallContent[]): string {
  return content
    .map((one) => {
      if (one.type === "content") return textOf(one.content)
      if (one.type === "diff") return `edit ${one.path}`
      return `[${one.type}]`
    })
    .filter((one) => one !== "")
    .join("\n")
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  // A very deep value makes `JSON.stringify` throw, and the step never ends.
  return writable(value)
    ? JSON.stringify(value)
    : "The output nests too deep to show."
}

/** The key of `_meta` where `countParts` leaves the count of a list. */
const countKey = (list: List) => `tiller/${list}`

/** The key of `_meta` where `countParts` leaves the names of the fields. */
const GIVEN = "tiller/given"

/**
 * The fields that the card shows of an item or of its block, by the type. The
 * SDK drops each one alone.
 */
const ITEM_FIELDS = new Map<unknown, readonly string[]>([
  ["diff", ["oldText"]],
  ["resource_link", ["title", "description"]],
])

/** Leaves the names of the fields that the agent gave in `_meta`. */
function markGiven(one: JsonObject, fields: readonly string[]) {
  const given = fields.filter(
    (field) => one[field] !== undefined && one[field] !== null,
  )
  // A mark of the agent goes away too.
  if (given.length === 0 && !isObject(one._meta)) return
  one._meta = { ...(isObject(one._meta) ? one._meta : {}), [GIVEN]: given }
}

/** The fields that the agent gave and that the SDK dropped. */
function droppedOf(one: object): string[] {
  const fields = one as Record<string, unknown>
  const given = isObject(fields._meta) ? fields._meta[GIVEN] : null
  return Array.isArray(given)
    ? given.filter(
        (field): field is string =>
          typeof field === "string" && fields[field] === undefined,
      )
    : []
}

/**
 * Counts the parts of a tool call in a message of the agent, before the SDK
 * reads it. The SDK drops an item or a field that it cannot read with no
 * sign, and an approval card must say that a part of the call is missing.
 */
export function countParts(message: unknown) {
  if (!isObject(message) || !isObject(message.params)) return
  // The SDK reads one of the two, by the method. An agent can send both.
  for (const call of [message.params.toolCall, message.params.update]) {
    if (!isObject(call)) continue
    markGiven(call, FIELDS)
    // The SDK drops a whole new call with no title that it can read. An update
    // needs no title, and the map reads both in the same way.
    if (call.sessionUpdate === "tool_call" && typeof call.title !== "string") {
      call.sessionUpdate = "tool_call_update"
    }
    for (const list of LISTS) {
      const items = call[list]
      if (items === undefined || items === null) continue
      call._meta = {
        ...(isObject(call._meta) ? call._meta : {}),
        [countKey(list)]: Array.isArray(items) ? items.length : 1,
      }
    }
    if (!Array.isArray(call.content)) continue
    for (const item of call.content) {
      if (!isObject(item)) continue
      for (const one of [item, item.content]) {
        if (isObject(one)) markGiven(one, ITEM_FIELDS.get(one.type) ?? [])
      }
    }
  }
}

/** The parts that the SDK dropped, or null for an update with no such list. */
function lostOf(call: ToolCall | ToolCallUpdate, list: List): number | null {
  const count = call._meta?.[countKey(list)]
  if (typeof count !== "number") return null
  const items = call[list] ?? []
  let lost = Math.max(count - items.length, 0)
  for (const item of items) {
    lost += droppedOf(item).length
    if ("content" in item) lost += droppedOf(item.content).length
  }
  return lost
}

/** The raw output of a call with no content, as text. */
function rawText(raw: unknown): string {
  // A command of OpenCode that printed nothing says so in here. Its JSON is
  // not what the command printed.
  return isObject(raw) && raw.output === "" ? "" : stringify(raw)
}

/**
 * The name and the input of a call, from its ACP kind and title. The input
 * keeps the raw input of the agent, and adds the field that the client reads
 * for the name: the command of a shell, the path of a file call.
 */
export function toolView(call: ToolCall | ToolCallUpdate): ToolView {
  const kind = call.kind ?? "other"
  const title = call.title ?? ""
  const name = kindNames[kind] ?? (call.name || title || "Tool")
  const raw = isObject(call.rawInput) ? call.rawInput : {}
  const input: JsonObject = { ...raw }
  if (title !== "") input.title = title
  const path = call.locations?.[0]?.path
  if (kind === "execute" && typeof input.command !== "string") {
    input.command = title
  }
  if (
    (kind === "read" || kind === "edit" || kind === "delete") &&
    typeof input.file_path !== "string" &&
    path !== undefined
  ) {
    input.file_path = path
  }
  return { name, input }
}

/**
 * The exit code of a command that failed, or null. OpenCode calls each
 * command that ran "completed", and gives its code in the metadata.
 */
function exitOf({ kind, rawOutput }: ToolCallUpdate): number | null {
  const metadata = isObject(rawOutput) ? rawOutput.metadata : null
  const code = isObject(metadata) ? metadata.exit : null
  return kind === "execute" && typeof code === "number" && code !== 0
    ? code
    : null
}

/**
 * The most inputs of a step while its call goes on. An agent that streams an
 * input would else fill the thread with it. The last one always goes out.
 */
const INPUTS_MAX = 10

/**
 * True when the step shows this input already. A new title alone is none, as
 * agents name a call again and again, but it counts when it is all there is.
 */
function sameView(one: ToolView, other: ToolView): boolean {
  const facts = ({ name, input }: ToolView) => {
    const { title, ...rest } = input
    if (Object.keys(rest).length === 0) return [name, title]
    // With no better name, the title is the name.
    return [name === title ? null : name, rest]
  }
  return isDeepStrictEqual(facts(one), facts(other))
}

/** What the agent said of a call before its first message. */
const saidNothing = ({ toolCallId }: { toolCallId: string }): SaidCall => ({
  call: { toolCallId },
  lost: NOTHING_LOST,
})

/**
 * What the agent said of a call, with one more message about it: an update
 * holds only what changed. A raw input, a content or a location that says
 * nothing takes nothing away, so the details of an earlier update stay.
 */
export function saidMore(
  known: SaidCall,
  next: ToolCall | ToolCallUpdate,
): SaidCall {
  const given = new Map(
    Object.entries(next).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  )
  const title = next.title ?? known.call.title ?? ""
  if (
    !inputSays(next.rawInput, title) &&
    inputSays(known.call.rawInput, title)
  ) {
    given.delete("rawInput")
  }
  const says = {
    content: (call: ToolCall | ToolCallUpdate) =>
      contentSays(call.content, title),
    locations: (call: ToolCall | ToolCallUpdate) =>
      locationsSay(call.locations),
  }
  const lost = { ...known.lost }
  for (const list of LISTS) {
    const gone = lostOf(next, list)
    if (says[list](next) || (gone ?? 0) > 0) lost[list] = gone ?? 0
    else if (says[list](known.call) || lost[list] > 0) given.delete(list)
  }
  const dropped = droppedOf(next)
  // The next value that the SDK can read takes the place of a lost one.
  lost.fields = FIELDS.filter(
    (field) =>
      dropped.includes(field) ||
      (known.lost.fields.includes(field) && !given.has(field)),
  )
  return {
    call: { ...known.call, ...Object.fromEntries(given) } as ToolCallUpdate,
    lost,
  }
}

/**
 * True when a call says no more than its title: no input, no content and no
 * location that holds a value. A kind or a name alone is no detail. A part
 * that the SDK dropped is one: the card says that it is missing.
 */
export function onlyTitle({ call, lost }: SaidCall): boolean {
  const title = call.title ?? ""
  return (
    lost.content + lost.locations === 0 &&
    !inputSays(call.rawInput, title) &&
    !contentSays(call.content, title) &&
    !locationsSay(call.locations)
  )
}

/** The fields of a call that say what it does. The status is none of them. */
const detailsOf = ({ call, lost }: SaidCall) => [
  call.title,
  call.kind,
  call.name,
  call.rawInput,
  call.content,
  call.locations,
  lost,
]

/**
 * True when both say that the call does the same. An input that is too deep
 * to compare counts as a change: its card is refused.
 */
export function sameCall(one: SaidCall, other: SaidCall): boolean {
  const details = [detailsOf(one), detailsOf(other)]
  return (
    details.every((input) => writable({ input })) &&
    isDeepStrictEqual(details[0], details[1])
  )
}

export function makeAcpMap(options: {
  now: () => number
  /** The number of the first step. Steps count across the turns. */
  nextStep: number
  log: (line: string) => void
}) {
  const { now, log } = options
  let nextStep = options.nextStep
  let model: ModelStep | null = null
  const tools = new Map<string, ToolStep>()
  let lastModelStep: number | null = null
  let text: string | null = null
  const skipped = new Set<string>()

  function skip(kind: string) {
    if (skipped.has(kind)) return
    skipped.add(kind)
    log(`runner: skipped ACP ${kind}`)
  }

  // Ends the text or the thought that streams, with its whole text.
  function flush(status: "done" | "stopped" | "error" = "done"): MapOut[] {
    const open = model
    if (open === null) return []
    model = null
    if (open.kind === "text") text = open.text
    return [
      {
        kind: "event",
        event: {
          type: "step.end",
          step: open.step,
          kind: open.kind,
          status,
          durationMs: Math.max(0, now() - open.startedAt),
          ...(open.text === "" ? {} : { text: open.text }),
        },
      },
    ]
  }

  function chunk(kind: "text" | "thinking", block: ContentBlock): MapOut[] {
    const part = block.type === "text" ? block.text : ""
    const out: MapOut[] = []
    if (model?.kind !== kind) {
      out.push(...flush())
      const step = nextStep++
      model = { step, kind, text: "", startedAt: now() }
      lastModelStep = step
      out.push({ kind: "event", event: { type: "step.start", step, kind } })
    }
    const open = model
    if (open === null || part === "") return out
    open.text += part
    out.push({
      kind: "live",
      delta: {
        type: kind === "text" ? "text.delta" : "thinking.delta",
        step: open.step,
        text: part,
        stored: false,
      },
    })
    return out
  }

  // The input of a call goes out when the agent has given it: some agents
  // (OpenCode 1.18) start a call with no input, or a command with only its
  // folder, and fill it in an update. It goes out again only when it changed,
  // because each one restarts the call time of the step.
  function sendInput(tool: ToolStep, force: boolean): MapOut[] {
    if (tool.inputs >= INPUTS_MAX && !force) return []
    const { call } = tool.said
    const raw = isObject(call.rawInput) ? call.rawInput : {}
    const given =
      (call.kind === "execute"
        ? raw.command !== undefined
        : Object.keys(raw).length > 0) ||
      call.status === "in_progress" ||
      call.status === "completed" ||
      call.status === "failed"
    if (!given && !force) return []
    // The kind can come with the input, and the name comes from the kind.
    const { name, input: whole } = toolView(call)
    // The store cannot write a very deep input: the step keeps the rest.
    const input = writable({ input: whole })
      ? whole
      : toolView({ ...call, rawInput: undefined }).input
    const view = { name, input }
    if (tool.sent !== null && sameView(tool.sent, view)) return []
    tool.sent = view
    tool.inputs += 1
    tool.toolName = name
    return [
      {
        kind: "event",
        event: {
          type: "tool.input",
          step: tool.step,
          toolName: tool.toolName,
          toolUseId: tool.toolUseId,
          input,
        },
      },
    ]
  }

  function beginTool(call: ToolCall | ToolCallUpdate): MapOut[] {
    const out = flush()
    const known = tools.get(call.toolCallId)
    if (known !== undefined) {
      known.said = saidMore(known.said, call)
      return out
    }
    const { name } = toolView(call)
    const step = nextStep++
    tools.set(call.toolCallId, {
      step,
      toolUseId: call.toolCallId,
      toolName: name,
      startedAt: now(),
      said: saidMore(saidNothing(call), call),
      sent: null,
      inputs: 0,
      output: "",
      live: "",
    })
    out.push({
      kind: "event",
      event: {
        type: "step.start",
        step,
        kind: "tool",
        toolName: name,
        toolUseId: call.toolCallId,
      },
    })
    return out
  }

  function updateTool(call: ToolCall | ToolCallUpdate): MapOut[] {
    const out = beginTool(call)
    const tool = tools.get(call.toolCallId)
    if (tool === undefined) return out
    const status = tool.said.call.status
    const ends = status === "completed" || status === "failed"
    out.push(...sendInput(tool, ends))
    const content = call.content ? contentText(call.content) : ""
    if (content !== "") tool.output = content
    // The result of the call holds the last content.
    const live = ends ? null : liveOf(tool.live, content)
    if (live !== null) {
      tool.live = content
      out.push({
        kind: "live",
        delta: {
          type: "tool.output",
          step: tool.step,
          toolUseId: tool.toolUseId,
          ...live,
          stored: false,
        },
      })
    }
    if (!ends) return out
    tools.delete(call.toolCallId)
    const code = exitOf(tool.said.call)
    const isError = status === "failed" || code !== null
    const output = tool.output || rawText(call.rawOutput)
    out.push(
      {
        kind: "event",
        event: {
          type: "tool.result",
          step: tool.step,
          toolUseId: tool.toolUseId,
          isError,
          // The last line says how the command ended, as Claude Code writes
          // it, so its terminal shows the exit code.
          output:
            code === null
              ? output
              : `${output.replace(/\n$/, "")}\nExit code ${code}`,
        },
      },
      {
        kind: "event",
        event: {
          type: "step.end",
          step: tool.step,
          kind: "tool",
          status: isError ? "error" : "done",
          durationMs: Math.max(0, now() - tool.startedAt),
        },
      },
    )
    return out
  }

  return {
    /** The events of one update of the turn that runs. */
    update(update: SessionUpdate): MapOut[] {
      switch (update.sessionUpdate) {
        case "agent_message_chunk":
          return chunk("text", update.content)
        case "agent_thought_chunk":
          return chunk("thinking", update.content)
        case "tool_call":
        case "tool_call_update":
          return updateTool(update)
        case "plan":
          // Each update holds the whole plan, so one event replaces the last.
          return [...flush(), { kind: "event", event: planOf(update.entries) }]
        case "plan_update": {
          // It replaces the whole plan too. A plan in markdown is the note.
          const { plan } = update
          const event =
            plan.type === "items"
              ? planOf(plan.entries)
              : { ...planOf([]), note: plan.content }
          return [...flush(), { kind: "event", event }]
        }
        // The driver keeps the mode and the model that the agent holds.
        case "current_mode_update":
        case "config_option_update":
          return []
        default:
          if (!silent.has(update.sessionUpdate)) skip(update.sessionUpdate)
          return []
      }
    },
    /**
     * The step of a call that asks for permission, starting it when the agent
     * named it first here. `said` is all that the agent said of the call so
     * far, in the order that it came, and the step keeps it.
     */
    ask(said: SaidCall): { step: number | null; out: MapOut[] } {
      const out = beginTool(said.call)
      const tool = tools.get(said.call.toolCallId)
      if (tool === undefined) return { step: null, out }
      tool.said = said
      out.push(...sendInput(tool, true))
      return { step: tool.step, out }
    },
    /** What the agent said so far of a call, with this request. No step. */
    said(call: ToolCallUpdate): SaidCall {
      return saidMore(
        tools.get(call.toolCallId)?.said ?? saidNothing(call),
        call,
      )
    },
    /**
     * The new input of a call that changed while it asked for permission, so
     * its step shows the call that the owner answers. An approval holds the
     * call, so its time does not restart.
     */
    askAgain(id: string): MapOut[] {
      const tool = tools.get(id)
      if (tool === undefined) return []
      return sendInput(tool, true)
    },
    /**
     * A line for the owner, as a tool step that failed: the runner
     * answered a request of the agent by itself. The same shape as the line
     * of the Codex driver.
     * The page shows it as a line in view, by its id (`isRunnerLineId`).
     */
    notice(toolName: string, toolUseId: string, text: string): MapOut[] {
      const out = flush()
      const step = nextStep++
      const events: StoredEventBody[] = [
        { type: "step.start", step, kind: "tool", toolName, toolUseId },
        { type: "tool.input", step, toolName, toolUseId, input: {} },
        { type: "tool.result", step, toolUseId, isError: true, output: text },
        {
          type: "step.end",
          step,
          kind: "tool",
          status: "error",
          durationMs: 0,
        },
      ]
      return [
        ...out,
        ...events.map((event) => ({ kind: "event" as const, event })),
      ]
    },
    /** The usage of a turn, on the last model step. */
    usage(counts: TokenCounts): MapOut[] {
      if (lastModelStep === null) return []
      return [
        {
          kind: "event",
          event: { type: "step.usage", step: lastModelStep, ...counts },
        },
      ]
    },
    /** Ends each step that is still open, at the end of the turn. */
    close(status: "done" | "stopped" | "error"): MapOut[] {
      const out = flush(status)
      const toolStatus = status === "done" ? "dropped" : status
      for (const tool of tools.values()) {
        // A call that never got its input shows what the agent gave.
        out.push(...sendInput(tool, true))
        out.push({
          kind: "event",
          event: {
            type: "step.end",
            step: tool.step,
            kind: "tool",
            status: toolStatus,
            durationMs: Math.max(0, now() - tool.startedAt),
          },
        })
      }
      tools.clear()
      return out
    },
    /** Starts the count of a new turn. */
    reset() {
      model = null
      tools.clear()
      lastModelStep = null
      text = null
    },
    text: () => text,
    nextStep: () => nextStep,
  }
}
