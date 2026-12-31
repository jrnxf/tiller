// The commands that a row sends in place (desktop shell spec 5.10): the
// answer of an approval or a question, and the retry of a failed turn. A command goes once
// until its receipt: a double click, or a click on Deny after Approve, sends
// nothing more while the first one is on its way.
import type { ThreadSummary } from "../../protocol"
import type { OwnerAction, OwnerCommand } from "../owner-label"

/**
 * The command that an action sends from the list: only a retry, the answer
 * of an approval and the choice of a one-question card, which need nothing
 * more. Every other action opens the thread: one with no command, a message
 * (it needs a draft) and a stop (it needs the id of the turn).
 */
export type ListCommand = Extract<
  OwnerCommand,
  { type: "turn.retry" | "approval.answer" | "question.answer" }
>

export function listCommand(action: OwnerAction): ListCommand | null {
  const { command } = action
  if (command === null) return null
  if (
    command.type === "turn.retry" ||
    command.type === "approval.answer" ||
    command.type === "question.answer"
  ) {
    return command
  }
  return null
}

/**
 * Whether a turn runs or waits for the owner. A settle would not hold: the
 * next entry of the turn would bring the thread back.
 */
export function inTurn({ state }: ThreadSummary): boolean {
  return state === "running" || state === "waiting"
}

/**
 * The key of a command of a row: one approval or question, or the retry of
 * one thread. Two answers of the same card share it.
 */
export function rowCommandKey(thread: string, command: OwnerCommand): string {
  switch (command.type) {
    case "approval.answer":
      return `${thread}:approval:${command.approval}`
    case "question.answer":
      return `${thread}:question:${command.question}`
    default:
      return `${thread}:${command.type}`
  }
}

export type CommandGate = {
  /**
   * Runs `send` for the key, unless a send of the same key has not ended:
   * then it gives null and sends nothing.
   */
  once<T>(key: string, send: () => Promise<T>): Promise<T> | null
}

export function createCommandGate(): CommandGate {
  const sending = new Set<string>()
  return {
    once<T>(key: string, send: () => Promise<T>): Promise<T> | null {
      if (sending.has(key)) return null
      sending.add(key)
      let sent: Promise<T>
      try {
        sent = send()
      } catch (error) {
        sent = Promise.reject(error)
      }
      return sent.finally(() => sending.delete(key))
    },
  }
}
