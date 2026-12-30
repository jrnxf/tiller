// The work of one reply as an outline, for the run view. The task list of the
// agent (TaskCreate and TaskUpdate) cuts the work into chapters. Each line
// that the model wrote starts a section, and the calls of a section fold into
// one line under it. A run with no task list is one list of sections. The
// clocks leave out the waits for the owner. No React and no DOM, so
// `bun test` covers it.

import { callPhase, type RunView, type StreamStep } from "./run-stream"
import { cdFolder, commandOf, stripCd } from "./steps"
import {
  activeMs,
  RESULT_TOOL,
  type CallGroup,
  type ReplyTurn,
  type Turn,
} from "./turns"

type Wait = RunView["waits"][number]

/** A call this long or longer stays a line of its own, with a time bar. */
export const LONG_CALL_MS = 10_000

/* ------------------------------------------------------------------
   Calls
------------------------------------------------------------------ */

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

/**
 * The time of an ended call from the start of its step to its result, waits
 * left out, so the time that the model wrote the input counts: a long
 * heredoc reads as a long call. The fold line and the long-call bar use it.
 * A call with no times keeps the time of its group.
 */
function callTime(
  step: StreamStep,
  group: CallGroup,
  waits: readonly Wait[],
): number {
  const from = stepStart(step)
  if (from === null || step.resultAt === null) return group.durationMs ?? 0
  return activeMs(from, step.resultAt, waits)
}

/**
 * The execution of a call only: from `callStartedAt`, where the live timer
 * of its row starts, to its result, waits left out. The duration in the row
 * uses it, so the final value is the last live value (spec 4.4). It is 0
 * until the result, because the live timer shows that time.
 */
function runTime(
  step: StreamStep,
  group: CallGroup,
  waits: readonly Wait[],
): number {
  if (callPhase(step) !== "finished") return 0
  const from = step.callStartedAt ?? step.inputAt
  if (from === null || step.resultAt === null) return group.durationMs ?? 0
  return activeMs(from, step.resultAt, waits)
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

/** What a command does: read, search, list, edit, delete or run. */
function classifyCommand(raw: string, folder: string | null): CallClass {
  const command = stripCd(raw)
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
export type CalledTool = Pick<StreamStep, "toolName" | "input"> &
  Partial<Pick<StreamStep, "partialCommand">>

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

/**
 * The folder that the commands of the run start in, from their `cd`. A path
 * under it shows without it. Null when no command names one.
 */
export function workFolder(steps: readonly StreamStep[]): string | null {
  const counts = new Map<string, number>()
  for (const step of steps) {
    if (step.toolName !== "Bash") continue
    const folder = cdFolder(commandOf(step.input))
    if (folder !== null && folder.startsWith("/")) {
      counts.set(folder, (counts.get(folder) ?? 0) + 1)
    }
  }
  let best: string | null = null
  let most = 0
  for (const [folder, count] of counts) {
    if (count > most) {
      best = folder
      most = count
    }
  }
  return best
}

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
function ownPaths(paths: readonly string[], folder: string | null): string[] {
  const own = paths
    .map((p) => shortPath(p, folder))
    .filter((p) => folder === null || !p.startsWith("/"))
  return [...new Set(own)]
}

const baseName = (path: string) => path.split("/").at(-1) ?? path

/* ------------------------------------------------------------------
   Folded lines
------------------------------------------------------------------ */

/**
 * One part of a folded line: "read 2 files", or "edited `chat.ts` 7 times".
 * `names` are file names that show as code between `lead` and `tail`.
 */
export type FoldPart = {
  lead: string
  names: string[]
  /** The words after the names, such as "7 times". Empty for none. */
  tail: string
  /** A failure that the agent recovered from, in a quieter style. */
  quiet?: boolean
}

const plural = (n: number, one: string, many: string) =>
  n === 1 ? one : many.replace("#", String(n))

const counted = (lead: string): FoldPart => ({ lead, names: [], tail: "" })

/**
 * A change to one or two files names them: "edited `chat.ts` 7 times". More
 * files are counted: "edited 3 files".
 */
function changed(verb: string, calls: readonly OutlineCall[]): FoldPart {
  const files = [...new Set(calls.flatMap((c) => c.paths.map(baseName)))]
  if (files.length === 0 || files.length > 2) {
    const n = Math.max(files.length, calls.length)
    return counted(plural(n, `${verb} 1 file`, `${verb} # files`))
  }
  return {
    lead: verb,
    names: files,
    tail: files.length === 1 && calls.length > 1 ? `${calls.length} times` : "",
  }
}

/**
 * The folded line of the calls between two lines of the model, as T3 Code
 * sums them up: "Ran 5 commands", or "Read 1 file, edited `chat.ts` 7 times".
 * The parts go in a fixed order, the first with a capital letter.
 */
export function foldLine(calls: readonly OutlineCall[]): FoldPart[] {
  const by = new Map<CallKind, OutlineCall[]>()
  for (const call of calls) {
    const list = by.get(call.kind) ?? []
    list.push(call)
    by.set(call.kind, list)
  }
  const parts: FoldPart[] = []
  const reads = by.get("read") ?? []
  if (reads.length > 0) {
    const files = new Set(reads.flatMap((c) => c.paths))
    const unnamed = reads.filter((c) => c.paths.length === 0).length
    parts.push(
      counted(plural(files.size + unnamed, "read 1 file", "read # files")),
    )
  }
  // A Grep and a Glob both read as a search.
  const searches =
    (by.get("search")?.length ?? 0) + (by.get("list")?.length ?? 0)
  if (searches > 0) {
    parts.push(counted(plural(searches, "searched once", "searched # times")))
  }
  const edits = by.get("edit") ?? []
  if (edits.length > 0) parts.push(changed("edited", edits))
  const deletes = by.get("delete") ?? []
  if (deletes.length > 0) parts.push(changed("deleted", deletes))
  const runs = by.get("run")?.length ?? 0
  if (runs > 0) {
    parts.push(counted(plural(runs, "ran 1 command", "ran # commands")))
  }
  const skills = by.get("skill")?.length ?? 0
  if (skills > 0) {
    parts.push(counted(plural(skills, "used 1 skill", "used # skills")))
  }
  const tasks = by.get("task")?.length ?? 0
  if (tasks > 0) {
    parts.push(
      counted(
        plural(tasks, "updated the tasks 1 time", "updated the tasks # times"),
      ),
    )
  }
  // Any other tool by its name, in the order of its first call. A subagent
  // reads as one.
  const others = new Map<string, number>()
  for (const call of by.get("other") ?? []) {
    const name = call.group.toolName
    others.set(name, (others.get(name) ?? 0) + 1)
  }
  for (const [name, count] of others) {
    parts.push(
      counted(
        name === "Agent"
          ? plural(count, "ran 1 subagent", "ran # subagents")
          : count === 1
            ? `called ${name}`
            : `called ${name} ${count} times`,
      ),
    )
  }
  const recovered = calls.filter((c) => c.recovered).length
  if (recovered > 0) {
    parts.push({
      ...counted(
        plural(
          recovered,
          "recovered from 1 failure",
          "recovered from # failures",
        ),
      ),
      quiet: true,
    })
  }
  const [first] = parts
  if (first !== undefined) {
    parts[0] = {
      ...first,
      lead: first.lead.charAt(0).toUpperCase() + first.lead.slice(1),
    }
  }
  return parts
}

/* ------------------------------------------------------------------
   Tasks
------------------------------------------------------------------ */

export type TaskStatus = "pending" | "in_progress" | "completed"

export type OutlineTask = { id: string; subject: string; status: TaskStatus }

const TASK_ID = /#(\d+)/

function taskStatus(value: unknown): TaskStatus | null {
  return value === "pending" || value === "in_progress" || value === "completed"
    ? value
    : null
}

/** The task list of the run, as the TaskCreate and TaskUpdate calls left it. */
export function taskList(steps: readonly StreamStep[]): OutlineTask[] {
  const tasks = new Map<string, OutlineTask>()
  let next = 1
  for (const step of steps) {
    if (step.kind !== "tool" || step.isError) continue
    if (step.toolName === "TaskCreate") {
      const id = TASK_ID.exec(step.output ?? "")?.[1] ?? String(next)
      next = Math.max(next, Number(id)) + 1
      tasks.set(id, {
        id,
        subject: text(step.input?.subject) || `Task ${id}`,
        status: "pending",
      })
    } else if (step.toolName === "TaskUpdate") {
      const id = String(step.input?.taskId ?? "")
      // Claude Code removes a task with the status "deleted".
      if (step.input?.status === "deleted") {
        tasks.delete(id)
        continue
      }
      const task = tasks.get(id)
      const status = taskStatus(step.input?.status)
      if (task !== undefined && status !== null) {
        tasks.set(id, { ...task, status })
      }
    }
  }
  return [...tasks.values()]
}

/* ------------------------------------------------------------------
   The outline
------------------------------------------------------------------ */

/** One call of the outline: a call group of one, with its class. */
export type OutlineCall = CallClass & {
  group: CallGroup
  step: StreamStep
  turn: Turn
  /** The call failed, and the run went on. */
  recovered: boolean
  /** The time that the call waited for the owner. */
  waitedMs: number
  /**
   * The time of the call from the start of its step, so the time that the
   * model took to write a long input counts. Waits are left out. The fold
   * line and the long-call bar use it.
   */
  ms: number
  /**
   * The execution of the call only, the span of its live timer, so the
   * duration in its row does not jump at the end. 0 until the result.
   */
  runMs: number
}

/** A call, or a thought of the model, under a line of the model. */
export type OutlineEntry =
  | ({ kind: "call" } & { call: OutlineCall })
  | { kind: "thinking"; step: StreamStep; turn: Turn }

export type OutlineSection = {
  /** `section-<first step>`. */
  id: string
  /** The line of the model that starts it. Null for the calls before one. */
  text: { step: StreamStep; turn: Turn } | null
  /** When it started, from the start of the run, waits left out. */
  atMs: number
  entries: OutlineEntry[]
  /** Each call that ended, in order. */
  calls: OutlineCall[]
  /** The calls that run now. */
  running: OutlineCall[]
  /** The calls of `calls` that took `LONG_CALL_MS` or more. */
  long: OutlineCall[]
  /** The sum of the times of its calls. */
  callMs: number
  /** The section is the last one of a live run. */
  active: boolean
}

export type OutlineChapter = {
  /** `chapter-<first step>`. */
  id: string
  kind: "explore" | "tasks" | "wrap-up"
  title: string
  /** The tasks that the chapter started or finished. */
  tasks: OutlineTask[]
  sections: OutlineSection[]
  atMs: number
  durationMs: number
  /** The calls that ended. A call that runs counts when it ends. */
  calls: number
  /** The files that its calls changed or deleted. */
  files: number
  recovered: number
  waitedMs: number
  /** The chapter is the last one of a live run. */
  active: boolean
}

export type Outline = {
  sections: OutlineSection[]
  /** Null when the run has no task list. */
  chapters: OutlineChapter[] | null
  /** The time of the run, waits left out. */
  totalMs: number
  /** The longest call, for the time bars. */
  longestMs: number
  /** The calls that ended. A call that runs counts when it ends. */
  calls: number
  /** The folder that the commands start in. */
  folder: string | null
}

export type OutlineInput = {
  turns: readonly ReplyTurn[]
  /** The waits of the run. Unset: the waits that the turns carry. */
  waits?: readonly Wait[]
  now: number
  live: boolean
  /**
   * The reply after the work started, so the agent went on past each error
   * of the work. Unset: no reply yet.
   */
  replied?: boolean
}

type Flat =
  | { kind: "text"; step: StreamStep; turn: Turn }
  | { kind: "thinking"; step: StreamStep; turn: Turn }
  | {
      kind: "call"
      step: StreamStep
      turn: Turn
      group: CallGroup
      failed: boolean
    }

function maxOf(values: (number | null)[]): number | null {
  const known = values.filter((v): v is number => v !== null)
  return known.length === 0 ? null : Math.max(...known)
}

function stepStart(step: StreamStep): number | null {
  return step.openedAt ?? step.startedAt ?? step.inputAt
}

function stepEnd(step: StreamStep): number | null {
  return maxOf([
    step.resultAt,
    step.usageAt,
    step.inputAt,
    step.openedAt,
    step.startedAt !== null && step.durationMs !== null
      ? step.startedAt + step.durationMs
      : null,
  ])
}

/** The steps in their order, each call as a group of one. */
function flatten(turns: readonly ReplyTurn[]): Flat[] {
  const out: Flat[] = []
  for (const { turn, failedStep } of turns) {
    const byStep = new Map<number, CallGroup>()
    for (const group of turn.calls) {
      if (group.each.length > 0) {
        for (const one of group.each) {
          const [only] = one.steps
          if (only !== undefined)
            byStep.set(only.step, { ...one, apart: group.apart })
        }
      } else {
        const [only] = group.steps
        if (only !== undefined) byStep.set(only.step, group)
      }
    }
    for (const step of turn.steps) {
      if (step.kind === "text") {
        if (step.text.trim() !== "" || step.status === "running") {
          out.push({ kind: "text", step, turn })
        }
      } else if (step.kind === "thinking") {
        if (step.text.trim() !== "" || step.status === "running") {
          out.push({ kind: "thinking", step, turn })
        }
      } else {
        // The result call hands the result over. It is no work to show.
        if (step.toolName === RESULT_TOOL) continue
        const group = byStep.get(step.step)
        if (group !== undefined) {
          out.push({
            kind: "call",
            step,
            turn,
            group,
            failed: step.step === failedStep,
          })
        }
      }
    }
  }
  return out
}

/** Where a new chapter starts, and what kind it is. */
function chapterCuts(
  flat: readonly Flat[],
): Map<number, OutlineChapter["kind"]> {
  const cuts = new Map<number, OutlineChapter["kind"]>()
  const status = new Map<string, TaskStatus>()
  let created = 0
  let current: OutlineChapter["kind"] = "explore"
  // A task finished, so the next start of a task, or the next work that is
  // not a task call, opens a new chapter.
  let pending = false
  for (const item of flat) {
    const tool = item.kind === "call" ? item.step.toolName : null
    if (tool === "TaskCreate") {
      created++
      status.set(String(created), "pending")
      continue
    }
    if (tool === "TaskUpdate" && item.kind === "call") {
      const id = String(item.step.input?.taskId ?? "")
      const next = taskStatus(item.step.input?.status)
      if (next === null || item.step.isError) continue
      if (next === "in_progress" && (current !== "tasks" || pending)) {
        cuts.set(item.step.step, "tasks")
        current = "tasks"
        pending = false
      }
      status.set(id, next)
      if (next === "completed" && current === "tasks") pending = true
      continue
    }
    if (pending) {
      const allDone =
        status.size > 0 && [...status.values()].every((s) => s === "completed")
      current = allDone ? "wrap-up" : "tasks"
      cuts.set(item.step.step, current)
      pending = false
    }
  }
  return cuts
}

function waitedIn(
  from: number | null,
  to: number | null,
  waits: readonly Wait[],
  now: number,
): number {
  if (from === null) return 0
  const end = to ?? now
  let ms = 0
  for (const wait of waits) {
    // An open wait holds all of the span after its start, as in `activeMs`.
    const overlap = Math.min(end, wait.to ?? end) - Math.max(from, wait.from)
    if (overlap > 0) ms += overlap
  }
  return ms
}

/** The outline of the work of one reply. */
export function buildOutline(input: OutlineInput): Outline {
  const { turns, now, live, replied = false } = input
  const waits = input.waits ?? turns[0]?.turn.waits ?? []
  const flat = flatten(turns)
  const allSteps = turns.flatMap((t) => t.turn.steps)
  const lastStep = Math.max(...allSteps.map((s) => s.step))
  const folder = workFolder(allSteps)
  const starts = allSteps
    .map(stepStart)
    .filter((at): at is number => at !== null)
  const runStart = starts.length === 0 ? null : Math.min(...starts)
  const runEnd = live ? now : maxOf(allSteps.map(stepEnd))
  const offset = (at: number | null) =>
    at === null || runStart === null ? 0 : activeMs(runStart, at, waits)
  const totalMs =
    runStart === null || runEnd === null ? 0 : activeMs(runStart, runEnd, waits)

  const toCall = (item: Extract<Flat, { kind: "call" }>): OutlineCall => {
    const { step, group, turn } = item
    const errored = step.isError || step.status === "error"
    const sort = classifyCall(step, folder)
    return {
      ...sort,
      paths: ownPaths(sort.paths, folder),
      group,
      step,
      turn,
      // While the run is live, the agent recovered only once a later step
      // or the reply started. Before that, the error can still end the run,
      // so the line would say "recovered" for a few frames before the
      // failure shows.
      recovered:
        errored && !item.failed && (!live || replied || step.step < lastStep),
      waitedMs:
        step.approval === null
          ? 0
          : waitedIn(stepStart(step), step.resultAt, waits, now),
      ms: callTime(step, group, waits),
      runMs: runTime(step, group, waits),
    }
  }

  // Sections: a line of the model starts one.
  const sections: OutlineSection[] = []
  const sectionOf = new Map<number, OutlineSection>()
  // `open` sets it, so a plain `let` would narrow to null in the loop.
  const tip = { section: null as OutlineSection | null }
  const cuts = chapterCuts(flat)
  const open = (first: StreamStep, textItem: OutlineSection["text"]) => {
    const section: OutlineSection = {
      id: `section-${first.step}`,
      text: textItem,
      atMs: offset(stepStart(first)),
      entries: [],
      calls: [],
      running: [],
      long: [],
      callMs: 0,
      active: false,
    }
    sections.push(section)
    tip.section = section
    return section
  }
  // The thinking that starts a turn goes with the line that the turn writes
  // after it.
  let awaiting: OutlineSection | null = null
  const leadsText = (index: number): boolean => {
    const item = flat[index]
    if (item === undefined || flat[index - 1]?.turn === item.turn) return false
    for (const next of flat.slice(index + 1)) {
      if (next.turn !== item.turn) return false
      if (next.kind === "text") return true
      if (next.kind !== "thinking") return false
    }
    return false
  }
  for (const [index, item] of flat.entries()) {
    // A new chapter starts a new section, so no section spans two chapters.
    const cut = cuts.has(item.step.step)
    if (item.kind === "text") {
      const textItem = { step: item.step, turn: item.turn }
      if (awaiting !== null && awaiting === tip.section && !cut) {
        awaiting.text = textItem
        sectionOf.set(item.step.step, awaiting)
      } else {
        sectionOf.set(item.step.step, open(item.step, textItem))
      }
      awaiting = null
      continue
    }
    if (item.kind === "thinking" && leadsText(index)) {
      awaiting = open(item.step, null)
    } else if (item.kind !== "thinking") {
      awaiting = null
    }
    const current =
      cut || tip.section === null ? open(item.step, null) : tip.section
    sectionOf.set(item.step.step, current)
    if (item.kind === "thinking") {
      current.entries.push({
        kind: "thinking",
        step: item.step,
        turn: item.turn,
      })
      continue
    }
    const call = toCall(item)
    current.entries.push({ kind: "call", call })
    if (item.step.status === "running") {
      current.running.push(call)
      continue
    }
    current.calls.push(call)
    current.callMs += call.ms
    if (call.ms >= LONG_CALL_MS) current.long.push(call)
  }
  const last = sections.at(-1)
  if (live && last !== undefined) last.active = true

  // The calls that ended. A call that runs counts when it ends, as the line
  // of its fold does (live run stability spec 4.3), so the two numbers agree.
  const callCount = sections.reduce((n, s) => n + s.calls.length, 0)
  const longestMs = Math.max(
    LONG_CALL_MS,
    ...sections.flatMap((s) => s.calls.map((c) => c.ms)),
  )

  // Chapters, from the cuts. A run with no task list has none.
  const tasks = taskList(allSteps)
  if (tasks.length === 0) {
    return {
      sections,
      chapters: null,
      totalMs,
      longestMs,
      calls: callCount,
      folder,
    }
  }
  type Draft = {
    kind: OutlineChapter["kind"]
    first: StreamStep
    sections: OutlineSection[]
  }
  const drafts: Draft[] = []
  for (const item of flat) {
    const kind = cuts.get(item.step.step)
    const target = sectionOf.get(item.step.step)
    if (kind !== undefined || drafts.length === 0) {
      drafts.push({ kind: kind ?? "explore", first: item.step, sections: [] })
    }
    const draft = drafts.at(-1)
    if (
      draft !== undefined &&
      target !== undefined &&
      draft.sections.at(-1) !== target
    ) {
      // A section that the thinking before a cut opened moves to the new
      // chapter with its line.
      const before = drafts.at(-2)
      if (before?.sections.at(-1) === target) before.sections.pop()
      draft.sections.push(target)
    }
  }
  // The status of each task through the run, to find what each chapter did.
  const subjects = new Map(tasks.map((t) => [t.id, t.subject]))
  const chapters = drafts.map((draft, index): OutlineChapter => {
    const next = drafts[index + 1]
    const start = stepStart(draft.first)
    const end = next !== undefined ? stepStart(next.first) : runEnd
    const atMs = offset(start)
    const durationMs =
      start === null || end === null ? 0 : activeMs(start, end, waits)
    const calls = draft.sections.flatMap((s) => [...s.calls, ...s.running])
    // The counts of the chapter cover the calls that ended, as its call
    // count does. The tasks below also read the calls that run.
    const ended = draft.sections.flatMap((s) => s.calls)
    const files = new Set(
      ended
        .filter((c) => c.kind === "edit" || c.kind === "delete")
        .flatMap((c) => c.paths),
    )
    // The tasks that the chapter finished, then the ones it started that
    // run on.
    const done: string[] = []
    const started: string[] = []
    for (const call of calls) {
      if (call.step.toolName !== "TaskUpdate" || call.step.isError) continue
      const id = String(call.step.input?.taskId ?? "")
      const status = taskStatus(call.step.input?.status)
      if (status === "completed" && !done.includes(id)) done.push(id)
      if (status === "in_progress" && !started.includes(id)) started.push(id)
    }
    const finalStatus = new Map(tasks.map((t) => [t.id, t.status]))
    const ids = [
      ...done,
      ...started.filter(
        (id) => !done.includes(id) && finalStatus.get(id) === "in_progress",
      ),
    ]
    const own = ids.flatMap((id): OutlineTask[] => {
      const subject = subjects.get(id)
      if (subject === undefined) return []
      return [
        {
          id,
          subject,
          status: done.includes(id) ? "completed" : "in_progress",
        },
      ]
    })
    const title =
      draft.kind === "explore"
        ? "Explore and plan"
        : draft.kind === "wrap-up"
          ? "Wrap up"
          : (own[0]?.subject ??
            tasks.find((t) => t.status === "in_progress")?.subject ??
            "Work on the tasks")
    return {
      id: `chapter-${draft.first.step}`,
      kind: draft.kind,
      title,
      tasks: draft.kind === "tasks" ? own : [],
      sections: draft.sections,
      atMs,
      durationMs,
      calls: ended.length,
      files: files.size,
      recovered: ended.filter((c) => c.recovered).length,
      waitedMs: waitedIn(
        start,
        next === undefined ? (live ? now : runEnd) : stepStart(next.first),
        waits,
        now,
      ),
      active: live && next === undefined,
    }
  })
  return { sections, chapters, totalMs, longestMs, calls: callCount, folder }
}

/** "4:07", or "1:02:07" past an hour: a time from the start of the run. */
export function clockLabel(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = String(secs % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}
