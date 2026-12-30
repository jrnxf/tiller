import { decodeHTMLStrict } from "entities"
// The slash commands of Claude Code, for the menu of the composer (thread
// screens issue 14). Claude Code gives its commands in two parts: the rows
// come from `initializationResult()` of each query and from each
// `commands_changed` message, and the tags (the skills, the commands of the
// terminal) come in the `init` message. The list goes to the sink once both
// parts came, and again at each change.
import { lstatSync } from "node:fs"
import { join } from "node:path"

import { COMMAND_TEXT_MAX } from "../../thread/slash-commands"

import type { SlashCommand as SdkCommand } from "@anthropic-ai/claude-agent-sdk"
import type { SlashCommand } from "@jrnxf/tiller/chat/protocol"

/** The tags of the `init` message of a query. */
export type CommandTags = {
  skills: readonly string[]
  /** The commands of the terminal. The SDK says a remote UI hides them. */
  terminal: readonly string[]
}

/**
 * True when the path is a plain file in the folder, by `lstat`: a symlink
 * does not count, so a link in a repository cannot point the check outside.
 */
function plainFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * True when the folder of the thread defines the command itself:
 * `.claude/commands/<name>.md` (a `:` in the name is a subfolder) or
 * `.claude/skills/<name>/SKILL.md`. Each part of the name must be a plain
 * file name, so a name cannot reach outside `.claude`.
 */
function inRepository(folder: string, name: string): boolean {
  const parts = name.split(":")
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return false
  }
  if (parts.some((part) => part.includes("/") || part.includes("\\"))) {
    return false
  }
  const last = parts.length - 1
  const command = join(
    folder,
    ".claude",
    "commands",
    ...parts.slice(0, last),
    `${parts[last]}.md`,
  )
  if (plainFile(command)) return true
  return (
    parts.length === 1 &&
    plainFile(join(folder, ".claude", "skills", name, "SKILL.md"))
  )
}

function sourceOf(
  command: SdkCommand,
  tags: CommandTags,
  folder: string | undefined,
): SlashCommand["source"] {
  if (command.builtin === true) return "agent"
  if (folder !== undefined && inRepository(folder, command.name)) {
    return "repository"
  }
  if (command.name.includes(":")) return "plugin"
  if (tags.skills.includes(command.name)) return "skill"
  return "user"
}

/**
 * The description as plain text on one line, with "…" when it is longer
 * than the cap of the cleaner (`COMMAND_TEXT_MAX`, in code points), so the
 * cleaner keeps it whole. Claude Code sends it with HTML escapes (`&lt;`),
 * so they become their characters here. The menu shows it as text, never
 * as HTML (thread-screens 15). A control or bidi character goes, also from
 * a numeric escape (`&#x202e;` turns the text around).
 */
function shortened(text: string): string {
  const line = decodeHTMLStrict(text)
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
    .trim()
  const points = [...line]
  if (points.length <= COMMAND_TEXT_MAX) return line
  return `${points
    .slice(0, COMMAND_TEXT_MAX - 1)
    .join("")
    .trimEnd()}…`
}

/**
 * True for an old name that Claude Code keeps only to point at the new one:
 * "Renamed to /usage-credits", or "(removed) Ask Claude to …". The SDK has no
 * field for it, so the words of its own commands decide.
 */
const isGone = (command: SdkCommand): boolean =>
  command.builtin === true &&
  /^\(?(?:renamed to \/|removed\b)/i.test(command.description.trim())

/**
 * The rows of the menu from the commands of Claude Code. The commands of
 * the terminal and the old names stay out. A name shows once: the row that Claude Code runs
 * for `/name` wins, which is its own command when one has the name.
 */
export function slashCommands(
  commands: readonly SdkCommand[],
  tags: CommandTags,
  folder: string | undefined,
): SlashCommand[] {
  const rows = new Map<string, SlashCommand>()
  for (const command of commands) {
    if (tags.terminal.includes(command.name) || isGone(command)) continue
    const before = rows.get(command.name)
    if (before !== undefined && command.builtin !== true) continue
    const hint = command.argumentHint.trim()
    rows.set(command.name, {
      name: command.name,
      description: shortened(command.description),
      ...(hint === "" ? {} : { hint }),
      source: sourceOf(command, tags, folder),
    })
  }
  return [...rows.values()]
}

/**
 * Joins the two parts of the list of one query, and sends the rows once
 * both came. A part that comes again replaces the one before.
 */
export function makeCommandList(
  folder: string | undefined,
  send: (list: SlashCommand[]) => void,
) {
  let commands: readonly SdkCommand[] | null = null
  let tags: CommandTags | null = null
  function flush() {
    if (commands === null || tags === null) return
    send(slashCommands(commands, tags, folder))
  }
  return {
    rows(list: readonly SdkCommand[]) {
      commands = list
      flush()
    },
    tags(next: CommandTags) {
      tags = next
      flush()
    },
  }
}
