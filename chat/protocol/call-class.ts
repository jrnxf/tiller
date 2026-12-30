// What a call does: it reads, searches, edits, deletes or runs. The step
// lines of a thread and `latestEvent` of its summary (spec 5.17) both read
// it, so a row and its thread name one call with one verb.
import type { Json, JsonObject } from "./events"

function isPlain(value: Json | undefined): value is string | number {
  return typeof value === "string" || typeof value === "number"
}

/** What a tool line shows after the tool name: the first plain input value. */
export function toolArgument(input: JsonObject | null): string {
  if (input === null) return ""
  const value = Object.values(input).find(isPlain)
  return value === undefined ? "" : String(value)
}

/**
 * The command of a call with a terminal block: the `command` field of its
 * input, else its first plain value.
 */
export function commandOf(input: JsonObject | null): string {
  const command = input?.command
  return typeof command === "string" ? command : toolArgument(input)
}

// A bare folder does not start with a quote, so the open quote of a folder
// that is still being written is not one.
const CD_PREFIX = /^\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|"'][^\s;&|]*)\s*(?:;|&&)\s*/

/**
 * The command without the `cd <folder>;` or `cd <folder> &&` in front of
 * it, as each command of the agent starts in its repository.
 */
export function stripCd(command: string): string {
  let rest = command
  for (;;) {
    const next = rest.replace(CD_PREFIX, "")
    if (next === rest) return rest
    rest = next
  }
}

/** The folder of the first `cd` of a command, or null. */
export function cdFolder(command: string): string | null {
  const match = CD_PREFIX.exec(command)
  return match?.[1]?.replace(/^["']|["']$/g, "") ?? null
}

export type CallKind =
  | "read"
  | "search"
  | "list"
  | "edit"
  | "delete"
  | "run"
  | "task"
  | "skill"
  | "other"

/** How a command changed a file: `sed -i`, a heredoc, or a script. */
export type EditVia = "sed" | "heredoc" | "script"

export type CallClass = {
  kind: CallKind
  /** The files that the call read, changed or deleted, as written. */
  paths: string[]
  /** Set for a command that changed a file. */
  via: EditVia | null
}

// Commands that only read: a command of these words makes a read, a search
// or a listing.
const READ_WORDS = new Set([
  "sed",
  "grep",
  "rg",
  "cat",
  "head",
  "tail",
  "ls",
  "wc",
  "find",
  "cut",
  "sort",
  "uniq",
  "echo",
  "awk",
  "nl",
  "tree",
  "git",
  "true",
  "which",
  "file",
  "stat",
  "diff",
  "jq",
])
const GIT_READS = /\bgit\s+(log|diff|status|show|blame|grep|ls-files)\b/
const GIT_WRITES = /\bgit\s+(add|commit|push|stash|checkout|reset|merge|rebase)/
// A script that writes a file, in Python or JavaScript.
const SCRIPT_WRITES =
  /writeFileSync|writeFile\(|appendFile|Bun\.write|write_text|write_bytes|\.write\(|open\([^)]*["'][wa]\+?["']/
const SCRIPT = /^(python3?|node|bun|deno)\s+(-c|-e|--eval)\b/
// The file that a write call of a script names as a string, such as
// `Bun.write("a.ts", ...)` or `open('a.ts', 'w')`. A script that builds the
// path in a variable names none.
const SCRIPT_TARGETS = [
  /(?:writeFileSync|writeFile|appendFileSync|appendFile|Bun\.write)\(\s*\\?["'`]([^"'`\\]+)/g,
  /open\(\s*[rbfu]{0,2}\\?["']([^"'\\]+)\\?["']\s*,\s*\\?["'][wa]\+?b?["']/g,
  /Path\(\s*[rbfu]{0,2}\\?["']([^"'\\]+)\\?["']\s*\)\.write_(?:text|bytes)/g,
]
// A path that starts in the home folder, a variable or a parent folder.
const OUTSIDE = /^(~|\$)|\$\{|(^|\/)\.\.\//
const FILE_PATH =
  /(?:^|[\s"'=(:])((?:\.{0,2}\/)?(?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z][\w]{0,9})(?=$|[\s"'),;:|>])/g

const text = (value: unknown): string =>
  typeof value === "string" ? value : ""

/** The path under the folder of the run, or the path as it is. */
export function shortPath(path: string, folder: string | null): string {
  if (folder === null) return path
  const root = folder.endsWith("/") ? folder : `${folder}/`
  return path.startsWith(root) ? path.slice(root.length) : path
}

/**
 * The paths of the repository, under its folder. A path outside it, such as
 * a script in /tmp that does the edit, is no file of the work.
 */
export function ownPaths(
  paths: readonly string[],
  folder: string | null,
): string[] {
  const own = paths
    .map((p) => shortPath(p, folder))
    .filter((p) => folder === null || !p.startsWith("/"))
  return [...new Set(own)]
}

/** The paths that a command names, without options and URLs. */
function commandPaths(command: string): string[] {
  const found = new Set<string>()
  for (const match of command.matchAll(FILE_PATH)) {
    const path = match[1]
    if (path === undefined || path.startsWith("-") || path.includes("://"))
      continue
    // A bare word with a dot, such as `a.b`, is no path unless it has a
    // folder or a known file end.
    if (
      !path.includes("/") &&
      !/\.(tsx?|jsx?|mjs|json|md|sql|css|html|ya?ml|toml|sh|py|txt|log|lock)$/.test(
        path,
      )
    ) {
      continue
    }
    found.add(path)
  }
  return [...found]
}

// The parts of a shell line, split at `;`, `&&`, `||` and `|`, with quoted
// text taken out so a `;` in a string does not split.
function shellWords(line: string): string[] {
  return line
    .replace(/'[^']*'|"[^"]*"/g, '""')
    .split(/;|&&|\|\||\|/)
    .map((part) => part.trim().split(/\s+/)[0] ?? "")
    .filter((word) => word !== "")
}

/**
 * The files of the work that a script writes. A script that downloads a
 * release to a folder outside the work writes none, so it is a run. A script
 * that writes to a path it builds at run time has no target to check. Then
 * any file that the command names counts, read or written, so a script that
 * reads a file of the work and writes elsewhere is still an edit.
 */
function scriptWrites(command: string, folder: string | null): string[] {
  const targets = SCRIPT_TARGETS.flatMap((pattern) =>
    [...command.matchAll(pattern)].flatMap((m) => (m[1] ? [m[1]] : [])),
  )
  // The path of a URL is no file of the work.
  const paths =
    targets.length > 0
      ? targets
      : commandPaths(command.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ""))
  return ownPaths(
    paths.filter((p) => !OUTSIDE.test(p)),
    folder,
  )
}

/**
 * The most characters of a command that `classifyCommand` reads. The runner
 * classifies each command at each load, and some patterns take time in the
 * square of the length. A script that writes a file far past it reads as a
 * run, in the thread and in the row alike.
 */
export const COMMAND_MAX = 16_384

/** What a command does: read, search, list, edit, delete or run. */
function classifyCommand(raw: string, folder: string | null): CallClass {
  const command = stripCd(raw.slice(0, COMMAND_MAX))
  const first = command.split("\n")[0] ?? ""
  const quiet = first
    .replace(/'[^']*'|"[^"]*"/g, '""')
    .replace(/\d?>&\d|\d?>\s*\/dev\/null/g, "")
  const paths = commandPaths(command)
  if (/(^|;|&&|\|)\s*(git\s+)?rm\s/.test(quiet)) {
    return { kind: "delete", paths, via: null }
  }
  if (/\bsed\s+(-[a-zA-Z]*\s+)*-i/.test(quiet)) {
    return { kind: "edit", paths, via: "sed" }
  }
  if (
    /\bcat\s*>>?\s*[^\s&]/.test(quiet) ||
    (/<<-?\s*["']?\w+["']?/.test(first) && />\s*[^\s&]/.test(quiet))
  ) {
    return { kind: "edit", paths, via: "heredoc" }
  }
  if (SCRIPT.test(first.trim())) {
    const written = SCRIPT_WRITES.test(command)
      ? scriptWrites(command, folder)
      : []
    return written.length > 0
      ? { kind: "edit", paths: written, via: "script" }
      : { kind: "run", paths, via: null }
  }
  if (/>/.test(quiet) || GIT_WRITES.test(quiet)) {
    return { kind: "run", paths, via: null }
  }
  const words = shellWords(first)
  if (words.length === 0 || !words.every((word) => READ_WORDS.has(word))) {
    return { kind: "run", paths, via: null }
  }
  if (words.includes("git") && !GIT_READS.test(quiet)) {
    return { kind: "run", paths, via: null }
  }
  if (words[0] === "grep" || words[0] === "rg") {
    return { kind: "search", paths: [], via: null }
  }
  if (words[0] === "ls" || words[0] === "find" || words[0] === "tree") {
    return { kind: "list", paths: [], via: null }
  }
  return { kind: "read", paths, via: null }
}

/** What the class of a call reads of its step. */
export type CalledTool = {
  toolName: string | null
  input: JsonObject | null
  /** The input while the model writes it. */
  partialCommand?: string | null
}

/**
 * What a call does, and the files it names. `folder` is the work folder of
 * the run (see `workFolder`). A script counts as an edit only when it writes
 * a file inside it.
 */
export function classifyCall(
  step: CalledTool,
  folder: string | null,
): CallClass {
  const input = step.input
  // While the model writes the input, the path of a file call can come
  // ahead of it (`partialCommand`).
  const path =
    text(input?.file_path) ||
    text(input?.notebook_path) ||
    (input === null ? (step.partialCommand ?? "") : "")
  switch (step.toolName) {
    case "Read":
      return { kind: "read", paths: path ? [path] : [], via: null }
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return { kind: "edit", paths: path ? [path] : [], via: null }
    case "Grep":
      return { kind: "search", paths: [], via: null }
    case "Glob":
      return { kind: "list", paths: [], via: null }
    case "TaskCreate":
    case "TaskUpdate":
    case "TodoWrite":
      return { kind: "task", paths: [], via: null }
    case "Skill":
      return { kind: "skill", paths: [], via: null }
    case "Bash":
      return classifyCommand(commandOf(input), folder)
    default:
      return { kind: "other", paths: [], via: null }
  }
}
