// The turn that the fake source plays for a sent message: a thought, a call
// with its output, and an answer, with the deltas between them, on short
// timers. It writes the same entries a runner turn writes, so a page sees a
// live turn start, run and end. The message "hi" gets a text-only answer, as
// a real agent gives to a greeting: a turn with no steps. The answer to a message
// with a fenced block holds the whole message, so a check can stream any Markdown.
import { runningTurnOf } from "@jrnxf/tiller/chat/client"

import { editFile } from "./diff"

import type { FakeStore, FakeThread } from "./store"

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

/** The next step number: step numbers never repeat in a thread. */
export function nextStep(thread: FakeThread): number {
  let last = 0
  for (const { event } of thread.entries) {
    const step = (event as { step?: unknown }).step
    if (event.type === "step.start" && typeof step === "number") {
      last = Math.max(last, step)
    }
  }
  return last + 1
}

/** The turn that runs now, by the rule that the thread panel uses too. */
export function runningTurn(thread: FakeThread): string | null {
  return runningTurnOf(thread.entries)
}

export function resultEvent(status: "success" | "error") {
  return {
    type: "result",
    status,
    subtype: status === "success" ? "success" : "error_during_execution",
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true as const,
    usage: tokens,
    text: null,
    structuredOutput: null,
    errors: [],
  }
}

/** Stops the timers of the turn that the fake plays. */
export function stopReply(thread: FakeThread) {
  for (const timer of thread.timers) clearTimeout(timer)
  thread.timers.clear()
}

/**
 * Plays a reply turn. `done` runs when it ends, so the source can start a
 * queued message.
 */
export function playReply(
  store: FakeStore,
  thread: FakeThread,
  turn: string,
  text: string,
  done: () => void,
) {
  const id = thread.id
  const plain = text.trim().toLowerCase() === "hi"
  const first = nextStep(thread)
  // A message that asks for a fix gets an Edit call in place of the Bash
  // call, so the page shows a turn that changes a file. With the path of a
  // file in it, each path gets a call of its own, in the order of the message,
  // and the diff of the file grows. A path can come more than once.
  const edits = /\b(fix|edit|change)\b/i.test(text)
  const named = edits
    ? text.split(/[\s,;"'`]+/).filter((word) => /^[\w.-]+\/.*\.\w+$/.test(word))
    : []
  const calls = Math.max(1, named.length)
  const call = first
  const think = first + calls
  const say = plain ? first : think + 1
  const thought = "I look at the files that the message names first."
  const fenced = /^\s*(?:```|~~~)/m.test(text)
  const answer = plain
    ? "Hi! What can I help you with?"
    : fenced
      ? `I read your message:\n\n${text}`
      : `I read your message: "${text.split("\n")[0] ?? ""}".\n\nThe fake source plays this turn, so nothing changed on disk.`
  let ms = 0
  const at = (delay: number, write: () => void) => {
    ms += delay
    const timer = setTimeout(() => {
      thread.timers.delete(timer)
      write()
    }, ms)
    thread.timers.add(timer)
  }
  const write = (event: { type: string } & Record<string, unknown>) =>
    store.append(id, event, { turn })

  write({
    type: "run.start",
    model: "claude-opus-5-5",
    tools: ["Read", "Bash"],
    sessionId: `session-${turn}`,
    resumed: false,
  })
  // The pace of a real Claude turn on this Mac (a screen recording of
  // 2026-12-26): about 3.6s before the first event, a call that opens
  // before its input, a gap of about 2.9s after the call, a short thought,
  // then the answer in a few large pieces.
  const toolOf = (path = "src/timer.ts") =>
    edits
      ? {
          toolName: "Edit",
          input: {
            file_path: path,
            old_string: "clock.stop()",
            new_string: "clock.handOff()",
          },
          output: `The file ${path} has been updated.`,
        }
      : {
          toolName: "Bash",
          input: { command: "git rev-list --count HEAD" },
          output: "2944",
        }
  if (plain) ms += 1200
  else {
    for (let index = 0; index < calls; index++)
      playCall(call + index, named[index], index === 0 ? 3600 : 1200)
    playThought()
  }
  function playCall(call: number, path: string | undefined, wait: number) {
    const tool = toolOf(path)
    const toolUseId = `toolu_${turn}_${call}`
    at(wait, () =>
      write({
        type: "step.start",
        step: call,
        kind: "tool",
        toolName: tool.toolName,
        toolUseId,
      }),
    )
    at(400, () =>
      write({
        type: "tool.input",
        step: call,
        toolName: tool.toolName,
        toolUseId,
        input: tool.input,
      }),
    )
    at(300, () =>
      store.delta(id, {
        type: "tool.output",
        step: call,
        toolUseId,
        text: `${tool.output}\n`,
        stored: false,
      }),
    )
    at(300, () => {
      if (path !== undefined) editFile(store, thread, path)
      write({
        type: "tool.result",
        step: call,
        toolUseId,
        isError: false,
        output: tool.output,
      })
      write({
        type: "step.end",
        step: call,
        kind: "tool",
        status: "done",
        durationMs: 1000,
      })
    })
  }
  function playThought() {
    at(2900, () => write({ type: "step.start", step: think, kind: "thinking" }))
    at(100, () =>
      store.delta(id, {
        type: "thinking.delta",
        step: think,
        text: thought,
        stored: false,
      }),
    )
    at(400, () =>
      write({
        type: "step.end",
        step: think,
        kind: "thinking",
        status: "done",
        durationMs: 500,
        text: thought,
      }),
    )
  }
  at(200, () => write({ type: "step.start", step: say, kind: "text" }))
  // A greeting streams word by word. A work answer comes in a few large
  // pieces, as Claude sends a short answer.
  const words = plain
    ? answer.split(/(?<= )/)
    : (answer.match(fenced ? /[^]{1,40}/g : /[^]{1,40}(?:\s|$)/g) ?? [answer])
  for (const word of words) {
    at(plain ? 40 : 60, () =>
      store.delta(id, {
        type: "text.delta",
        step: say,
        text: word,
        stored: false,
      }),
    )
  }
  at(200, () => {
    write({
      type: "step.end",
      step: say,
      kind: "text",
      status: "done",
      durationMs: 40 * words.length + 200,
      text: answer,
    })
    write(resultEvent("success"))
    done()
  })
}
