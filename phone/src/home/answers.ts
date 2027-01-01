// The answers of the cards on Home and in a thread: Approve, Deny, a choice of
// a question, and Retry. One request gets one answer:
// - While an answer is on its way, and after the runner took it, nothing more
//   goes out for that request. The card leaves when the runner says so.
// - After a failure the owner can press again. The same answer goes with the
//   same command id, and the runner gives its first receipt for it again, so
//   an answer that did arrive does not count twice.
// - An answer waits for no connection. It arrives now, or it fails.
import {
  rowCommandKey,
  sendThreadCommand,
  SourceError,
  type Fetch,
  type ListCommand,
} from "@jrnxf/tiller/chat/client"
import { REFUSAL, type QuestionReply } from "@jrnxf/tiller/chat/protocol"
import { NotSentError } from "@shared/machine/machine-fetch"

/** After this time the owner gets the buttons back. */
export const ANSWER_LIMIT_MS = 10_000

export type AnswerState =
  | { state: "sending"; choice: string }
  | { state: "sent"; choice: string }
  | { state: "failed"; choice: string; words: string }

/** A thread takes more answers than a card on Home. */
export type AnswerCommand =
  | ListCommand
  | {
      type: "approval.answer"
      approval: string
      answer: "approve" | "deny" | { option: string }
      note?: string
    }
  | {
      type: "question.answer"
      question: string
      answer: "skip" | { answers: QuestionReply[] }
    }

/** The request that an answer is about. */
export type Asked = {
  machine: { key: string; name: string; url: string }
  thread: string
  /**
   * What tells two requests with the same name apart: the `seq` of an approval
   * card, because an approval can come again with the same id and another
   * command, and the time when a run failed.
   */
  since: number
  command: AnswerCommand
  /** It says no to an approval, so its words must not say "Approve". */
  denies?: boolean
}

export type Answers = {
  subscribe(listener: () => void): () => void
  of(key: string): AnswerState | null
  /** False when it sends nothing: an answer is on its way or arrived. */
  send(asked: Asked, fetch: Fetch): boolean
  /** The state of an answer that an alert sent for the same request. */
  heard(asked: Asked, state: AnswerState["state"]): void
}

const ANY: { answers: [{ labels: [string] }] } = { answers: [{ labels: [""] }] }

/** The key of a request. Each answer of the same request shares it. */
export function askedKey({ machine, thread, since, command }: Asked): string {
  switch (command.type) {
    case "approval.answer":
      return `${machine.key}|${thread}:approval:${command.approval}:${since}`
    case "turn.retry":
      return `${machine.key}|${rowCommandKey(thread, command)}:${since}`
    // The key names the request and not the answer, so the parts that Home
    // does not send make no difference.
    case "question.answer":
      return `${machine.key}|${rowCommandKey(thread, { ...command, answer: ANY })}`
  }
}

/** The name of one answer, to know the button that sent it. */
export const choiceOf = (command: AnswerCommand) => JSON.stringify(command)

/** The request has its answer already, so its card is about to leave. */
const CLOSED: ReadonlySet<string> = new Set([
  REFUSAL.approvalAnswered,
  REFUSAL.approvalUnknown,
  REFUSAL.questionClosed,
  REFUSAL.questionUnknown,
])

export function createAnswers({
  newId = () => crypto.randomUUID(),
  limitMs = ANSWER_LIMIT_MS,
  onEnd = () => undefined,
}: {
  newId?: () => string
  limitMs?: number
  /** An answer arrived, or it did not. */
  onEnd?: (how: "done" | "failed") => void
} = {}): Answers {
  const states = new Map<string, AnswerState>()
  /** The command id of an answer that the machine may have. */
  const unsure = new Map<string, { choice: string; id: string }>()
  const listeners = new Set<() => void>()

  function set(key: string, state: AnswerState) {
    states.set(key, state)
    for (const listener of listeners) listener()
  }

  async function run(key: string, id: string, asked: Asked, fetch: Fetch) {
    const { command, machine, thread, denies = false } = asked
    const choice = choiceOf(command)
    const isApproval = command.type === "approval.answer"
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), limitMs)
    })
    const fail = (words: string) => {
      set(key, { state: "failed", choice, words })
      onEnd("failed")
    }
    const mayHaveIt = () => {
      unsure.set(key, { choice, id })
      const again = !isApproval
        ? "Send it again"
        : denies
          ? "Deny again"
          : "Approve again"
      fail(
        `No answer from ${machine.name}. It may have your answer already. ${again}: that is safe.`,
      )
    }
    try {
      const receipt = await Promise.race([
        sendThreadCommand(
          fetch,
          machine.url,
          { id, thread, ...command },
          stop.signal,
        ),
        late,
      ])
      if (receipt === "late") {
        stop.abort()
        mayHaveIt()
        return
      }
      unsure.delete(key)
      if (receipt.state === "accepted") {
        set(key, { state: "sent", choice })
        onEnd("done")
      } else if (CLOSED.has(receipt.reason.code)) {
        set(key, { state: "sent", choice })
      } else {
        fail(receipt.reason.message)
      }
    } catch (error) {
      if (error instanceof SourceError && error.status < 500) {
        unsure.delete(key)
        fail(error.message)
      } else if (error instanceof NotSentError && !unsure.has(key)) {
        fail(
          isApproval
            ? `${denies ? "Not denied" : "Not approved"}. No connection to ${machine.name}. The agent still waits.`
            : `Not sent. No connection to ${machine.name}.`,
        )
      } else {
        mayHaveIt()
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    of: (key) => states.get(key) ?? null,
    send(asked, fetch) {
      const key = askedKey(asked)
      const old = states.get(key)
      if (old !== undefined && old.state !== "failed") return false
      const choice = choiceOf(asked.command)
      const again = unsure.get(key)
      const id = again?.choice === choice ? again.id : newId()
      set(key, { state: "sending", choice })
      void run(key, id, asked, fetch)
      return true
    },
    heard(asked, state) {
      const key = askedKey(asked)
      // The request has its answer, so a later failure says nothing new.
      if (states.get(key)?.state === "sent") return
      const choice = choiceOf(asked.command)
      set(
        key,
        state === "failed"
          ? {
              state,
              choice,
              words:
                "The answer from the alert did not arrive. Answer again: that is safe.",
            }
          : { state, choice },
      )
    },
  }
}
