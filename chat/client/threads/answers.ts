// The commands that a row sends in place (desktop shell spec 5.10): the
// answer of a question, and the retry of a failed turn. A command goes once
// until its receipt: a double click, or a click on another choice, sends
// nothing more while the first one is on its way.
import type { OwnerCommand } from "../owner-label"

/**
 * The key of a command of a row: one question, or the retry of one thread.
 * Two answers of the same card share it.
 */
export function rowCommandKey(thread: string, command: OwnerCommand): string {
  switch (command.type) {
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
