// Reads the log of a thread into the facts that the restart rule needs
// (runner issue 04, item 4). Pure, like the rule.
import type { Entry } from "@jrnxf/tiller/chat/protocol"

import type { CutTurn, LogFacts } from "./rule"

type TurnSeen = {
  hasResult: boolean
  cancelled: boolean
  /** The ids of its approvals, in the order of the log. */
  approvals: string[]
  /** An `approval` entry of the turn has no id. */
  unreadApproval: boolean
  /** The ids of its questions, in the order of the log. */
  questions: string[]
  /** The ids of its secret cards, in the order of the log. */
  secrets: string[]
}

/**
 * The id of an approval entry. The rule needs only the id, so an entry of an
 * older shape still counts.
 */
function idOf(event: object): string | null {
  return "id" in event && typeof event.id === "string" ? event.id : null
}

/**
 * The turns with no `result`, and whether the log holds a `run.start`. A
 * turn has no `result` when the log holds an entry with its turn id and no
 * `result` for it, so a turn cut before its `run.start` counts too. An
 * approval is pending when no `approval.update` names its id, wherever that
 * update is in the log. So is a question with no `question.update`, and a
 * secret card with no `secret.update`.
 */
export function readLog(entries: readonly Entry[]): LogFacts {
  const turns = new Map<string, TurnSeen>()
  const answered = new Set<string>()
  const closed = new Set<string>()
  let hasRunStart = false

  for (const entry of entries) {
    const { event } = entry
    if (event.type === "run.start") hasRunStart = true
    if (event.type === "approval.update") {
      const id = idOf(event)
      if (id !== null) answered.add(id)
    }
    if (event.type === "question.update" || event.type === "secret.update") {
      const id = idOf(event)
      if (id !== null) closed.add(id)
    }
    if (entry.turn === undefined) continue

    let seen = turns.get(entry.turn)
    if (seen === undefined) {
      seen = {
        hasResult: false,
        cancelled: false,
        approvals: [],
        unreadApproval: false,
        questions: [],
        secrets: [],
      }
      turns.set(entry.turn, seen)
    }
    if (event.type === "result") seen.hasResult = true
    if (event.type === "run.cancel") seen.cancelled = true
    if (event.type === "approval") {
      // An approval with no id fails safe: its turn waits.
      const id = idOf(event)
      if (id === null) seen.unreadApproval = true
      else seen.approvals.push(id)
    }
    if (event.type === "question") {
      // A question has no unread case: a question with no id fails its
      // schema, so no reader shows it, and it needs no update.
      const id = idOf(event)
      if (id !== null) seen.questions.push(id)
    }
    if (event.type === "secret.request") {
      const id = idOf(event)
      if (id !== null) seen.secrets.push(id)
    }
  }

  const cut: CutTurn[] = []
  for (const [turn, seen] of turns) {
    if (seen.hasResult) continue
    cut.push({
      turn,
      cancelled: seen.cancelled,
      pendingApprovals: seen.approvals.filter((id) => !answered.has(id)),
      unreadApproval: seen.unreadApproval,
      pendingQuestions: seen.questions.filter((id) => !closed.has(id)),
      pendingSecrets: seen.secrets.filter((id) => !closed.has(id)),
    })
  }
  return { cut, hasRunStart }
}
