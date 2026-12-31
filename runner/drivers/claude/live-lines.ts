// The output of a Claude command while it runs. Claude Code sends none in its
// stream, so the runner asks it once each second. The question goes over the
// control channel of the process: no model reads it, and the command stays as
// the agent wrote it.
import type { realTimers } from "../live-output"

/** The time from the last answer to the next question. */
const ASK_MS = 1000

/**
 * Output of a command. `next`: it follows the text before it, with nothing
 * between. `all`: the whole output so far. `end`: its end only, so its start
 * is gone.
 */
export type LiveLines = { text: string; part: "next" | "all" | "end" }

/** What an answer of Claude Code holds. */
type Answer = {
  /** The last 8 KiB of the output at most. */
  output: string
  cut: boolean
  /** The size of all the output up to here, or null when it is not known. */
  bytes: number | null
}

type Command = {
  task: string
  /** The answer before, which the page has. */
  before: Answer | null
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
      const now = answerOf(answer, command.task)
      if (now === null) continue
      const text = nextText(command.before, now)
      command.before = now
      if (text === null) {
        show(call, { text: now.output, part: now.cut ? "end" : "all" })
      } else if (text !== "") show(call, { text, part: "next" })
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
      // A question for an older task of this call can have no answer.
      end(call)
      const { promise, resolve } = Promise.withResolvers<null>()
      commands.set(call, { task, before: null, ended: promise, end: resolve })
      if (!asking && timer === null) void round()
    },
    end,
    endAll() {
      for (const call of Array.from(commands.keys())) end(call)
    },
  }
}

/**
 * An answer (`SDKControlGetTaskOutputResponse` of the SDK), or null when it has
 * no output: the command wrote nothing yet, or its output is gone as it ends.
 */
function answerOf(answer: unknown, task: string): Answer | null {
  if (typeof answer !== "object" || answer === null) return null
  const { output, truncated, total_bytes, task_id } = answer as Record<
    string,
    unknown
  >
  if (typeof output !== "string") return null
  // Half of a character at the end waits for its rest: with it, the start of
  // a secret matches no secret.
  const whole = output.replace(/\uFFFD{1,3}$/, "")
  if (whole === "") return null
  // The SDK says to drop an answer that names another task.
  if (task_id !== undefined && task_id !== task) return null
  return {
    output: whole,
    // With no word on the start, the start counts as gone: it can be in the
    // middle of a secret.
    cut: truncated !== false,
    bytes:
      typeof total_bytes === "number" && whole === output ? total_bytes : null,
  }
}

/**
 * What the command wrote between two answers, or null when the answers do not
 * say it for sure. The size of the output counts the new bytes, and they are at
 * the end of the answer. The text in front of them must be the end of the
 * answer before. Equal text alone is no proof: a row of dots looks the same
 * at each place.
 */
function nextText(before: Answer | null, now: Answer): string | null {
  if (before === null || before.bytes === null || now.bytes === null) {
    return null
  }
  const bytes = Buffer.from(now.output)
  const from = bytes.length - (now.bytes - before.bytes)
  if (from < 0 || from > bytes.length) return null
  const text = bytes.toString("utf8", from)
  // Bytes that are no text have another size here than in the output.
  if (text.includes("\uFFFD")) return null
  // The cut of Claude Code can go through a character.
  const known = bytes.toString("utf8", 0, from).replace(/^\uFFFD+/, "")
  return before.output.endsWith(known) ? text : null
}
