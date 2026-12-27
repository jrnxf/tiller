// The one cleaner of the slash commands of every driver (thread screens
// issue 14). The thread host keeps the list in the state, and the runner
// sends that state to each view and to the hub with each change. The hub
// closes a line frame over 4 MB, so an agent that gives a huge list (a
// command file with a 5 MB description) must not reach it.
import type { SlashCommand } from "@jrnxf/tiller/chat/protocol"

/**
 * The longest name, in code points. A longer name is left out, not cut: a
 * cut name is a `/name` that the agent does not know. The longest real name
 * seen, a prompt of an MCP server, is 58.
 */
export const COMMAND_NAME_MAX = 128
/** The longest hint and description, in code points. */
export const COMMAND_TEXT_MAX = 200
/** The most rows that a list keeps. */
export const COMMAND_ROWS_MAX = 500
/**
 * The most bytes of the clean list as JSON. The longest real list seen,
 * 167 rows, is 36,355 bytes.
 */
export const COMMAND_LIST_BYTES_MAX = 64 * 1024

/**
 * A name with no space, no control character and no character that shows
 * nothing, as `/name` needs. A hidden character (U+200B, U+202E, U+3164,
 * U+2800 or a lone surrogate) hides in a name that looks like another one.
 * The set is the one of the thread names (`chat/server/name.ts`).
 */
const NAME = /^[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\p{Cs}]+$/u

const SOURCES: readonly unknown[] = [
  "agent",
  "repository",
  "user",
  "plugin",
  "skill",
] satisfies SlashCommand["source"][]

let warned = false

/** True when the text has more than `max` code points. */
function longer(text: string, max: number): boolean {
  let count = 0
  for (const _ of text) {
    count += 1
    if (count > max) return true
  }
  return false
}

/**
 * The source as the protocol knows it. A driver that gives another value, a
 * number or none gets "user", as the hub schema reads it.
 */
function sourceOf(value: unknown): SlashCommand["source"] {
  return SOURCES.includes(value) ? (value as SlashCommand["source"]) : "user"
}

/** The first `max` code points of the text. */
export function cut(text: string, max: number): string {
  let count = 0
  let end = 0
  for (const point of text) {
    if (count === max) return text.slice(0, end)
    count += 1
    end += point.length
  }
  return text
}

/**
 * The list of a driver as the state keeps it: each text cut, the rows with
 * a name that `/name` cannot hold or that is too long left out, an unknown
 * source read as "user", each name once (a built-in row first), and at most
 * `COMMAND_ROWS_MAX` rows and `COMMAND_LIST_BYTES_MAX` bytes. The runner
 * logs once per process when a cap leaves rows out.
 */
export function cleanCommands(list: readonly SlashCommand[]): SlashCommand[] {
  const ordered = [
    ...list.filter((row) => row.source === "agent"),
    ...list.filter((row) => row.source !== "agent"),
  ]
  const names = new Set<string>()
  const rows: SlashCommand[] = []
  let bytes = 2
  let capped = false
  for (const row of ordered) {
    const { name } = row
    // A driver row is not checked by a schema: a number would throw below.
    if (typeof name !== "string" || typeof row.description !== "string")
      continue
    if (!NAME.test(name) || longer(name, COMMAND_NAME_MAX)) continue
    if (names.has(name)) continue
    const hint =
      typeof row.hint === "string" ? cut(row.hint, COMMAND_TEXT_MAX) : ""
    const clean: SlashCommand = {
      name,
      description: cut(row.description, COMMAND_TEXT_MAX),
      ...(hint === "" ? {} : { hint }),
      source: sourceOf(row.source),
    }
    const size = Buffer.byteLength(JSON.stringify(clean)) + 1
    if (
      rows.length === COMMAND_ROWS_MAX ||
      bytes + size > COMMAND_LIST_BYTES_MAX
    ) {
      capped = true
      break
    }
    names.add(name)
    rows.push(clean)
    bytes += size
  }
  if (capped && !warned) {
    warned = true
    console.error(
      `The slash menu keeps ${rows.length} of ${list.length} commands: the list is over its cap.`,
    )
  }
  return rows
}
