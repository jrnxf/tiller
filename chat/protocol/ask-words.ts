// What a call that waits for an approval wants, by the name of its tool. The
// card, the push and the row of a thread say it with the same words.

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
