// The words of the latest event of a summary (protocol spec 5.17). The
// source sends a kind and its values, and the app words it with the words
// of the step lines of the thread view, so a row and its thread never
// differ, and a change of words needs no new runner. The source makes the
// text of a message, a reply or a question plain (`latestText` of
// `chat/protocol/summary-facts.ts`), so a change to the plain-text rules
// needs a new runner.
import {
  knownLatestEvent,
  STEP_ARGUMENT_KEYS,
  type SummaryLatestEvent,
} from "../protocol"
import { cutTurnLine } from "./owner-label"
import { commandLine } from "./steps"
import { callVerb, toolNameOf } from "./thread-turns"

/** The verbs that a sentence of an ask can say: "Asks to edit src/app.ts". */
const ASK_VERBS = new Set(["Read", "Search", "List", "Edit", "Start", "Wait"])

/** The verb of a call and its argument, both as the step line shows them. */
function callWords(tool: string, arg: string | null) {
  const keys = Object.hasOwn(STEP_ARGUMENT_KEYS, tool)
    ? STEP_ARGUMENT_KEYS[tool]
    : undefined
  const input = arg === null ? null : { [keys?.[0] ?? "input"]: arg }
  return {
    verb: callVerb({ toolName: tool, input }, null),
    words: arg !== null && tool === "Bash" ? commandLine(arg) : (arg ?? ""),
  }
}

/** The line of a call: "Run bun test". */
function callLine(tool: string, arg: string | null): string {
  const { verb, words } = callWords(tool, arg)
  return `${verb} ${words}`.trim()
}

/** The line of a call that waits for an approval: "Asks to run bun test". */
function askLine(tool: string, arg: string | null): string {
  const { verb, words } = callWords(tool, arg)
  if (tool === "Bash") return `Asks to run ${words || "a command"}`
  return ASK_VERBS.has(verb)
    ? `Asks to ${verb.toLowerCase()} ${words}`.trim()
    : `Asks to run ${toolNameOf(tool) ?? tool} ${words}`.trim()
}

/** The line of a `result`, as the end of a turn reads in the thread. */
function resultLine(status: string, subtype: string): string {
  const cut = cutTurnLine(subtype)
  if (cut !== null) return cut
  if (status === "success") return "Done"
  if (status === "deferred") return "Waits for you"
  return "Failed"
}

/**
 * The latest event of a summary as one line, or "" for none and for a kind
 * that this app does not know (spec 5.17): the row then shows its title.
 */
export function latestLineOf(
  event: SummaryLatestEvent | null | undefined,
): string {
  const latest = knownLatestEvent(event)
  if (latest === null) return ""
  switch (latest.kind) {
    case "message":
    case "text":
    case "question":
      return latest.text
    case "tool":
      return callLine(latest.tool, latest.arg)
    case "approval":
      return askLine(latest.tool, latest.arg)
    case "result":
      return resultLine(latest.status, latest.subtype)
  }
}
