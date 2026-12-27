// A tape is the event stream of one real run, with the time of each event,
// as the run page got it. `scripts/tape.ts` takes it from a service, and the
// tape runner plays it in the fake service at the same pace.
//
// The tape runner plays platform events, not SDK messages: the mapper of
// the real run already ran on the host. The executor, the event log and the
// run stream of the fake service are the real ones.
//
// What it does not do: an approval of the tape is not asked again. The
// tape runner drops the approval events and the results before the last
// one, so the replay runs on as if each call was allowed. A steer gets no
// answer, as no model reads it.

import { initialMapperState } from "./map-events"
import {
  createEventChannel,
  RunNotLiveError,
  streamOutcome,
  type RunHandle,
  type Runner,
  type StartRunInput,
} from "./runner"

import type {
  DeltaEvent,
  PlatformEvent,
  ResultEvent,
  StoredEventBody,
} from "@jrnxf/tiller/chat/protocol"

/** The event of a tape: a log event with no seq, or a delta. */
export type TapeBody = StoredEventBody | DeltaEvent

/** One event of a tape, `at` milliseconds after the first one. */
export type TapeEvent = { at: number; event: TapeBody }

export type TapeHeader = {
  tape: 1
  /** The run on the service it came from. */
  runId: string
  agentId: string
  /**
   * Where the deltas came from: the live stream ("recorded"), the final
   * text and input of each step ("synthesized"), or both, when the
   * recording joined a run that had started.
   */
  deltas: "recorded" | "synthesized" | "mixed"
  /** True when the texts of the tape are filler (see scrubTape). */
  scrubbed: boolean
}

export type Tape = { header: TapeHeader; events: TapeEvent[] }

const DELTA_TYPES = new Set([
  "text.delta",
  "thinking.delta",
  "tool.output",
  "command.delta",
])

export function isDeltaBody(event: TapeBody): event is DeltaEvent {
  return DELTA_TYPES.has(event.type)
}

export function parseTape(text: string): Tape {
  const lines = text.split("\n").filter((line) => line.trim() !== "")
  const [first, ...rest] = lines
  if (first === undefined) throw new Error("The tape is empty.")
  const header = JSON.parse(first) as TapeHeader
  if (header.tape !== 1) throw new Error("The file is not a tape of version 1.")
  return { header, events: rest.map((line) => JSON.parse(line) as TapeEvent) }
}

export function serializeTape(tape: Tape): string {
  const lines = [tape.header, ...tape.events].map((line) =>
    JSON.stringify(line),
  )
  return `${lines.join("\n")}\n`
}

/** The duration of a tape in milliseconds. */
export function tapeDuration(tape: Tape): number {
  return tape.events.at(-1)?.at ?? 0
}

/**
 * Cuts each quiet gap longer than capMs down to capMs, so a run that waits
 * minutes for a command plays in seconds. The pace inside a burst stays.
 */
export function capGaps(tape: Tape, capMs: number): Tape {
  let shift = 0
  let last = 0
  const events = tape.events.map(({ at, event }) => {
    const gap = at - last
    if (gap > capMs) shift += gap - capMs
    last = at
    return { at: at - shift, event }
  })
  return { ...tape, events }
}

/**
 * Keeps the part of a tape from `fromMs` to `toMs` at its pace. The events
 * before it play at once at the start, and the events after it play at once
 * at its end, so the run still ends as it did.
 */
export function windowTape(tape: Tape, fromMs: number, toMs: number): Tape {
  const events = tape.events.map(({ at, event }) => ({
    at: Math.min(Math.max(at, fromMs), toMs) - fromMs,
    event,
  }))
  return { ...tape, events }
}

// The size of one rebuilt delta, in characters. The API sends a text delta
// of a few tokens, and a tool input delta of a few characters.
const TEXT_CHUNK = 12
const COMMAND_CHUNK = 6
// The time to the first delta of a block that the log gives no length for.
const PATH_DELAY_MS = 100

function chunks(text: string, size: number): string[] {
  const out: string[] = []
  for (let at = 0; at < text.length; at += size) {
    out.push(text.slice(at, at + size))
  }
  return out
}

/** Spreads the texts evenly over the open time of a step. */
function spread(
  texts: string[],
  from: number,
  to: number,
  make: (text: string, index: number) => DeltaEvent,
): TapeEvent[] {
  const span = Math.max(0, to - from)
  return texts.map((text, index) => ({
    at: from + Math.round((span * index) / texts.length),
    event: make(text, index),
  }))
}

const PATH_FIELDS: Record<string, string> = {
  Read: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
}

/**
 * Adds the deltas that the event log does not hold, for each step with no
 * delta in the tape: the text of a text or thinking step over its open
 * time, the command of a Bash call from its start to its input, and the
 * path of a file call once. The output of a running command is not in the
 * log, so it stays out.
 */
export function synthesizeDeltas(events: readonly TapeEvent[]): TapeEvent[] {
  const hasDelta = new Set<number>()
  for (const { event } of events) {
    if (isDeltaBody(event)) hasDelta.add(event.step)
  }
  const starts = new Map<number, number>()
  const added: TapeEvent[] = []
  for (const { at, event } of events) {
    if (event.type === "step.start") {
      starts.set(event.step, at)
      continue
    }
    if (event.type === "step.end" && event.kind !== "tool") {
      const from = starts.get(event.step)
      const text = event.text ?? ""
      if (from === undefined || hasDelta.has(event.step) || text === "") {
        continue
      }
      const type = event.kind === "text" ? "text.delta" : "thinking.delta"
      added.push(
        ...spread(chunks(text, TEXT_CHUNK), from, at, (piece) => ({
          type,
          step: event.step,
          text: piece,
          stored: false,
        })),
      )
      continue
    }
    if (event.type !== "tool.input" || hasDelta.has(event.step)) continue
    const from = starts.get(event.step)
    if (from === undefined) continue
    if (event.toolName === "Bash") {
      const command = event.input.command
      if (typeof command !== "string" || command === "") continue
      let sent = 0
      added.push(
        ...spread(chunks(command, COMMAND_CHUNK), from, at, (piece) => {
          const delta: DeltaEvent = {
            type: "command.delta",
            step: event.step,
            toolUseId: event.toolUseId,
            at: sent,
            text: piece,
            stored: false,
          }
          sent += piece.length
          return delta
        }),
      )
      continue
    }
    const field = PATH_FIELDS[event.toolName]
    const path = field === undefined ? undefined : event.input[field]
    if (typeof path !== "string" || path === "") continue
    added.push({
      at: Math.min(from + PATH_DELAY_MS, at),
      event: {
        type: "command.delta",
        step: event.step,
        toolUseId: event.toolUseId,
        at: 0,
        text: path,
        stored: false,
      },
    })
  }
  // A stable sort: at one time, a log event stays before the deltas that
  // follow it.
  return [...events, ...added].toSorted((a, b) => a.at - b.at)
}

// Filler for scrubTape. Each letter becomes x or X and each digit 0, so a
// text keeps its length, its words and its lines, and a prefix of a text
// stays a prefix of its filler (a command delta and its final command).
function filler(text: string): string {
  return text
    .replaceAll(/\p{Lu}/gu, "X")
    .replaceAll(/\p{L}/gu, "x")
    .replaceAll(/\p{N}/gu, "0")
}

function scrubJson(value: unknown): unknown {
  if (typeof value === "string") return filler(value)
  if (Array.isArray(value)) return value.map(scrubJson)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, scrubJson(inner)]),
    )
  }
  return value
}

// The fields that hold no text of the run: names, ids, states and numbers
// that the page reads as they are.
const KEPT = new Set([
  "type",
  "kind",
  "status",
  "state",
  "subtype",
  "stored",
  "step",
  "turn",
  "seq",
  "toolName",
  "toolUseId",
  "parentToolUseId",
  "model",
  "resumed",
  "reused",
  "cut",
  "at",
  "isError",
  "id",
  "stopReason",
  "terminalReason",
  "window",
  "from",
  "to",
  "reason",
])

/**
 * Replaces every text of a tape with filler of the same shape: the texts of
 * the steps, the tool inputs and results, the commands and paths. Names,
 * ids, states, times and numbers stay, so the page lays the tape out as it
 * laid out the run. The tool list and the session id of run.start become
 * generic, as they can name a private project.
 */
export function scrubTape(tape: Tape): Tape {
  const events = tape.events.map(({ at, event }) => {
    const body: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(event)) {
      if (KEPT.has(key) || typeof value === "number") body[key] = value
      else body[key] = scrubJson(value)
    }
    if (event.type === "run.start") {
      body.tools = ["Bash", "Read", "Edit", "Write", "Glob", "Grep"]
      body.sessionId = "00000000-0000-4000-8000-000000000000"
    }
    return { at, event: body as TapeBody }
  })
  return {
    header: {
      ...tape.header,
      runId: "00000000-0000-4000-8000-000000000000",
      agentId: "agent",
      scrubbed: true,
    },
    events,
  }
}

// The events that the replay plays: the approvals are not asked again, and a
// result before the last one would end the stream of the run early.
//
// The last result also gets its cost. A tape comes from a sandbox run, where
// the model proxy holds the cost and the result of the stream has none
// (`totalCostUsd` null). The replay has no model proxy, so the executor
// takes the cost of the run from its result, and a null becomes $0.00 in the
// run row, which the header reads at the end. The cost that the tape already
// reported in its last `model.spend` line is the cost of the run.
export function playableEvents(tape: Tape): TapeEvent[] {
  const bodies = tape.events.map(({ event }) => event)
  const lastResult = bodies.findLastIndex((event) => event.type === "result")
  const spent = bodies.findLast((event) => event.type === "model.spend")
  return tape.events
    .filter(
      ({ event }, index) =>
        !event.type.startsWith("approval") &&
        (event.type !== "result" || index === lastResult),
    )
    .map(({ at, event }) =>
      event.type === "result" &&
      event.totalCostUsd === null &&
      spent?.type === "model.spend"
        ? { at, event: { ...event, totalCostUsd: spent.spentUsd ?? spent.usd } }
        : { at, event },
    )
}

export type TapeRunnerDeps = {
  tape: Tape
  /** Plays the tape this many times faster. The default is 1. */
  speed?: number
}

/**
 * A runner that plays a tape for each run it starts. Each run gets the
 * events of the tape at their recorded times, with the seq of its own log.
 */
export function createTapeRunner(deps: TapeRunnerDeps): Runner {
  return {
    start: (input) => playTape(deps, input),
    // A tape is one stream: the approvals of the run are left out, so no
    // resume comes. A resume after a restart plays the tape again.
    resume: (input) => playTape(deps, input),
  }
}

function playTape(deps: TapeRunnerDeps, input: StartRunInput): RunHandle {
  const channel = createEventChannel<PlatformEvent>()
  const speed = deps.speed ?? 1
  const events = playableEvents(deps.tape)
  let nextSeq = input.firstSeq ?? 1
  let nextStep = 1
  let sessionId: string | null = null
  let lastResult: ResultEvent | null = null
  let interrupted = false
  let wake: (() => void) | undefined

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, ms))
      wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  const pump = async (): Promise<void> => {
    const started = Date.now()
    try {
      for (const { at, event } of events) {
        await pause(started + at / speed - Date.now())
        if (interrupted) break
        if (isDeltaBody(event)) {
          channel.push(event)
          continue
        }
        if (event.type === "run.start") sessionId = event.sessionId
        if (event.type === "result") lastResult = event
        if ("step" in event && typeof event.step === "number") {
          nextStep = Math.max(nextStep, event.step + 1)
        }
        channel.push({ ...event, seq: nextSeq } as PlatformEvent)
        nextSeq += 1
      }
    } finally {
      channel.close()
    }
  }

  const done = pump()
  const outcome = done.then(() =>
    streamOutcome({
      sessionId,
      mapperState: { ...initialMapperState, nextSeq, nextStep },
      failure: null,
      interrupted,
      lastResult,
      deferred: [],
      undeliveredSteers: [],
      thrown: null,
    }),
  )
  return {
    events: channel.iterable,
    outcome,
    steer() {
      throw new RunNotLiveError(input.run.id)
    },
    removeSteer: async () => "not_found",
    async interrupt() {
      interrupted = true
      wake?.()
      await done
    },
  }
}
