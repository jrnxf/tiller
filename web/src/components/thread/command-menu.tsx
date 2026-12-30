// The slash menu of the composer (thread screens issue 14): the commands and
// skills that the agent takes as `/name` at the start of a message. The
// session frame carries the list (thread protocol 5.3). A pick only puts
// `/name ` in the field, and the agent expands the command itself.
import type { SlashCommand } from "@jrnxf/tiller/chat/protocol"

/**
 * The query of the slash menu, from the text before the cursor, or null.
 * The menu opens only for a `/` at the start of the draft, before any
 * space: the agent runs a command only when the message starts with it.
 */
export function slashQuery(before: string): string | null {
  return /^\/([^\s/\uFFFC]*)$/.exec(before)?.[1] ?? null
}

/**
 * The rows that match the query, by name and with no case. The names that
 * start with the query come first, then the names that hold it, each in the
 * order of the agent.
 */
export function filterCommands(
  commands: readonly SlashCommand[],
  query: string,
): SlashCommand[] {
  const text = query.toLowerCase()
  const starts: SlashCommand[] = []
  const holds: SlashCommand[] = []
  for (const command of commands) {
    const name = command.name.toLowerCase()
    if (name.startsWith(text)) starts.push(command)
    else if (name.includes(text)) holds.push(command)
  }
  return [...starts, ...holds]
}

const SOURCE_LABEL: Record<SlashCommand["source"], string> = {
  agent: "built-in",
  repository: "repository",
  user: "user",
  plugin: "plugin",
  skill: "skill",
}

/** The text of one row: the name, its hint, the description and the source. */
export function CommandRow({ command }: { command: SlashCommand }) {
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-2">
      <span className="max-w-3/5 shrink-0 truncate font-mono">
        /{command.name}
      </span>
      {command.hint !== undefined && (
        <span className="max-w-2/5 min-w-0 truncate font-mono text-muted-foreground">
          {command.hint}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {command.description}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {SOURCE_LABEL[command.source] ?? "user"}
      </span>
    </span>
  )
}
