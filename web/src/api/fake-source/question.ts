// The questions of the agent in the fake source (thread screens issue 11):
// the view that `decide` checks a `question.answer` against, so the fake
// refuses what the runner refuses, and the entries of an answer or a skip.
import {
  replayQuestions,
  type Command,
  type QuestionView,
} from "@jrnxf/tiller/chat/protocol"

import { nextStep, resultEvent } from "./reply"

import type { FakeStore, FakeThread } from "./store"

type QuestionAnswerCommand = Extract<Command, { type: "question.answer" }>

/** Each question of a thread, open or closed, as the runner keeps it. */
export function questionViews(thread: FakeThread): Map<string, QuestionView> {
  return new Map(
    replayQuestions(thread.entries.map((entry) => entry.event)).map((card) => [
      card.event.id,
      {
        state: card.state === "pending" ? "open" : "closed",
        questions: card.event.questions,
      },
    ]),
  )
}

/** The turn of a question: the turn of its `question` entry. */
function turnOf(thread: FakeThread, id: string): string | undefined {
  return thread.entries.find(
    (entry) =>
      entry.event.type === "question" &&
      (entry.event as { id?: unknown }).id === id,
  )?.turn
}

/** The step of the call of a question, when the question names one. */
function callOf(
  thread: FakeThread,
  id: string,
): { step: number; toolUseId: string; at: number } | null {
  const entry = thread.entries.find(
    (e) =>
      e.event.type === "question" && (e.event as { id?: unknown }).id === id,
  )
  const { step, toolUseId } = (entry?.event ?? {}) as {
    step?: unknown
    toolUseId?: unknown
  }
  if (typeof step !== "number" || typeof toolUseId !== "string") return null
  return { step, toolUseId, at: entry?.at ?? Date.now() }
}

/** The append option of the turn of a question, when it has one. */
function turnOption(thread: FakeThread, id: string): { turn?: string } {
  const turn = turnOf(thread, id)
  return turn === undefined ? {} : { turn }
}

/** Closes each open question of a stopped turn, as a cancel. */
export function cancelQuestions(store: FakeStore, thread: FakeThread) {
  for (const [id, view] of questionViews(thread)) {
    if (view.state !== "open") continue
    store.append(
      thread.id,
      { type: "question.update", id, state: "cancelled", answers: null },
      turnOption(thread, id),
    )
  }
}

/**
 * Writes the answer or the skip of a question that `decide` let through,
 * then plays the rest of its turn: a short text and the result. `done`
 * runs at the end, so the source can start a queued message.
 */
export function answerQuestion(
  store: FakeStore,
  thread: FakeThread,
  command: QuestionAnswerCommand,
  done: () => void,
) {
  const turn = turnOption(thread, command.question)
  const skipped = command.answer === "skip"
  const entry = store.append(
    thread.id,
    {
      type: "question.update",
      id: command.question,
      state: skipped ? "skipped" : "answered",
      answers: command.answer === "skip" ? null : command.answer.answers,
    },
    turn,
  )
  // The answer ends the AskUserQuestion call, as the runner's result of it.
  const ask = callOf(thread, command.question)
  if (ask !== null) {
    store.append(
      thread.id,
      {
        type: "tool.result",
        step: ask.step,
        toolUseId: ask.toolUseId,
        isError: false,
        output: skipped ? "The owner skipped this question." : "Answered.",
      },
      turn,
    )
    store.append(
      thread.id,
      {
        type: "step.end",
        step: ask.step,
        kind: "tool",
        status: "done",
        durationMs: Math.max(0, Date.now() - ask.at),
      },
      turn,
    )
  }
  store.setState(thread.id, {
    state: "running",
    can: { ...thread.state.can, cancel: true },
  })
  const step = nextStep(thread)
  const text = skipped
    ? "You skipped the question, so I stop here and wait for your message."
    : "Thanks. I go on with your answer. The fake source plays this turn, so nothing changed on disk."
  const timer = setTimeout(() => {
    thread.timers.delete(timer)
    store.append(thread.id, { type: "step.start", step, kind: "text" }, turn)
    store.append(
      thread.id,
      {
        type: "step.end",
        step,
        kind: "text",
        status: "done",
        durationMs: 600,
        text,
      },
      turn,
    )
    store.append(thread.id, resultEvent("success"), turn)
    done()
  }, 600)
  thread.timers.add(timer)
  return entry
}
