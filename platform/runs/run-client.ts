// The runs of the service that runs now, as the `tiller runs` commands read
// and print them.

import { ServiceError, type ServiceClient } from "../service-client"

import type { ApiRun } from "../http/api-types"

export function runPath(id: string): string {
  return `/api/runs/${encodeURIComponent(id)}`
}

/** One line for a run in a list. */
export function runLine(run: ApiRun): string {
  return `${run.id}  ${run.agentId} #${run.number}  ${run.state}  ${run.createdAt}  ${run.title}`
}

/** The head of a run for a person: its state, cost, result and failure. */
export function runHead(run: ApiRun): string {
  const lines = [
    `${run.agentId} #${run.number}  ${run.state}`,
    `Title: ${run.title}`,
    `Id: ${run.id}`,
    `Trigger: ${run.trigger.kind}`,
    `Model: ${run.model ?? "the model of the agent"}`,
    `Cost: $${run.costUsd.toFixed(4)} (an estimate)`,
    `Created: ${run.createdAt}`,
  ]
  if (run.resultSentence !== null) lines.push(`Result: ${run.resultSentence}`)
  if (run.resultUrl !== null) lines.push(`Link: ${run.resultUrl}`)
  if (run.failureMessage !== null) {
    const step = run.failedStep === null ? "" : ` (step ${run.failedStep})`
    lines.push(`Failure${step}: ${run.failureMessage}`)
  }
  return lines.join("\n")
}

/* ------------------------------------------------------------------
   The event stream of a run
------------------------------------------------------------------ */

/** One frame of an SSE stream (chat/protocol/stream.ts). */
export type Frame = { type: string; seq?: number } & Record<string, unknown>

/** The frames of one SSE body, in order. */
export async function* framesOf(response: Response): AsyncGenerator<Frame> {
  if (response.body === null) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      buffer += chunk.value
      for (;;) {
        const cut = buffer.indexOf("\n\n")
        if (cut === -1) break
        const message = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        const data = message
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
        if (data.length === 0) continue
        const frame: unknown = JSON.parse(data.join("\n"))
        if (
          typeof frame === "object" &&
          frame !== null &&
          typeof (frame as Frame).type === "string"
        ) {
          yield frame as Frame
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

const finalStates = ["succeeded", "failed", "cancelled"] as const
export type FinalState = (typeof finalStates)[number]

/** How a read of the events of a run ended. Null: a replay with no follow. */
export type ReadOutcome = FinalState | "waiting" | "timeout" | null

const maxStreamTries = 5

/**
 * Reads the stored events of a run to `onEvent`. With `follow`, it goes on
 * to the end of the run and returns its final state, and a stream that
 * breaks starts again after the last event. A run that waits for the answer
 * of an approval does not end, so `follow` returns "waiting" for it, after
 * the events so far. An abort of `signal` returns "timeout". Without `follow`, it stops
 * when the replay is complete, and returns null for a run that goes on.
 */
export async function readEvents(
  client: ServiceClient,
  runId: string,
  settings: { follow: boolean; retryMs: number; signal?: AbortSignal },
  onEvent: (event: Frame) => void,
): Promise<ReadOutcome> {
  let after = 0
  let failures = 0
  // The approvals with no answer. A run stays `waiting` for a moment after
  // the owner answers, until it resumes, so only an open approval means
  // that the run waits for the owner.
  const open = new Set<string>()
  for (;;) {
    // The session frame before the replay gives the state now. The events
    // of the replay come after it, so the answer waits for the `live` frame.
    let live = false
    let waiting = false
    try {
      const response = await client.stream(
        `${runPath(runId)}/events`,
        after,
        settings.signal,
      )
      failures = 0
      for await (const frame of framesOf(response)) {
        if (frame.type === "end") {
          return finalStates.find((state) => state === frame.state) ?? "failed"
        }
        if (frame.type === "live") {
          if (!settings.follow) return null
          live = true
        }
        if (frame.type === "session") waiting = frame.state === "waiting"
        // The history changed below the cursor, so it starts again.
        if (frame.type === "reset") {
          after = 0
          open.clear()
        }
        if (typeof frame.seq === "number" && frame.seq > after) {
          after = frame.seq
          if (typeof frame.id === "string") {
            if (frame.type === "approval") open.add(frame.id)
            if (frame.type === "approval.update") open.delete(frame.id)
          }
          onEvent(frame)
        }
        if (live && waiting && open.size > 0) return "waiting"
      }
    } catch (error) {
      if (settings.signal?.aborted === true) return "timeout"
      failures += 1
      // A 4xx, such as an unknown run, does not change on a new try.
      const refused =
        error instanceof ServiceError &&
        error.status !== undefined &&
        error.status < 500
      if (refused || !settings.follow || failures >= maxStreamTries) {
        throw error
      }
    }
    if (!settings.follow) return null
    if (settings.signal?.aborted === true) return "timeout"
    await new Promise((resolve) => setTimeout(resolve, settings.retryMs))
  }
}

/* ------------------------------------------------------------------
   The transcript
------------------------------------------------------------------ */

/** The text cut to `maxLines` and `maxChars`, with `note` when it is cut. */
export function cutText(
  text: string,
  maxLines: number,
  maxChars: number,
  note: string,
): string {
  const lines = text.split("\n")
  let cut = lines.slice(0, maxLines).join("\n")
  if (cut.length > maxChars) cut = cut.slice(0, maxChars)
  return cut.length < text.length ? `${cut}\n... (cut, ${note})` : cut
}

/** The SDK names a defined tool mcp__server__tool. The UI shows server.tool. */
export function toolLabel(name: string): string {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? `${match[1]}.${match[2]}` : name
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n")
}

/**
 * The lines of one stored event, for a person. Null for an event with none.
 * A long input or output is cut, and `cutNote` says where the rest is.
 */
export function transcriptLines(
  event: Frame,
  cutNote = "--json has it all",
): string | null {
  switch (event.type) {
    case "step.end":
      return event.kind === "text" && typeof event.text === "string"
        ? `${event.text.trim()}\n`
        : null
    case "tool.input":
      return `> ${toolLabel(String(event.toolName))} ${cutText(JSON.stringify(event.input), 1, 300, cutNote)}`
    case "tool.result": {
      const output = cutText(String(event.output).trimEnd(), 20, 2000, cutNote)
      return `${indent(event.isError === true ? `Error: ${output}` : output)}\n`
    }
    case "approval.request":
      return `Asks for your approval of ${toolLabel(String(event.toolName))}.\n`
    case "steer":
    case "note":
      return `You: ${String(event.text)}\n`
    case "result":
      return event.status === "error" &&
        Array.isArray(event.errors) &&
        event.errors.length > 0
        ? `Error: ${event.errors.join("\n")}\n`
        : null
    default:
      return null
  }
}
