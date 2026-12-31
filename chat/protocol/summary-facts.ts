// The facts of the log that a summary carries (spec 5.17): the latest
// event, the last result, the last card answer, the limit and the spend.
// One fold, so the runner, the saved copy and the screens of the app give the
// same values.
import { bareAskOf } from "./ask-words"
import {
  classifyCall,
  COMMAND_MAX,
  commandOf,
  stripCd,
  toolArgument,
} from "./call-class"
import { cutEndOf, isCutWork } from "./cut-time"
import {
  emptyTurnEnds,
  foldTurnEvent,
  EMPTY_TURN_FOLD,
  lastTurnEnd,
  noteTurnEntry,
  type ThreadTurnEnds,
  type TurnFold,
} from "./failed-turn"
import { EXIT_PLAN_TOOL } from "./plan-mode"
import {
  EMPTY_QUIET_FOLD,
  endsSilently,
  quietTurn,
  foldQuiet,
  isCopied,
  type QuietFold,
} from "./quiet-run"
import {
  LATEST_TEXT_MAX,
  SUBAGENT_TITLE_MAX,
  SUBAGENTS_MAX,
  type CardAnswer,
  type Entry,
  type LastResult,
  type LatestEvent,
  type LimitStop,
  type Subagent,
  type ThreadSpent,
  type ThreadSubagents,
} from "./thread"
import { CODE_SPAN, codeText, firstLine, LINE_MARK, plainTitle } from "./title"

import type {
  ApprovalEvent,
  ApprovalUpdateEvent,
  BackgroundAgentsEvent,
  CostEvent,
  JsonObject,
  QuestionEvent,
  QuestionUpdateEvent,
  ResultEvent,
  RunCancelEvent,
  StepEndEvent,
  StepStartEvent,
  ToolInputEvent,
  ToolResultEvent,
  ToolStartEvent,
} from "./events"
import type { ThreadStartEvent } from "./schema"
import type { UserMessageEvent } from "./session"

/** The facts of the log. Null: the log holds none. */
export type SummaryFacts = {
  latestEvent: LatestEvent | null
  lastResult: LastResult | null
  lastCardAnswer: CardAnswer | null
  limit: LimitStop | null
  spent: ThreadSpent
  subagents: ThreadSubagents | null
}

export const NO_SPENT: ThreadSpent = Object.freeze({ usd: null, steps: 0 })

export const NO_SUMMARY_FACTS: SummaryFacts = Object.freeze({
  latestEvent: null,
  lastResult: null,
  lastCardAnswer: null,
  limit: null,
  spent: NO_SPENT,
  subagents: null,
})

/**
 * What the fold keeps to count the spend. A step counts as the fold of a
 * turn shows it (`threadTurns` of chat/client): each call of the agent but
 * the call of a question card, and each thinking step with text. A text is
 * the answer or a note, so it does not count, and neither does a step of a
 * subagent.
 */
type SpentFold = {
  usd: number | null
  /** The thinking steps of the agent that have not ended yet, by step. */
  thinking: Set<number>
  /** The count of the calls of the agent, by tool call id. */
  calls: Map<string, number>
  /** The tool call ids of the question cards. */
  questions: Set<string>
  steps: number
}

/**
 * What the fold keeps of the subagents (thread family spec 5.1). A subagent
 * is an Agent call of the main model: a step of a subagent makes none.
 */
type SubagentFold = {
  /** Each Agent call of the log, so a call that starts again counts once. */
  seen: Set<string>
  /** The Agent calls that have not ended: the turn of each one. */
  open: Map<string, string | undefined>
  /** The Agent call of each open step. */
  steps: Map<number, string>
  /** The calls whose subagent runs on after the step of the call ends. */
  background: Set<string>
}

/** What a fold keeps of a turn beside its `TurnFold`. */
type TurnMore = {
  /** The `at` of the newest `result` of the turn. */
  resultAt: number | null
  /** The cause of the last `run.cancel` of the turn. */
  cause?: string
  /** The `at` of its last work, before any restart that cut it. */
  lastWork?: number
  /** When its work ended, when a restart cut it. */
  cutAt?: number | null
}

/** The events since the last `result`, for a `result` outside a turn. */
type Segment = { fold: TurnFold; more: TurnMore }

/**
 * The latest event of an approval card or a question card, the words of an
 * approval card for its answer, and the turn of the card.
 */
type Ask = {
  latest: LatestEvent
  asked: string | null
  turn: string | undefined
}

/** A call that has not ended. `began`: its `tool.start` came. */
type OpenCall = { latest: LatestEvent; began: boolean }

/** The state of the fold of one log. `summaryFacts` changes it in place. */
export type SummaryFold = {
  facts: SummaryFacts
  /** The folder of the place of the thread, as its step lines read it. */
  folder: string | null
  ends: ThreadTurnEnds
  more: Map<string, TurnMore>
  /** The turn that started last, and the last event that it gave itself. */
  newest: { turn: string; latest: LatestEvent | null } | null
  /** The tool of each card of the log, by the id of the card. */
  tools: Map<string, string>
  /** Each approval card and question card with no answer yet, by its id. */
  asks: Map<string, Ask>
  /** Each call of the turn that has not ended, by its step. */
  calls: Map<number, OpenCall>
  /** The events after the last `result`, in any turn or none. */
  segment: Segment
  /**
   * The end of the last `result` when it has no turn: the events from the
   * `result` before it to it. Null when the last `result` has a turn.
   */
  looseEnd: Segment | null
  /**
   * The last text step after the last `result`: the reply of the agent so
   * far. A `result` with the status `success` shows it in place of itself.
   */
  reply: { turn: string | undefined; event: LatestEvent } | null
  spent: SpentFold
  subagents: SubagentFold
  /** The run of a quiet automation (automations spec 5.7). */
  quiet: QuietFold
  /** The thread before the last card turn (`QuietRun.card`). */
  beforeCard: BeforeCard | null
}

type BeforeCard = ReturnType<typeof beforeCard>

export function emptySummaryFold(): SummaryFold {
  return {
    spent: emptySpentFold(),
    subagents: {
      seen: new Set(),
      open: new Map(),
      steps: new Map(),
      background: new Set(),
    },
    facts: NO_SUMMARY_FACTS,
    folder: null,
    ends: emptyTurnEnds(),
    more: new Map(),
    newest: null,
    tools: new Map(),
    asks: new Map(),
    calls: new Map(),
    segment: { fold: EMPTY_TURN_FOLD, more: { resultAt: null } },
    looseEnd: null,
    reply: null,
    quiet: EMPTY_QUIET_FOLD,
    beforeCard: null,
  }
}

// --- One line ----------------------------------------------------------------

/**
 * The first line of a text, cut to `max` code units with `…` when it is
 * longer. The cut falls between two characters, never inside a pair of
 * surrogates. Leading blank lines and spaces do not count.
 */
export function oneLine(text: string, max = LATEST_TEXT_MAX): string {
  return cutLine(firstLineOf(text), max)
}

/** The first line of a text. Leading blank lines and spaces do not count. */
function firstLineOf(text: string): string {
  return (text.trimStart().split(/\r\n|\r|\n/, 1)[0] ?? "").trimEnd()
}

/** A line cut to `max` code units, with `…`, between two characters. */
function cutLine(line: string, max: number): string {
  return line.length <= max ? line : `${headOf(line, max - 1)}…`
}

/** The first `max` code units of a line, cut between two characters. */
function headOf(line: string, max: number): string {
  if (line.length <= max) return line
  const last = line.charCodeAt(max - 1)
  return line.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

// --- Plain text --------------------------------------------------------------

/** The place of a code span while the marks around it go. */
const HELD_SPAN = /\uE000(\d+)\uE001/g

/**
 * A link or an image: `[text](url)`. The text may hold one level of
 * brackets, and the url one level of parentheses, with an optional title.
 */
const LINK =
  /!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g

/** Bold and italic at once: `***text***`. */
const STRONG_EMPHASIS = /\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g

/** Bold with stars: `**text**`, with no space inside the marks. */
const STRONG = /\*\*(?=\S)(.+?)(?<=\S)\*\*/g

/**
 * Bold with underscores, at the edges of words: `__text__`. A name such as
 * `__init__` or `__init__.py` is no bold, so it keeps its marks.
 */
const UNDERSCORE_STRONG =
  /(?<=^|\s)__(?=\S)(.+?)(?<=\S)__(?=$|\s|[,;:!?)]|\.(?:\s|$))/g

/** A strike: `~~text~~`. */
const STRIKE = /~~(?=\S)(.+?)(?<=\S)~~/g

/** The fence that opens a code block: three or more backticks or tildes. */
const FENCE_OPEN = /^(`{3,}|~{3,})/

/** A fence alone on its line, which may close a code block. */
const FENCE_ALONE = /^(`{3,}|~{3,})\s*$/

/**
 * The longest line that `plainLine` reads. Its patterns take time in the
 * square of the length of the line, and the runner folds each entry at each
 * load, so a long line is cut first. The row shows 160 characters.
 */
const PLAIN_LINE_MAX = 2048

/**
 * A line without its inline markdown marks, as the message list of a chat
 * app shows a preview (spec 5.17): the mark of a heading, a list or a quote,
 * links, bold, strikes and code spans. The text of a code span stays as it
 * came, and a mark with no pair stays, so `2 ** 3` keeps its stars.
 */
export function plainLine(line: string): string {
  const spans: string[] = []
  const held = line
    // The two marks of a held span: text that holds them would read as one.
    .replace(/[\uE000\uE001]/g, "")
    .replace(LINE_MARK, "")
    .replace(CODE_SPAN, (_whole, _ticks: string, text: string) => {
      spans.push(codeText(text))
      return `\uE000${spans.length - 1}\uE001`
    })
  return held
    .replace(LINK, "$1")
    .replace(STRONG_EMPHASIS, "$1")
    .replace(STRONG, "$1")
    .replace(UNDERSCORE_STRONG, (whole, text: string) =>
      // One word in underscores is a name (`__init__`), not bold.
      /\s/.test(text) ? text : whole,
    )
    .replace(STRIKE, "$1")
    .replace(HELD_SPAN, (whole, at: string) => spans[Number(at)] ?? whole)
    .trim()
}

/**
 * The text of a latest event: the first line of words, plain, then cut.
 * A code block holds no words, so a text that opens with one shows the
 * first line after it. Null when the text has no line of words.
 */
function latestText(text: string): string | null {
  for (const line of linesOutsideCode(text)) {
    const head = headOf(line, PLAIN_LINE_MAX)
    const plain = plainLine(head)
    if (plain === "") continue
    // A line cut before `plainLine` has more text than it shows.
    return cutLine(head === line ? plain : `${plain}…`, LATEST_TEXT_MAX)
  }
  return null
}

/**
 * Each line of a text that is not blank and not in a code block, trimmed.
 * A code block with no closing fence runs to the end of the text, as in
 * CommonMark. It reads only as far as the caller takes.
 */
function* linesOutsideCode(text: string): Generator<string> {
  const breaks = /\r\n|\r|\n/g
  let fence: string | null = null
  let from = 0
  for (;;) {
    const found = breaks.exec(text)
    const line = text.slice(from, found?.index ?? text.length).trim()
    if (fence !== null) {
      const run = FENCE_ALONE.exec(line)?.[1] ?? ""
      if (run[0] === fence[0] && run.length >= fence.length) fence = null
    } else {
      const open = FENCE_OPEN.exec(line)?.[1]
      // A run of backticks with a backtick after it opens a code span.
      const span = open?.[0] === "`" && line.includes("`", open.length)
      if (open !== undefined && !span) fence = open
      else if (line !== "") yield line
    }
    if (found === null) return
    from = found.index + found[0].length
  }
}

// --- The argument of a tool --------------------------------------------------

/**
 * The fields of the input that the step line of a built-in tool of `claude`
 * shows, by tool: the command, the path, the pattern or the skill.
 */
export const STEP_ARGUMENT_KEYS: Readonly<Record<string, readonly string[]>> = {
  Bash: ["command"],
  Edit: ["file_path"],
  Write: ["file_path"],
  Read: ["file_path"],
  Grep: ["pattern"],
  Glob: ["pattern"],
  Skill: ["skill"],
  Agent: ["description", "subagent_type"],
}

/** A string field of an input, or null when it is empty or not a string. */
function field(input: JsonObject, key: string): string | null {
  const value = input[key]
  return typeof value === "string" && value !== "" ? value : null
}

/** The paths of a call that changes several files at once, as Codex has it. */
export function changedPaths(
  toolName: string | null,
  input: JsonObject | null,
): string[] {
  const changes = toolName === "MultiEdit" ? input?.["changes"] : undefined
  if (!Array.isArray(changes)) return []
  return changes.flatMap((change) => {
    const path =
      typeof change === "object" && change !== null && !Array.isArray(change)
        ? field(change, "path")
        : null
    return path === null ? [] : [path]
  })
}

/** "src/a.ts and 2 more", or "" for no path. */
export function pathWords([first = "", ...others]: readonly string[]): string {
  return others.length === 0 ? first : `${first} and ${others.length} more`
}

/**
 * The argument that the step line of a call names, before the app words it:
 * the subagent and the task of an Agent call, the files of a Codex change of
 * several files, the first line of a plan, the field of a built-in tool
 * (`STEP_ARGUMENT_KEYS`), else the first plain input value. The step lines and `latestEvent` both read it,
 * so a row names the argument of its step.
 */
export function stepArgument(
  toolName: string | null,
  input: JsonObject | null,
): string {
  if (input === null) return ""
  if (toolName === "Agent") {
    return [field(input, "subagent_type"), field(input, "description")]
      .filter((part) => part !== null)
      .join(" ")
  }
  // A plan is a Markdown text of many lines: its first line names it.
  const plan = toolName === EXIT_PLAN_TOOL ? field(input, "plan") : null
  if (plan !== null) return plainTitle(firstLine(plan)) ?? ""
  const keys =
    toolName !== null && Object.hasOwn(STEP_ARGUMENT_KEYS, toolName)
      ? STEP_ARGUMENT_KEYS[toolName]
      : undefined
  for (const key of keys ?? []) {
    const value = field(input, key)
    if (value !== null) return value
  }
  return pathWords(changedPaths(toolName, input)) || toolArgument(input)
}

/**
 * The values of a call in `latestEvent`. The app words them, and it has only
 * the first line of a command, so the class of a command comes from here.
 */
function callOf(
  toolName: string,
  input: JsonObject,
  folder: string | null,
): { tool: string; arg: string | null; does?: string } {
  const tool = oneLine(toolName)
  if (toolName !== "Bash") {
    const arg = oneLine(stepArgument(toolName, input))
    return { tool, arg: arg === "" ? null : arg }
  }
  const bare = bareAskOf(toolName, input)
  if (bare !== null) {
    return { tool, ...bare, arg: bare.arg === null ? null : oneLine(bare.arg) }
  }
  // The `cd` in front can be all of the first line, or most of the cut.
  const arg = oneLine(stripCd(commandOf(input).slice(0, COMMAND_MAX)))
  return {
    tool,
    arg: arg === "" ? null : arg,
    does: classifyCall({ toolName, input }, folder).kind,
  }
}

/** The tools whose `description` is the label that the agent gave the call. */
const LABELLED_TOOLS: ReadonlySet<string> = new Set(["Bash", "Agent", "Task"])

/** The words that the agent gave a call, on one line: "Run the full import". */
export function descriptionOf(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null
  const words = (input as { description?: unknown }).description
  return typeof words === "string" ? spaced(words) || null : null
}

/** A text on one line. */
function spaced(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/**
 * What an approval card asked, for the line of its answer: the words of the
 * agent, else the question of the card with no mark. Null: neither is there,
 * and the line names the call. The line of the thread and `latestEvent` both
 * read it.
 */
export function askedWords(
  event: Pick<ApprovalEvent, "toolName" | "input" | "question">,
): string | null {
  // Another tool can take a long text as its `description`, such as the body
  // of an issue.
  const words = LABELLED_TOOLS.has(event.toolName)
    ? descriptionOf(event.input)
    : null
  if (words !== null) return words
  const question = spaced(event.question ?? "")
  return question.endsWith("?") ? question.slice(0, -1) : null
}

// --- The fold ----------------------------------------------------------------

/** The latest event that one event gives, or null for a type with none. */
function latestOf(
  event: { type: string },
  folder: string | null,
): LatestEvent | null {
  switch (event.type) {
    case "user.message":
      return {
        kind: "message",
        text: latestText((event as UserMessageEvent).text) ?? "",
      }
    case "step.end": {
      const { kind, text } = event as StepEndEvent
      if (kind !== "text" || text === undefined) return null
      // A reply of code alone has no words to show: the row keeps its last
      // event, or the line of the result.
      const line = latestText(text)
      return line === null ? null : { kind: "text", text: line }
    }
    case "tool.input": {
      const { toolName, input } = event as ToolInputEvent
      return {
        kind: "tool",
        ...callOf(toolName, input, folder),
      }
    }
    case "approval": {
      const { toolName, input } = event as ApprovalEvent
      return {
        kind: "approval",
        ...callOf(toolName, input, folder),
      }
    }
    case "question": {
      const first = (event as QuestionEvent).questions[0]
      return first === undefined
        ? null
        : { kind: "question", text: latestText(first.question) ?? "" }
    }
    case "result": {
      const { status, subtype } = event as ResultEvent
      return { kind: "result", status, subtype }
    }
    default:
      return null
  }
}

/**
 * The latest event of an entry, with the reply of the agent for a turn that
 * ended well: a done row shows the start of the last reply, as the thread
 * lists of ChatGPT, Claude and Codex do (spec 5.17). The state says "Done".
 */
function replyOf(
  fold: SummaryFold,
  turn: string | undefined,
  latest: LatestEvent | null,
): LatestEvent | null {
  if (latest?.kind === "text") fold.reply = { turn, event: latest }
  if (latest?.kind !== "result") return latest
  const { reply } = fold
  fold.reply = null
  // A turn cut with no result leaves its text: only the reply of the turn of
  // this result counts.
  return latest.status === "success" && reply !== null && reply.turn === turn
    ? reply.event
    : latest
}

/**
 * The latest event while a card waits and at its answer, or null when no
 * card decides it. A row that waits names the newest card that waits, also
 * when the agent goes on beside it with a second call. A card that got its
 * answer asks for nothing: the row goes to the newest card that still waits,
 * else to the call of the card. A call that the owner denied, or whose card
 * closed, never runs, so the row says the answer and not the call.
 */
function askOf(
  fold: SummaryFold,
  { event, turn }: Entry,
  latest: LatestEvent | null,
): LatestEvent | null {
  if (event.type === "approval" && latest !== null) {
    const card = event as ApprovalEvent
    const words = askedWords(card)
    const asked = words === null ? null : latestText(words)
    fold.asks.set(card.id, { latest, asked, turn })
  }
  if (event.type === "question" && latest !== null) {
    const { id } = event as QuestionEvent
    fold.asks.set(id, { latest, asked: null, turn })
  }
  // No card waits past the result of its turn, also when the log holds no
  // update of it. The newer turn can have a card already.
  if (event.type === "result") {
    for (const [id, ask] of fold.asks) {
      if (turn === undefined || ask.turn === turn) fold.asks.delete(id)
    }
  }
  if (event.type !== "approval.update" && event.type !== "question.update") {
    return [...fold.asks.values()].at(-1)?.latest ?? null
  }
  const { id, state } = event as ApprovalUpdateEvent | QuestionUpdateEvent
  const ask = fold.asks.get(id)
  fold.asks.delete(id)
  const waits = [...fold.asks.values()].at(-1)
  if (waits !== undefined) return waits.latest
  if (ask === undefined || ask.latest.kind !== "approval") return null
  return state === "approved"
    ? { ...ask.latest, kind: "tool" }
    : { ...ask.latest, kind: "answer", state, asked: ask.asked }
}

/**
 * The latest event of the calls that have not ended, or `latest` when they
 * decide nothing. An agent can write several calls in one message and run
 * them in turn: the row names the newest call that runs, as the live row of
 * the thread does, and not one that waits behind it. An agent with no
 * `tool.start` names each call at its input.
 */
function callsOf(
  { calls }: SummaryFold,
  event: Entry["event"],
  latest: LatestEvent | null,
): LatestEvent | null {
  const running = () =>
    [...calls.values()].findLast(({ began }) => began)?.latest
  switch (event.type) {
    case "tool.input":
      if (latest === null) return null
      calls.set((event as ToolInputEvent).step, { latest, began: false })
      return running() ?? latest
    case "tool.start": {
      const call = calls.get((event as ToolStartEvent).step)
      if (call === undefined) return latest
      call.began = true
      return running() ?? latest
    }
    case "tool.result": {
      const { step } = event as ToolResultEvent
      if (step !== null) calls.delete(step)
      const other = running()
      // An Agent call runs as long as its subagent works. The row keeps the
      // last call of the subagent between two of them.
      return other?.kind === "tool" && other.tool === "Agent"
        ? latest
        : (other ?? latest)
    }
    case "step.end":
      calls.delete((event as StepEndEvent).step)
      return latest
    case "result":
    case "run.start":
      calls.clear()
      return latest
    default:
      return latest
  }
}

/**
 * The latest event after an entry, or null when the entry changes none. A
 * message that cuts the turn before it (Send now) comes into the log before
 * the end of that turn. So an entry of an older turn never replaces an event
 * of the newest one: only a card that still waits does.
 */
function latestAfter(fold: SummaryFold, entry: Entry): LatestEvent | null {
  const { event, turn } = entry
  const own = callsOf(
    fold,
    event,
    replyOf(fold, turn, latestOf(event, fold.folder)),
  )
  const latest = askOf(fold, entry, own) ?? own
  const { newest } = fold
  if (newest === null || turn === undefined) return latest
  if (turn === newest.turn) {
    newest.latest = own ?? newest.latest
    return latest
  }
  const waits = [...fold.asks.values()].at(-1)
  return waits?.latest ?? newest.latest ?? latest
}

function noteMore(more: TurnMore, entry: Entry) {
  const { event } = entry
  if (event.type === "result") {
    more.resultAt = entry.at
    more.cutAt = cutEndOf(event, more.lastWork ?? null) ?? null
  }
  if (isCutWork(entry)) more.lastWork = entry.at
  if (event.type === "run.cancel") {
    const { cause } = event as RunCancelEvent
    if (cause === undefined) delete more.cause
    else more.cause = cause
  }
}

function emptySpentFold(): SpentFold {
  return {
    usd: null,
    thinking: new Set(),
    calls: new Map(),
    questions: new Set(),
    steps: 0,
  }
}

/** The spend of the events of a whole log, in order: the `spent` fact alone. */
export function spentOf(events: Iterable<Entry["event"]>): ThreadSpent {
  const spent = emptySpentFold()
  for (const event of events) noteSpent(spent, event)
  return { usd: spent.usd, steps: spent.steps }
}

/** Counts one entry into the spend. It changes `spent` in place. */
function noteSpent(spent: SpentFold, event: Entry["event"]): void {
  switch (event.type) {
    case "cost": {
      const { queryCostUsd } = event as CostEvent
      // A value that is no finite number would make the sum one, and the
      // summary schema refuses it.
      if (Number.isFinite(queryCostUsd)) {
        spent.usd = (spent.usd ?? 0) + queryCostUsd
      }
      return
    }
    case "step.start": {
      const start = event as StepStartEvent
      if (start.parentToolUseId !== undefined) return
      if (start.kind === "thinking") spent.thinking.add(start.step)
      if (start.kind === "tool") {
        const id = start.toolUseId
        spent.calls.set(id, (spent.calls.get(id) ?? 0) + 1)
        if (!spent.questions.has(id)) spent.steps++
      }
      return
    }
    case "step.end": {
      const end = event as StepEndEvent
      if (end.kind !== "thinking" || !spent.thinking.delete(end.step)) return
      if ((end.text ?? "").trim() !== "") spent.steps++
      return
    }
    case "question": {
      const { toolUseId } = event as QuestionEvent
      if (spent.questions.has(toolUseId)) return
      spent.questions.add(toolUseId)
      spent.steps -= spent.calls.get(toolUseId) ?? 0
      return
    }
  }
}

/**
 * Folds one entry into the subagents of the thread. It gives `facts` as it
 * came when the entry changes none, so most entries copy no list.
 */
function noteSubagents(
  fold: SubagentFold,
  facts: ThreadSubagents | null,
  { event, seq, at, turn }: Entry,
  lastWork: number | null,
): ThreadSubagents | null {
  // The `result` of a cut turn comes at the next start of the runner, and
  // the time that the runner was off is no time of a subagent.
  const endedAt = cutEndOf(event, lastWork) ?? at
  const change = (ids: readonly string[], to: Partial<Subagent>) =>
    facts === null || ids.length === 0
      ? facts
      : {
          ...facts,
          list: facts.list.map((one) =>
            ids.includes(one.id) ? { ...one, ...to } : one,
          ),
        }
  const close = (ids: readonly string[], end?: string) => {
    for (const id of ids) fold.open.delete(id)
    return change(ids, { endedAt, ...(end === undefined ? {} : { end }) })
  }
  switch (event.type) {
    case "step.start": {
      const start = event as StepStartEvent
      if (
        start.kind !== "tool" ||
        start.toolName !== "Agent" ||
        start.parentToolUseId !== undefined
      ) {
        return facts
      }
      const id = start.toolUseId
      fold.steps.set(start.step, id)
      // The replay of a call after a resume is the same subagent.
      const again = fold.seen.has(id)
      fold.seen.add(id)
      fold.open.set(id, turn)
      const before = facts?.list ?? []
      if (again) {
        return {
          total: fold.seen.size,
          list: before.map((one) => {
            if (one.id !== id) return one
            const { endedAt: _endedAt, end: _end, ...rest } = one
            return rest
          }),
        }
      }
      return {
        total: fold.seen.size,
        list: [...before, { id, seq, startedAt: at }].slice(-SUBAGENTS_MAX),
      }
    }
    case "tool.input": {
      const { toolUseId, input } = event as ToolInputEvent
      if (!fold.seen.has(toolUseId)) return facts
      const text = field(input, "description") ?? field(input, "subagent_type")
      const title = text === null ? "" : oneLine(text, SUBAGENT_TITLE_MAX)
      return title === "" ? facts : change([toolUseId], { title })
    }
    case "step.end": {
      const { step, status } = event as StepEndEvent
      const id = fold.steps.get(step)
      if (id === undefined) return facts
      fold.steps.delete(step)
      if (!fold.open.has(id)) return facts
      if (status === "done") {
        return fold.background.has(id) ? facts : close([id])
      }
      return close([id], status === "error" ? "error" : "stopped")
    }
    case "background.agents": {
      const { ids, end } = event as BackgroundAgentsEvent
      if (ids === undefined) return facts
      const gone = [...fold.background].filter((id) => !ids.includes(id))
      fold.background = new Set(ids)
      return close(
        gone.filter((id) => fold.open.has(id)),
        end,
      )
    }
    case "run.cancel":
    case "result":
      // Claude Code ends its subagents with the turn.
      return close(
        [...fold.open].filter(([, of]) => of === turn).map(([id]) => id),
        "stopped",
      )
    case "run.start":
      // A new stream holds no subagent of the one before it.
      fold.background.clear()
      return close([...fold.open.keys()], "stopped")
    default:
      return facts
  }
}

/** The facts of the end of the last turn that ended, as `ownerOf` reads them. */
function endFacts(
  fold: SummaryFold,
): Omit<SummaryFacts, "latestEvent" | "spent" | "subagents"> {
  let end: Segment | null = fold.looseEnd
  let turn: string | null = null
  if (end === null) {
    const ended = lastTurnEnd(fold.ends)
    turn = fold.ends.lastEnded
    const more = turn === null ? undefined : fold.more.get(turn)
    end = ended === null || more === undefined ? null : { fold: ended, more }
  }
  const result = end?.fold.result ?? null
  if (end === null || result === null || end.more.resultAt === null) {
    return { lastResult: null, lastCardAnswer: null, limit: null }
  }
  const { cancelled, limit, answer } = end.fold
  const quiet = turn !== null && quietTurn(fold.quiet) === turn
  return {
    lastResult: {
      turn,
      status: result.status,
      subtype: result.subtype,
      at: end.more.resultAt,
      ...(typeof end.more.cutAt === "number" ? { cutAt: end.more.cutAt } : {}),
      ...(cancelled ? { cancelled: true } : {}),
      ...(cancelled && end.more.cause !== undefined
        ? { cause: end.more.cause }
        : {}),
      ...(quiet ? { quiet } : {}),
    },
    lastCardAnswer:
      answer === null
        ? null
        : {
            answer: answer.state === "approved" ? "approve" : "deny",
            toolName: fold.tools.get(answer.approval) ?? null,
          },
    limit:
      limit === null
        ? null
        : { window: limit.window, resetsAt: limit.resetsAt },
  }
}

/** What the end of a card turn must leave as it was, from its start. */
function beforeCard({ ends, facts, looseEnd, newest }: SummaryFold) {
  return {
    ends: { newest: ends.newest, lastEnded: ends.lastEnded },
    latest: facts.latestEvent,
    looseEnd,
    newest,
  }
}

/**
 * A turn that opened only for the card of a sub-agent ended silently: the
 * thread is again as it was before that turn. So the last result, its card
 * answer, its limit, the row and the state `failed` (`lastTurnFailed`) are
 * those of the turn before it. Gives the latest event of the row.
 */
function dropCard(fold: SummaryFold, before: BeforeCard): LatestEvent | null {
  Object.assign(fold.ends, before.ends)
  fold.looseEnd = before.looseEnd
  fold.newest = before.newest
  return before.latest
}

/**
 * Folds one more entry of the log, in `seq` order, and gives the four facts
 * after it. It changes `fold` in place, as `noteTurnEntry` does: the runner
 * keeps one fold for the life of a thread, and a copy at each entry would
 * cost a copy of each turn.
 *
 * The rules are those of the screens: the last `result` by its turn, which
 * a stopped turn keeps after the next turn starts, and none while the
 * newest turn has no `result`. A `result` outside a turn takes the events
 * after the `result` before it.
 */
export function summaryFacts(fold: SummaryFold, entry: Entry): SummaryFacts {
  const { event } = entry
  const before = fold.quiet.run
  fold.quiet = foldQuiet(fold.quiet, entry)
  // The copy of a branch is the work of its first thread: the branch did not
  // fail with it, waits for no reset of its limit, and did not spend its cost.
  if (isCopied(fold.quiet, entry)) return fold.facts
  const { run } = fold.quiet
  if (run?.card === true && run.turn !== before?.turn) {
    fold.beforeCard = beforeCard(fold)
  }
  if (event.type === "approval") {
    const { id, toolName } = event as ApprovalEvent
    fold.tools.set(id, toolName)
  }
  if (event.type === "thread.start") {
    fold.folder = (event as ThreadStartEvent).place.folder ?? null
  }
  const { turn } = entry
  if (turn !== undefined) {
    noteTurnEntry(fold.ends, entry)
    if (!fold.more.has(turn)) fold.newest = { turn, latest: null }
    const more = fold.more.get(turn) ?? { resultAt: null }
    noteMore(more, entry)
    fold.more.set(turn, more)
  }
  fold.segment = {
    fold: foldTurnEvent(fold.segment.fold, event),
    more: { ...fold.segment.more },
  }
  noteMore(fold.segment.more, entry)
  if (event.type === "result") {
    fold.looseEnd = turn === undefined ? fold.segment : null
    fold.segment = { fold: EMPTY_TURN_FOLD, more: { resultAt: null } }
  }
  if (event.type === "result" && turn !== run?.turn && fold.beforeCard) {
    // The late end of an older turn holds after the card turn too.
    fold.beforeCard.ends.lastEnded = fold.ends.lastEnded
  }
  noteSpent(fold.spent, event)
  let latest = latestAfter(fold, entry)
  if (
    event.type === "result" &&
    turn === run?.turn &&
    fold.beforeCard !== null &&
    endsSilently(fold.quiet)
  ) {
    latest = dropCard(fold, fold.beforeCard)
  }
  const { usd, steps } = fold.spent
  const spent =
    usd === fold.facts.spent.usd && steps === fold.facts.spent.steps
      ? fold.facts.spent
      : { usd, steps }
  fold.facts = {
    latestEvent: latest ?? fold.facts.latestEvent,
    ...endFacts(fold),
    spent,
    subagents: noteSubagents(
      fold.subagents,
      fold.facts.subagents,
      entry,
      (turn === undefined ? undefined : fold.more.get(turn)?.lastWork) ?? null,
    ),
  }
  return fold.facts
}

/** The facts of the entries of a log, in order. */
export function summaryFactsOf(entries: Iterable<Entry>): SummaryFacts {
  const fold = emptySummaryFold()
  for (const entry of entries) summaryFacts(fold, entry)
  return fold.facts
}
