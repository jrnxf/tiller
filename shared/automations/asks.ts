// What a run asks the owner (automations spec 5.9): the approvals and the
// questions of its turns, read from the copy of its thread. The log holds
// each ask and its end, so one read gives the ask that is open now and the
// time of the waits that are over, also after a stop of the service.

import {
  type ApprovalEvent,
  type Entry,
  questionEventSchema,
} from "@jrnxf/tiller/chat/protocol"

import { approvalText, PUSH_TEXT } from "../notify/push-text"

/** The ask that a run waits on: when it came, and its words. */
export type RunAsk = { since: Date; words: string }

export type OpenAsk = RunAsk & {
  /** The words for the lock screen: no input of a tool, and no question. */
  push: string
}

export type RunAsks = {
  /** The oldest ask with no answer. Null when the run waits on nobody. */
  open: OpenAsk | null
  /** The time that the run waited before `open`. Null for none. */
  waitedMs: number | null
}

function askOf({ event, at }: Entry): (OpenAsk & { id: string }) | null {
  const since = new Date(at)
  if (event.type === "approval") {
    const { id, question, toolName } = event as ApprovalEvent
    const push = approvalText(toolName)
    return { id, since, words: question || push, push }
  }
  // A question that fails its schema is no card that the owner can answer
  // (`replayQuestions`).
  const parsed = questionEventSchema.safeParse(event)
  if (!parsed.success) return null
  const { id, questions } = parsed.data
  const push = PUSH_TEXT.question
  return { id, since, words: questions[0]?.question || push, push }
}

/** Folds the entries of the turns of a run, in the order of the log. */
export function asksOf(entries: readonly Entry[]): RunAsks {
  const open = new Map<string, OpenAsk>()
  // Two asks can be open at one time, and the run waits once.
  let from = 0
  let waited = 0
  for (const entry of entries) {
    const { type } = entry.event
    if (type === "approval" || type === "question") {
      const ask = askOf(entry)
      if (ask === null || open.has(ask.id)) continue
      if (open.size === 0) from = entry.at
      open.set(ask.id, ask)
    } else if (type === "approval.update" || type === "question.update") {
      const { id } = entry.event as { type: string; id?: unknown }
      if (typeof id !== "string" || !open.delete(id)) continue
      if (open.size === 0) {
        waited += Math.max(0, entry.at - from)
      }
    }
  }
  const [first] = open.values()
  // With an ask open, the wait of now began at the first ask of its group.
  if (first !== undefined) {
    waited += Math.max(0, first.since.getTime() - from)
  }
  return { open: first ?? null, waitedMs: waited > 0 ? waited : null }
}

/** The whole wait of a run that ends at `at`. */
export function waitedUntil(
  { open, waitedMs }: RunAsks,
  at: Date,
): number | null {
  if (open === null) return waitedMs
  const now = Math.max(0, at.getTime() - open.since.getTime())
  return (waitedMs ?? 0) + now
}
