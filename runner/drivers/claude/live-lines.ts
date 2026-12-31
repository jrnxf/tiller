// The output of a Claude command while it runs. Claude Code sends none in its
// stream, so the runner asks it once each second. The question goes over the
// control channel of the process: no model reads it, and the command stays as
// the agent wrote it.
import type { realTimers } from "../live-output"

/** The time from the last answer to the next question. */
const ASK_MS = 1000

/** The end of the output of a command. `cut`: its start is gone. */
export type LiveLines = { text: string; cut: boolean }

type Command = {
  task: string
  /** Resolves when the command ended, so no question outlives it. */
  ended: Promise<null>
  end: (none: null) => void
}

/**
 * Asks for the output of each command that runs, one question at a time.
 * `ask` gives the answer of Claude Code to a task id. `show` gets the lines,
 * or null when no more come: Claude Code refused the question.
 *
 * No timer lives while no command runs. A question with no answer sets no
 * timer and holds only the lines of the commands beside its own.
 */
export function makeLiveLines(
  ask: (task: string) => Promise<unknown>,
  show: (call: string, lines: LiveLines | null) => void,
  timers: typeof realTimers,
) {
  /** The commands that run, by the id of their call. */
  const commands = new Map<string, Command>()
  let asking = false
  let timer: unknown = null

  async function round() {
    timer = null
    asking = true
    for (const [call, command] of Array.from(commands)) {
      // It ended while another one had its question.
      if (commands.get(call) !== command) continue
      const answer = await Promise.race([
        ask(command.task).catch(() => "refused" as const),
        command.ended,
      ])
      if (commands.get(call) !== command) continue
      if (answer === "refused") {
        end(call)
        show(call, null)
        continue
      }
      const lines = linesOf(answer, command.task)
      if (lines !== null) show(call, lines)
    }
    asking = false
    if (commands.size > 0) timer = timers.set(() => void round(), ASK_MS)
  }

  function end(call: string) {
    commands.get(call)?.end(null)
    commands.delete(call)
    if (commands.size > 0 || timer === null) return
    timers.clear(timer)
    timer = null
  }

  return {
    start(call: string, task: string) {
      const { promise, resolve } = Promise.withResolvers<null>()
      commands.set(call, { task, ended: promise, end: resolve })
      if (!asking && timer === null) void round()
    },
    end,
    endAll() {
      for (const call of Array.from(commands.keys())) end(call)
    },
  }
}

/**
 * The lines of an answer (`SDKControlGetTaskOutputResponse` of the SDK), or
 * null when it has none: the command wrote nothing yet, or its output is gone
 * as it ends.
 */
function linesOf(answer: unknown, task: string): LiveLines | null {
  if (typeof answer !== "object" || answer === null) return null
  const { output, truncated, task_id } = answer as Record<string, unknown>
  if (typeof output !== "string" || output === "") return null
  // The SDK says to drop an answer that names another task.
  if (task_id !== undefined && task_id !== task) return null
  // With no word on the start, the start counts as gone: it can be in the
  // middle of a secret.
  return { text: output, cut: truncated !== false }
}
