// The parts of a fixture thread: each entry as the runner writes it, with
// its turn and its time. A time is ms before the fake source starts, so a
// running step has run for a known time when the page opens.
import type {
  BranchOf,
  Capabilities,
  PlaceChanges,
  ThreadState,
} from "@jrnxf/tiller/chat/protocol"

import type { FakeGaps } from "../store"

export type Body = { type: string } & Record<string, unknown>

export type Line = { turn?: string; ago: number; event: Body }

export type FakeFixture = {
  id: string
  /** The `thread.start` event, less its type and runner. */
  start: {
    title?: string
    place: { repository?: string; branch?: string; folder?: string }
    provider: string
    model: string
    permissionMode: string
    /** The parent thread, for a child thread. */
    parent?: string
    /** The thread that it is a branch of, for a branch. */
    branchOf?: BranchOf
  }
  /**
   * When the thread started, for a branch: it is newer than the entries that
   * it copied. Unset: with its first line.
   */
  startedAgo?: number
  /** Each entry after `thread.start`, oldest first. */
  lines: Line[]
  state: ThreadState["state"]
  /**
   * The gap fields of desktop shell spec 5.24 that the log does not give:
   * the time of the state, the pull requests and the place. Times are ms,
   * from `now`, the start of the fake source. The store reads the latest
   * event, the last result, the limit and the card answer from the log.
   * The list paths put them on the summary of the thread.
   */
  gaps?: (now: number) => FakeGaps
  /** Controls that differ from those of a runner thread. */
  can?: Partial<Capabilities>
  /** Why a control is off, as the `session` frame says it. */
  reason?: string
  /** The changes of the place, as the runner reads them from git. */
  changes?: PlaceChanges
  /** Files that the source holds, as the file of a cut entry. */
  files?: { id: string; name: string; text: string; type?: string }[]
}

/** ms before the start: `ago(4, 10)` is 4m 10s ago. */
export function ago(minutes: number, seconds = 0): number {
  return (minutes * 60 + seconds) * 1000
}

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

export const MODEL = "claude-opus-5-5"

export function message(turn: string, at: number, text: string): Line {
  return { turn, ago: at, event: { type: "user.message", text } }
}

export function runStart(turn: string, at: number): Line {
  return {
    turn,
    ago: at,
    event: {
      type: "run.start",
      model: MODEL,
      tools: ["Read", "Edit", "Bash", "Grep"],
      sessionId: `session-${turn}`,
      resumed: false,
    },
  }
}

export function result(
  turn: string,
  at: number,
  status: "success" | "error" = "success",
): Line {
  return {
    turn,
    ago: at,
    event: {
      type: "result",
      status,
      subtype: status === "success" ? "success" : "error_during_execution",
      stopReason: null,
      terminalReason: null,
      totalCostUsd: null,
      costIsEstimate: true,
      usage: tokens,
      text: null,
      structuredOutput: null,
      errors: [],
    },
  }
}

/**
 * A call: its start, its input and, with `end`, its result. `end` is ms
 * before the start too, so it is less than `from`.
 */
export function call(
  turn: string,
  step: number,
  toolName: string,
  input: Record<string, unknown>,
  from: number,
  end?: number,
  output = "",
): Line[] {
  const toolUseId = `toolu_${turn}_${step}`
  const lines: Line[] = [
    {
      turn,
      ago: from,
      event: { type: "step.start", step, kind: "tool", toolName, toolUseId },
    },
    {
      turn,
      ago: from,
      event: { type: "tool.input", step, toolName, toolUseId, input },
    },
  ]
  if (end === undefined) return lines
  return [...lines, ...callEnd(turn, step, from, end, output)]
}

/**
 * The end of a call that `call` started with no `end`: its result and its
 * step end. A fixture puts an approval between the start and the end.
 */
export function callEnd(
  turn: string,
  step: number,
  from: number,
  end: number,
  output = "",
): Line[] {
  const toolUseId = `toolu_${turn}_${step}`
  return [
    {
      turn,
      ago: end,
      event: { type: "tool.result", step, toolUseId, isError: false, output },
    },
    {
      turn,
      ago: end,
      event: {
        type: "step.end",
        step,
        kind: "tool",
        status: "done",
        durationMs: from - end,
      },
    },
  ]
}

export function read(
  turn: string,
  step: number,
  path: string,
  from: number,
  end: number,
): Line[] {
  return call(turn, step, "Read", { file_path: path }, from, end, "1\t…")
}

export function search(
  turn: string,
  step: number,
  pattern: string,
  from: number,
  end: number,
): Line[] {
  return call(turn, step, "Grep", { pattern }, from, end, "src/split.ts")
}

export function edit(
  turn: string,
  step: number,
  path: string,
  from: number,
  end: number,
): Line[] {
  return call(
    turn,
    step,
    "Edit",
    { file_path: path, old_string: "a", new_string: "b" },
    from,
    end,
    "The file was updated.",
  )
}

export function run(
  turn: string,
  step: number,
  command: string,
  from: number,
  end?: number,
): Line[] {
  return call(turn, step, "Bash", { command }, from, end, "ok")
}

/** A text or a thought step, whole. */
export function block(
  turn: string,
  step: number,
  kind: "text" | "thinking",
  text: string,
  from: number,
  end: number,
): Line[] {
  return [
    { turn, ago: from, event: { type: "step.start", step, kind } },
    {
      turn,
      ago: end,
      event: {
        type: "step.end",
        step,
        kind,
        status: "done",
        durationMs: from - end,
        text,
      },
    },
  ]
}
