// What a turn of a thread says in words, for the web app and the phone app.
// The view model (`threadTurns` of `chat/client`) gives the data. No React.
import {
  descriptionOf,
  formatDuration,
  formatStepDuration,
  noticeFromOf,
  type ThreadLine,
  type ThreadRow,
  type ThreadStep,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"

/** The lines of a failure: their icon is red. */
export const failedLines = new Set<ThreadLine["kind"]>([
  "taskFailed",
  "restartFailed",
])

/**
 * What the row of a step says: "Read sort.ts". A command with words of the
 * agent shows them alone, and the command shows in the open row.
 */
export function stepWords({ verb, argument, step }: ThreadStep): string {
  const words = step.toolName === "Bash" ? descriptionOf(step.input) : null
  return words ?? (argument === "" ? verb : `${verb} ${argument}`)
}

/** "Ran for 2s", under what a call of the fold got. */
export function ranFor({ step, ms }: ThreadStep): string {
  if (step.status === "running" || ms < 50) return ""
  // Tenths under 1s. Whole seconds from 1s.
  return `Ran for ${ms < 950 ? formatStepDuration(ms) : formatDuration(ms / 1000)}`
}

/** Whether a step of the fold opens what its call sent and got. */
export function opensDetail(step: ThreadStep): boolean {
  const call = step.step
  return (
    call.kind === "tool" &&
    step.child === null &&
    (call.input !== null || call.output !== null)
  )
}

/** The answer as the turn shows it: its lead and its body. */
export function answerText(answer: { lead: string; body: string }): string {
  return [answer.lead, answer.body].filter((part) => part !== "").join("\n\n")
}

/** The texts of a turn, in order: the notes, then the answer. */
export function textsOf(
  turn: ThreadTurn,
): { step: number; text: string; answer: boolean }[] {
  return [
    ...turn.notes.map((note) => ({ ...note, answer: false })),
    ...(turn.answer === null || turn.answerStep === null
      ? []
      : [
          {
            step: turn.answerStep,
            text: answerText(turn.answer),
            answer: true,
          },
        ]),
  ]
}

/**
 * The last message of a turn that the owner stopped, for its pencil. Null
 * when it is not the words of the owner.
 */
export function stoppedMessage(
  turn: ThreadTurn,
): ThreadTurn["messages"][number] | null {
  if (turn.running || !turn.lines.some((line) => line.kind === "stopped")) {
    return null
  }
  const message = turn.steers.at(-1)?.message ?? turn.messages.at(-1) ?? null
  return message === null || noticeFromOf(message) !== null ? null : message
}

/** The words of the state of a child, for a screen reader. */
export const childStateWords: Record<ThreadRow["state"], string> = {
  running: "runs",
  waiting: "waits on you",
  failed: "failed",
  idle: "done",
  ended: "ended",
}
