// What a call that waits for an approval wants, by the name of its tool. The
// card, the push and the row of a thread say it with the same words.

import type { JsonObject } from "./events"

/** The tool name of a card for more permissions of Codex. */
export const PERMISSIONS_TOOL = "request_permissions"

/** The start of the name of an MCP tool: `mcp__<server>__<tool>`. */
const MCP = "mcp__"

export type AskWords = {
  /** The words after "Wants" or "Asks". */
  does: string
  /** The name that comes after them, or null for none. */
  name: string | null
}

/** "to run pr.open", "to use send (mail)" or "more permissions". */
export function askWords(toolName: string): AskWords {
  if (toolName === PERMISSIONS_TOOL) {
    return { does: "more permissions", name: null }
  }
  if (!toolName.startsWith(MCP)) return { does: "to run", name: toolName }
  // A server and a tool can hold the mark between them. With more than one
  // place to split, the name stays as it is: a guess could name another server.
  const parts = toolName.slice(MCP.length).split("__")
  const [server, tool] = parts
  const sure = parts.length === 2 && server && tool && !tool.startsWith("_")
  return { does: "to use", name: sure ? `${tool} (${server})` : toolName }
}

/** What a card wants, in one line: "Wants to use send (mail)". */
export function wantsLine(toolName: string): string {
  const { does, name } = askWords(toolName)
  return name === null ? `Wants ${does}` : `Wants ${does} ${name}`
}

/** What a card of `Bash` asks for when its call has no command. */
export type BareAsk = { does: string; arg: string | null }

/**
 * What a card of `Bash` asks for when its call has no command, else null.
 * Codex asks so for the network and for input to a running command. The input
 * can be a password, and the folder is no command, so neither is named.
 */
export function bareAskOf(
  toolName: string,
  input: JsonObject | null,
): BareAsk | null {
  if (toolName !== "Bash" || typeof input?.["command"] === "string") return null
  const host = input?.["host"]
  if (typeof host === "string") return { does: "network", arg: host }
  const does = input?.["stdin"] === undefined ? "command" : "input"
  return { does, arg: null }
}

/**
 * The words of a `BareAsk`, with the word that joins them to "Asks": "for"
 * "network access to example.com". Null for a call that names itself. The
 * line of the thread and the row of the list both read it.
 */
export function bareAskWords({
  does,
  arg,
}: {
  does?: string | undefined
  arg: string | null
}): { join: "for" | "to"; words: string } | null {
  switch (does) {
    case "network":
      return { join: "for", words: `network access to ${arg ?? "a host"}` }
    case "input":
      return { join: "to", words: "send input to a running command" }
    case "command":
      return { join: "to", words: "run a command" }
    default:
      return null
  }
}
