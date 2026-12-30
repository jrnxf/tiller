// The terminal block and the diff block of a tool step as plain data (M4 8,
// E1 and E2): how a command ended, where its output was cut, and the lines
// of a diff with the line numbers of the new file. The run view picks a
// block from the output format of the tool, never from its name. No React
// and no DOM, so `bun test` covers it.
import { toolArgument, type Json } from "../protocol"
import { callPhase, type ApiJsonObject, type StreamStep } from "./run-stream"

// The summary of a thread picks its argument with the same function
// (protocol spec 5.17), so it lives in the protocol.
export { toolArgument }

/* ------------------------------------------------------------------
   The terminal block
------------------------------------------------------------------ */

/** How a command ended, or that it has not ended. */
export type TerminalEnd =
  | { kind: "running" }
  | { kind: "exit"; code: number }
  /** Killed at its time limit. It has no exit code. */
  | { kind: "timeout"; limitSec: number }
  /**
   * `claude` moved the command to the background: at its time limit
   * (`limitSec`), or at its start. It goes on there, and writes its output
   * to `log` in the container.
   */
  | { kind: "background"; limitSec: number | null; log: string }
  /** Killed when the host or its container stopped. It has no exit code. */
  | { kind: "interrupted" }
  /** The run ended before the command did, so the call has no result. */
  | { kind: "stopped" }
  /** The result does not say how the command ended. */
  | { kind: "unknown" }

export type TerminalCut =
  /** A live output over the cap of the page: its start is gone. */
  | { at: "start" }
  /** No output came with the end of the command, so none shows. */
  | { at: "all" }
  /**
   * A result over the cap of the model: its middle is gone. `log` is the
   * file with the full output. The counts are the characters that the model
   * got before and after the cut.
   */
  | { at: "middle"; log: string; headChars: number; tailChars: number }
  /**
   * A result that `claude` kept only the start of: its end is gone. `log`
   * is the file with the full output.
   */
  | { at: "end"; log: string; headChars: number }

export type TerminalView = {
  command: string
  end: TerminalEnd
  /** The output, or the part before the cut of a result. */
  head: string
  /** The part after the cut of a result. */
  tail: string | null
  cut: TerminalCut | null
  /** The output as the model got it, for the copy button. */
  text: string
}

/**
 * The command of a call with a terminal block: the `command` field of its
 * input, else its first plain value.
 */
export function commandOf(input: ApiJsonObject | null): string {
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

/**
 * The command for a tool line: its first line, and a mark for more lines,
 * with no `cd` in front.
 */
export function commandLine(command: string): string {
  const [first = "", ...more] = stripCd(command).split("\n")
  return more.length > 0 ? `${first} …` : first
}

// The start of a `cd <folder> &&` that is not complete yet: once it is,
// stripCd takes it away.
const OPEN_CD =
  /^\s*(?:c|cd(?:[ \t]+(?:"[^"]*"?|'[^']*'?|[^\s;&|"']+)?[ \t]*&?)?)$/

/**
 * The command line of a Bash call while the model writes it: the line that
 * `commandLine` gives for the whole command, as far as it goes. A `cd` in
 * front shows nothing until its `&&` or `;` comes, so the text only grows.
 */
export function partialCommandLine(command: string): string {
  return OPEN_CD.test(stripCd(command)) ? "" : commandLine(command)
}

/**
 * True while the model writes the command of a Bash call and the call has
 * no text to show yet. The live view keeps "Thinking" then, not an empty
 * row. Any other call shows its name while the model writes its input.
 */
export function writesUnseen(step: StreamStep): boolean {
  return (
    step.kind === "tool" &&
    step.toolName === "Bash" &&
    callPhase(step) === "writing" &&
    // Once the command showed text, it keeps it: no need to read it again.
    step.commandShownAt === null &&
    partialCommandLine(step.partialCommand ?? "") === ""
  )
}

// The first sentence of the result of a command, as the `shell.run` tool wrote
// it. A text that fits none of them shows whole, with no pill.
const exitHead = /^Exit code (-?\d+) after [\d.]+ s\./
const timeoutHead =
  /^The command was killed after (\d+) s, at its time limit\. Its output so far:/
const lostHead =
  /^The command was killed when the host or its container stopped\.[^\n]* Its output so far:/
const noOutput = " It wrote no output."
// The line where the middle of a long output was cut.
const cutLine =
  /\n\[The middle of the output is cut here\. The full output is in ([^\]\n]+)\]\n/

function resultParts(text: string): { end: TerminalEnd; output: string } {
  const exit = exitHead.exec(text)
  const timeout = exit ? null : timeoutHead.exec(text)
  const lost = exit || timeout ? null : lostHead.exec(text)
  const head = exit ?? timeout ?? lost
  if (head === null) return { end: { kind: "unknown" }, output: text }
  const rest = text.slice(head[0].length)
  // The output starts on the line after the sentence.
  if (rest !== noOutput && !rest.startsWith("\n")) {
    return { end: { kind: "unknown" }, output: text }
  }
  const end: TerminalEnd = exit
    ? { kind: "exit", code: Number(exit[1]) }
    : timeout
      ? { kind: "timeout", limitSec: Number(timeout[1]) }
      : { kind: "interrupted" }
  return { end, output: rest === noOutput ? "" : rest.slice(1) }
}

// An output ends with a line end. The block needs no empty last line.
const withoutLineEnd = (text: string) => text.replace(/\n$/, "")

/** The terminal block of a tool step: live while it runs, then its result. */
export function terminalView(step: StreamStep): TerminalView {
  const command = stripCd(commandOf(step.input))
  if (step.output === null) {
    const live = step.liveOutput ?? ""
    const capped = step.liveCut
    // The cap can fall in the middle of a line. That line is left out.
    const text = capped ? live.slice(live.indexOf("\n") + 1) : live
    return {
      command,
      end: { kind: step.status === "running" ? "running" : "stopped" },
      head: withoutLineEnd(text),
      tail: null,
      cut: capped ? { at: "start" } : null,
      text,
    }
  }
  const { end, output } = resultParts(step.output)
  const cut = cutLine.exec(output)
  if (cut === null) {
    return {
      command,
      end,
      head: withoutLineEnd(output),
      tail: null,
      cut: null,
      text: output,
    }
  }
  const head = output.slice(0, cut.index)
  const tail = output.slice(cut.index + cut[0].length)
  return {
    command,
    end,
    head,
    tail: withoutLineEnd(tail),
    cut: {
      at: "middle",
      log: cut[1] ?? "",
      headChars: head.length,
      tailChars: tail.length,
    },
    text: output,
  }
}

/* ------------------------------------------------------------------
   The diff block
------------------------------------------------------------------ */

/**
 * A line of a diff. `line` is its number in the new file, and `oldLine` its
 * number in the old file. A line after a cut has null for both, because its
 * numbers are not known. A diff note names lines with them (notes spec 5.4).
 */
export type DiffLine =
  | { kind: "same"; text: string; line: number | null; oldLine: number | null }
  | { kind: "added"; text: string; line: number | null }
  /** A removed line has no line in the new file. */
  | { kind: "removed"; text: string; line: null; oldLine: number | null }
  /** Lines that the diff leaves out, between two changed parts. */
  | { kind: "gap" }
  /** The middle of a long diff, which the model did not get. */
  | { kind: "cut" }
  /** A remark of the diff, as "No newline at end of file". */
  | { kind: "note"; text: string }

export type DiffView = {
  path: string
  /** Null for a cut diff: its lines are not all here. */
  added: number | null
  removed: number | null
  lines: DiffLine[]
}

const hunkHead = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/
const diffCutLine = /^\[The middle of the output is cut here\./

/** The lines of the changed parts of a diff: the rows from the first `@@`. */
export type Hunks = {
  lines: DiffLine[]
  added: number
  removed: number
  /** True when the middle of the diff is cut: its counts are not all here. */
  cut: boolean
}

/** Null when the rows do not start with a hunk head. */
export function parseHunks(rows: readonly string[]): Hunks | null {
  if (!hunkHead.test(rows[0] ?? "")) return null
  const lines: DiffLine[] = []
  let added = 0
  let removed = 0
  let cut = false
  // The numbers of the next line of the new and of the old file. Null after
  // a cut, until the next changed part states its first lines.
  let next: number | null = null
  let nextOld: number | null = null
  for (const row of rows) {
    const hunk = hunkHead.exec(row)
    // The first row after a cut can start in the middle of a line, so its
    // first character is not a mark. It shows as it is.
    const partial = lines.at(-1)?.kind === "cut"
    if (hunk !== null) {
      if (lines.length > 0 && lines.at(-1)?.kind !== "cut") {
        lines.push({ kind: "gap" })
      }
      nextOld = Number(hunk[1])
      next = Number(hunk[2])
    } else if (partial) {
      lines.push({ kind: "same", text: row, line: null, oldLine: null })
    } else if (diffCutLine.test(row)) {
      lines.push({ kind: "cut" })
      cut = true
      next = null
      nextOld = null
    } else if (row.startsWith("\\")) {
      lines.push({ kind: "note", text: row.slice(1).trim() })
    } else if (row.startsWith("-")) {
      lines.push({
        kind: "removed",
        text: row.slice(1),
        line: null,
        oldLine: nextOld,
      })
      removed += 1
      if (nextOld !== null) nextOld += 1
    } else if (row.startsWith("+")) {
      lines.push({ kind: "added", text: row.slice(1), line: next })
      added += 1
      if (next !== null) next += 1
    } else {
      // A context line may have lost its leading space.
      const text = row.startsWith(" ") ? row.slice(1) : row
      lines.push({ kind: "same", text, line: next, oldLine: nextOld })
      if (next !== null) next += 1
      if (nextOld !== null) nextOld += 1
    }
  }
  return { lines, added, removed, cut }
}

/**
 * The diff block of a tool step, from a result that is a unified diff of
 * one file. Null for any other text, as "nothing changed": the generic block
 * shows that.
 */
export function diffView(step: StreamStep): DiffView | null {
  if (step.output === null) return null
  const rows = step.output.replace(/\n$/, "").split("\n")
  const [oldFile, newFile, ...body] = rows
  if (!oldFile?.startsWith("--- ") || !newFile?.startsWith("+++ ")) return null
  const hunks = parseHunks(body)
  if (hunks === null) return null
  return {
    // jsdiff puts a tab and a header after the name when it has one.
    path: newFile.slice(4).split("\t")[0] ?? "",
    added: hunks.cut ? null : hunks.added,
    removed: hunks.cut ? null : hunks.removed,
    lines: hunks.lines,
  }
}

/* ------------------------------------------------------------------
   The whole text of a cut (protocol issue 15)
------------------------------------------------------------------ */

/** A part of a step that the runner can cut. */
export type CutPart = "output" | "input" | "text"

/**
 * The files that hold the whole strings of one part of a step: one for an
 * output or a text, one for each cut string of an input. A cut with no file
 * (`file: null`), or with an id that is not a hash, has none, and keeps its
 * cut text. Null when no cut of the
 * part has a file: then the part shows no action.
 */
export function wholeFiles(step: StreamStep, part: CutPart): string[] | null {
  const files = (step.cuts ?? []).flatMap((cut) =>
    cut.path[0] === part && isFileId(cut.file) ? [cut.file] : [],
  )
  return files.length === 0 ? null : files
}

/**
 * Whether `file` names a file of the runner: the hash of its bytes, 64 hex
 * characters. Another id is never fetched, as no runner holds it.
 */
export function isFileId(file: string | null): file is string {
  return file !== null && /^[0-9a-f]{64}$/.test(file)
}

/** A copy of `value` with `text` at `path`. A path that leads nowhere changes nothing. */
function putAt(
  value: Json,
  path: readonly (string | number)[],
  text: string,
): Json {
  const [key, ...rest] = path
  if (key === undefined) return typeof value === "string" ? text : value
  if (Array.isArray(value) && typeof key === "number" && key < value.length) {
    const copy = [...value]
    copy[key] = putAt(value[key] ?? null, rest, text)
    return copy
  }
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof key === "string" &&
    key in value
  ) {
    return { ...value, [key]: putAt(value[key] ?? null, rest, text) }
  }
  return value
}

/**
 * The step with the whole strings of one part in place of the cut ones.
 * `texts` maps a file id to its whole text. A cut whose text is not there
 * keeps its cut string.
 */
export function withWholeText(
  step: StreamStep,
  part: CutPart,
  texts: ReadonlyMap<string, string>,
): StreamStep {
  let next = step
  for (const cut of step.cuts ?? []) {
    if (cut.path[0] !== part || cut.file === null) continue
    const text = texts.get(cut.file)
    if (text === undefined) continue
    if (part === "output" && cut.path.length === 1) {
      next = { ...next, output: text }
    } else if (part === "text" && cut.path.length === 1) {
      next = { ...next, text }
    } else if (part === "input" && next.input !== null) {
      const input = putAt(next.input, cut.path.slice(1), text)
      if (typeof input === "object" && input !== null && !Array.isArray(input))
        next = { ...next, input }
    }
  }
  return next
}
