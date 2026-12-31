// The blocks of a call of a built-in tool of `claude` (M4 8, E1). This file
// reads the input and the result as `claude` 2.1.332 writes them: the
// terminal block of Bash, the diff block of Edit and Write, and the argument
// of the tool line. No React and no DOM, so `bun test` covers it.
import { createTwoFilesPatch } from "diff"

import { plainText, STEP_ARGUMENT_KEYS, type Json } from "../protocol"
import {
  diffView,
  terminalView,
  type DiffView,
  type TerminalEnd,
  type TerminalView,
} from "./steps"

import type { ApiJsonObject, StreamStep } from "./run-stream"

/**
 * True for a step of a built-in tool whose result this file reads. A defined
 * tool has a dotted name, as `pr.open`, so it never matches.
 */
export function isBuiltinStep(step: StreamStep): boolean {
  return (
    step.toolName !== null && Object.hasOwn(builtinArgumentKeys, step.toolName)
  )
}

// The field of the input that the tool line shows, by tool: the keys of the
// protocol, so `latestEvent` names the same argument.
const builtinArgumentKeys = STEP_ARGUMENT_KEYS

const text = (value: Json | undefined): string | null =>
  typeof value === "string" ? value : null

/**
 * The argument of the tool line of a built-in call: the command, the path,
 * the pattern or the skill. Null for any other tool.
 */
export function builtinArgument(
  toolName: string | null,
  input: ApiJsonObject | null,
): string | null {
  const keys =
    toolName !== null && Object.hasOwn(builtinArgumentKeys, toolName)
      ? builtinArgumentKeys[toolName]
      : undefined
  if (keys === undefined || input === null) return null
  for (const key of keys) {
    const value = text(input[key])
    if (value !== null && value !== "") return value
  }
  return null
}

/**
 * The subagent and the task of an Agent call: `subagent_type` and
 * `description` of its input. Either can be absent.
 */
export function agentCall(input: ApiJsonObject | null): {
  name: string | null
  task: string | null
} {
  const value = (key: string) => {
    const field = input === null ? null : text(input[key])
    return field === null || field === "" ? null : field
  }
  return { name: value("subagent_type"), task: value("description") }
}

/* ------------------------------------------------------------------
   Bash
------------------------------------------------------------------ */

// A failed command: `Exit code N` is the first line of the result, before
// its stderr and stdout, or the last line, after its output.
const exitFirst = /^Exit code (-?\d+)(?:\n|$)/
const exitLast = /(?:^|\n)Exit code (-?\d+)$/
const aborted = "<error>Command was aborted before completion</error>"
// The note of a command that `claude` moved to the background: at its time
// limit, or at its start with run_in_background.
const movedAtLimit =
  /(?:^|\n)Command did not complete within its (\d+)s timeout and was moved to the background \(ID: [^)]*\)\. Output is being written to: (\S+?)\.(?:\n|$)/
const startedInBackground =
  /^Command running in background with ID: [^.]*\. Output is being written to: (\S+?)\.(?:\n|$)/
// An output over BASH_MAX_OUTPUT_LENGTH: `claude` keeps it in a file and
// gives the model its start and end, or its start only.
const persisted =
  /^\s*(?:<persisted-output>\n)?(?:Output too large \([^)\n]*\)\. Full output saved to: |Output exceeded the [^\n]* persist limit; only the first [^\n]* were saved to: )([^\n]+)\n\n?Preview \((?:start and end|first [^)\n]*)\):\n([\s\S]*?)\n?(?:<\/persisted-output>)?\s*$/
const omitted = /\n\[… [^\]\n]* omitted …\]\n/

const withoutLineEnd = (value: string) => value.replace(/\n$/, "")

/**
 * The terminal block of a Bash call. While it runs, the live branch of
 * `terminalView`. After, its result as `claude` writes it.
 */
export function bashView(step: StreamStep): TerminalView {
  if (step.output === null) return terminalView(step)
  const command = text(step.input?.command) ?? ""
  const whole = plainText(step.output)
  let output = whole
  let end: TerminalEnd = { kind: "exit", code: 0 }

  if (step.isError) {
    const first = exitFirst.exec(output)
    const last = first === null ? exitLast.exec(output) : null
    const exit = first ?? last
    // A failed call that says exit 0 holds a line of the output, not a line
    // of `claude`.
    if (exit !== null && Number(exit[1]) !== 0) {
      end = { kind: "exit", code: Number(exit[1]) }
      output = first
        ? output.slice(first[0].length)
        : output.slice(0, exit.index)
    } else {
      end = { kind: "unknown" }
    }
  }
  if (output.endsWith(aborted)) {
    end = { kind: "stopped" }
    output = output.slice(0, -aborted.length)
  }
  const moved = movedAtLimit.exec(output)
  const background = moved === null ? startedInBackground.exec(output) : null
  if (moved !== null) {
    end = {
      kind: "background",
      limitSec: Number(moved[1]),
      log: moved[2] ?? "",
    }
    output =
      output.slice(0, moved.index) + output.slice(moved.index + moved[0].length)
  } else if (background !== null) {
    end = { kind: "background", limitSec: null, log: background[1] ?? "" }
    output = output.slice(background[0].length)
  }

  const cut = persisted.exec(output)
  if (cut === null) {
    return {
      command,
      end,
      head: withoutLineEnd(output),
      tail: null,
      cut: null,
      text: whole,
    }
  }
  const preview = cut[2] ?? ""
  const mark = omitted.exec(preview)
  // A preview of the first part has no mark: the end of the output is gone.
  if (mark === null && !cut[0].includes("Preview (start and end)")) {
    return {
      command,
      end,
      head: withoutLineEnd(preview),
      tail: null,
      cut: { at: "end", log: cut[1] ?? "", headChars: preview.length },
      text: whole,
    }
  }
  const head = mark === null ? preview : preview.slice(0, mark.index)
  const tail = mark === null ? "" : preview.slice(mark.index + mark[0].length)
  return {
    command,
    end,
    head: withoutLineEnd(head),
    tail: withoutLineEnd(tail),
    cut: {
      at: "middle",
      log: cut[1] ?? "",
      headChars: head.length,
      tailChars: tail.length,
    },
    text: whole,
  }
}

/* ------------------------------------------------------------------
   Edit and Write
------------------------------------------------------------------ */

// An end with no line end would add a note line to each side of a diff.
function withLineEnd(value: string): string {
  return value === "" || value.endsWith("\n") ? value : `${value}\n`
}

/**
 * The diff block of an Edit or Write call. The diff of the result comes
 * first: it has the line numbers of both files. With none (an older runner,
 * a new file, a diff over the cap), the diff comes from the input. Then an
 * Edit knows only its snippet, so its lines have no number, and a Write
 * shows the whole file as added. Null for a call with no input yet, and for
 * any other tool.
 */
export function builtinDiff(
  step: StreamStep,
): { view: DiffView; text: string } | null {
  const input = step.input
  const path = text(input?.file_path)
  if (input === null || path === null) return null
  let before: string
  let after: string
  if (step.toolName === "Edit") {
    const oldText = text(input.old_string)
    const newText = text(input.new_string)
    if (oldText === null || newText === null) return null
    before = oldText
    after = newText
  } else if (step.toolName === "Write") {
    const content = text(input.content)
    if (content === null) return null
    before = ""
    after = content
  } else {
    return null
  }
  // The result diff holds the true lines of the file, with the numbers of
  // both sides. The input knows only its snippet.
  if (step.resultDiff !== undefined) {
    const body = `--- ${path}\n+++ ${path}\n${step.resultDiff}`
    const view = diffView({ ...step, output: body })
    if (view !== null) return { view: { ...view, path }, text: body }
  }
  const patch = createTwoFilesPatch(
    path,
    path,
    withLineEnd(before),
    withLineEnd(after),
    "",
    "",
    {
      context: 3,
    },
  )
  // jsdiff starts with a line of `=` when the names are the same.
  const body = patch.slice(patch.indexOf("--- "))
  const view = diffView({ ...step, output: body })
  if (view === null) return null
  if (step.toolName === "Edit") {
    // The diff is of the snippet, so its numbers are no lines of the file.
    view.lines = view.lines.map((line) => {
      if ("oldLine" in line) return { ...line, line: null, oldLine: null }
      return "line" in line ? { ...line, line: null } : line
    })
    // With replace_all, `claude` changed each place of the snippet, and the
    // input does not say how many, so the call shows no counts.
    if (input.replace_all === true) {
      view.added = null
      view.removed = null
    }
  }
  if (step.toolName === "Write") view.removed = 0
  return { view: { ...view, path }, text: body }
}
