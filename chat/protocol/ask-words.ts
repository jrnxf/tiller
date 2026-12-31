// What a call that waits for an approval wants, by the name of its tool. The
// card, the push and the row of a thread say it with the same words.

/** The tool name of a card for more permissions of Codex. */
export const PERMISSIONS_TOOL = "request_permissions"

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
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(toolName) ?? []
  return server === undefined || tool === undefined
    ? { does: "to run", name: toolName }
    : { does: "to use", name: `${tool} (${server})` }
}

/** What a card wants, in one line: "Wants to use send (mail)". */
export function wantsLine(toolName: string): string {
  const { does, name } = askWords(toolName)
  return name === null ? `Wants ${does}` : `Wants ${does} ${name}`
}
