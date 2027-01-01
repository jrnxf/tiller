// The words of the latest event of a summary (protocol spec 5.17). The
// source sends a kind and its values, and the app words it with the words
// of the step lines of the thread view, so a row and its thread never
// differ, and a change of words needs no new runner. The source makes the
// text of a message, a reply or a question plain (`latestText` of
// `chat/protocol/summary-facts.ts`), so a change to the plain-text rules
// needs a new runner.
import {
  askWords,
  bareAskWords,
  EXIT_PLAN_TOOL,
  knownLatestEvent,
  STEP_ARGUMENT_KEYS,
  type LastResult,
  type LimitStop,
  type SummaryLatestEvent,
} from "../protocol"
import { cutTurnLine, restOf } from "./owner-label"
import { commandLine } from "./steps"
import {
  afterVerb,
  answerHead,
  askedCall,
  callVerb,
  KEPT_PLANNING,
  kindVerb,
  limitHit,
  STOPPED_TURN,
} from "./thread-turns"
import { toolVerb, toolWords } from "./tool-verbs"

/**
 * The verbs of a kind that a sentence of an ask can say: "Asks to edit
 * src/app.ts". It can say each verb of a tool: "Asks to set reminder".
 */
const ASK_VERBS = new Set(["Read", "Search", "List", "Edit"])

/** The values of a call in `latestEvent`. */
type Call = { tool: string; arg: string | null; does?: string | undefined }

/**
 * The verb of a call and its argument, both as the step line shows them. The
 * verb of a command comes from `does`, which the source reads from the whole
 * command. `arg` is a cut line of it.
 */
function callWords({ tool, arg, does }: Call) {
  const keys = Object.hasOwn(STEP_ARGUMENT_KEYS, tool)
    ? STEP_ARGUMENT_KEYS[tool]
    : undefined
  const input = arg === null ? null : { [keys?.[0] ?? "input"]: arg }
  return {
    verb:
      (does === undefined ? null : kindVerb(does)) ??
      callVerb({ toolName: tool, input }, null),
    words: arg !== null && tool === "Bash" ? commandLine(arg) : (arg ?? ""),
  }
}

/** The line of a call: "Run bun test". */
function callLine(call: Call): string {
  const bare = bareAskWords(call)?.words
  if (bare !== undefined)
    return `${bare.slice(0, 1).toUpperCase()}${bare.slice(1)}`
  const { verb, words } = callWords(call)
  return `${verb} ${words}`.trim()
}

/** The line of a call that waits for an approval: "Asks to run bun test". */
function askLine(call: Call): string {
  const { tool } = call
  if (tool === EXIT_PLAN_TOOL) return "The plan is ready"
  const bare = bareAskWords(call)
  if (bare !== null) return `Asks ${bare.join} ${bare.words}`
  const { verb, words } = callWords(call)
  if (tool === "Bash") return `Asks to run ${words || "a command"}`
  if (ASK_VERBS.has(verb) || toolVerb(tool) !== null) {
    return `Asks to ${afterVerb(verb)} ${words}`.trim()
  }
  const { does, name } = askWords(tool)
  if (name === null) return `Asks for ${does}`
  // A name that is no tool of a server reads as words: "get_forecast".
  return `Asks ${does} ${name === tool ? toolWords(tool) : name} ${words}`.trim()
}

/** The line of an answered card, as the thread says it: "Denied: run bun test". */
function answerLine(call: Call, state: string, asked: string | null): string {
  const head = answerHead(state)
  if (head === null) return callLine(call)
  if (call.tool === EXIT_PLAN_TOOL && state === "denied") return KEPT_PLANNING
  if (asked !== null) return `${head}: ${afterVerb(asked)}`
  const { verb, words } = callWords(call)
  return `${head}: ${bareAskWords(call)?.words ?? askedCall(call.tool, verb, words)}`
}

/** The line of a `result`, as the end of a turn reads in the thread. */
function resultLine(
  { status, subtype }: { status: string; subtype: string },
  cancelled: boolean,
): string {
  // A stop ends the turn with an error, and it is no failure.
  if (cancelled) return STOPPED_TURN
  const cut = cutTurnLine(subtype)
  if (cut !== null) return cut
  if (status === "success") return "Done"
  if (status === "deferred") return "Waits for you"
  return "Failed"
}

/**
 * What the line reads of a summary: `lastResult` and `limit` say what ended
 * the turn.
 */
export type LatestLineInput = {
  latestEvent?: SummaryLatestEvent | null | undefined
  lastResult?: Pick<LastResult, "cancelled"> | null | undefined
  limit?: LimitStop | null | undefined
}

/**
 * The latest event of a summary as one line at `now`, or "" for none and for
 * a kind that this app does not know (spec 5.17): the row then shows its
 * title.
 */
export function latestLineOf(
  { latestEvent, lastResult, limit }: LatestLineInput,
  now: number,
): string {
  const latest = knownLatestEvent(latestEvent)
  if (latest === null) return ""
  switch (latest.kind) {
    case "message":
    case "text":
    case "question":
      return latest.text
    case "tool":
      return callLine(latest)
    case "approval":
      return askLine(latest)
    case "answer":
      return answerLine(latest, latest.state, latest.asked)
    case "result": {
      const cancelled = lastResult?.cancelled === true
      const ended = { subtype: latest.subtype, cancelled }
      return restOf({ lastResult: ended, limit }, now) === "limit"
        ? limitHit(limit?.window ?? null)
        : resultLine(latest, cancelled)
    }
  }
}
