// The words that a row says for a call that no kind of `classifyCall` names:
// a tool of the runner (`runner/tools/`), or a tool of the agent that is no
// file, search or command call. A new tool gets its line here. A tool with no
// line shows its own name as words.
import { fromSdkName } from "../protocol"

/**
 * The verb of each tool, by the name of its definition. A word that a kind
 * has too ("Delete") stands with what it acts on, so the row never counts as
 * a change of a file.
 */
const TOOL_VERBS: Readonly<Record<string, string>> = {
  "automations.automate": "Create automation",
  "automations.change": "Change automation",
  "automations.delete": "Delete automation",
  "automations.list": "List automations",
  "automations.pause": "Pause automation",
  "automations.remind": "Set reminder",
  "automations.resume": "Resume automation",
  "chat.show": "Show",
  "note.note": "Write note",
  "pr.check_log": "Read check log",
  "pr.comments": "Read PR comments",
  "pr.link": "Link PR",
  "pr.merge": "Merge PR",
  "pr.open": "Open PR",
  "pr.read": "Read PR",
  "pr.reply": "Reply on PR",
  "pr.rerun": "Rerun checks",
  "pr.resolve": "Resolve PR comment",
  "pr.update": "Update PR",
  "pr.watch": "Watch PR",
  "run.note": "Write note",
  "run.quiet": "Report nothing new",
  "thread.delete": "Delete thread",
  "thread.list": "List threads",
  "thread.read": "Read thread",
  "thread.search": "Search threads",
  "thread.send": "Send message",
  "thread.start": "Start",
  "thread.stop": "Stop thread",
  "thread.update": "Update thread",
  "thread.wait": "Wait",
  AskUserQuestion: "Ask",
  ExitPlanMode: "Propose plan",
  ToolSearch: "Search tools",
  WebFetch: "Fetch",
  WebSearch: "Search web",
}

/** The name of a tool as its definition names it: `thread.start`. */
export function toolNameOf(name: string | null): string | null {
  if (name === null || !name.startsWith("mcp__")) return name
  try {
    return fromSdkName(name)
  } catch {
    return name
  }
}

/** The verb of a tool of the table, or null. */
export function toolVerb(name: string): string | null {
  const known = toolNameOf(name) ?? name
  return Object.hasOwn(TOOL_VERBS, known) ? (TOOL_VERBS[known] ?? null) : null
}

/** A name in code as words: "get_forecast" and "getForecast" to "Get forecast". */
function asWords(name: string): string {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .split(/[\s._-]+/)
    .filter((word) => word !== "")
    // A word of capitals is a short form, and it stays: "PR".
    .map((word) => (/^[A-Z][a-z]/.test(word) ? word.toLowerCase() : word))
    .join(" ")
  return words.slice(0, 1).toUpperCase() + words.slice(1)
}

/**
 * The name of a tool with no verb, as words. A tool of a server says its
 * server first: "Weather: get forecast".
 */
export function toolWords(name: string): string {
  // The list holds the name of the SDK, and the thread holds "weather.get_forecast".
  const [, server, tool] = /^(?:mcp__)?(.+?)(?:__|\.)(.+)$/.exec(name) ?? []
  if (server === undefined || tool === undefined) return asWords(name) || name
  const words = asWords(tool)
  return `${asWords(server)}: ${words.slice(0, 1).toLowerCase()}${words.slice(1)}`
}
