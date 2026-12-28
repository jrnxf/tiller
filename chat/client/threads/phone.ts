import type { OwnerAction, OwnerLabel } from "../owner-label"
// The groups of the phone home list (thread screens spec 5.12, issue 09):
// "Needs you", "Working" and "Recent", in this order. Each thread is in one
// group only: the first group that holds it takes it. "Needs you" is the
// needs-you set of the shared core, so a snoozed thread leaves it until its
// snooze ends. The card of "Needs you" names its kind and its actions.
import type { ListThread } from "./join"

export type PhoneGroups = {
  /** The threads that need you, newest last entry first. */
  needsYou: ListThread[]
  /** The other threads in the state `running` or `waiting`. */
  working: ListThread[]
  /** The rest that are not archived or ended, newest last entry first. */
  recent: ListThread[]
}

/**
 * The three groups, from the threads of the list and the needs-you set
 * (`ThreadListSnapshot.threads` and `.needsYou`). The store gives the
 * threads newest first, with no archived or ended one, and each group keeps
 * that order.
 */
export function phoneGroupsOf(
  threads: readonly ListThread[],
  needsYou: ReadonlySet<string>,
): PhoneGroups {
  const groups: PhoneGroups = { needsYou: [], working: [], recent: [] }
  for (const thread of threads) {
    const { id, state } = thread.summary
    if (needsYou.has(id)) groups.needsYou.push(thread)
    else if (state === "running" || state === "waiting") {
      groups.working.push(thread)
    } else groups.recent.push(thread)
  }
  return groups
}

/** The kind of a card of "Needs you", as round 12 names it. */
export type PhoneCardKind =
  | "Approval"
  | "Question"
  | "Check failed"
  | "Failed"
  | "Waits"

/** The kind of the card of a thread that needs you, from its owner label. */
export function phoneCardKind(owner: OwnerLabel): PhoneCardKind {
  switch (owner.case) {
    case "approval":
      return "Approval"
    case "question":
      return "Question"
    case "failed-check":
    case "failed-check-unseen":
      return "Check failed"
    case "failed-unseen":
    case "failed":
      return "Failed"
    default:
      return "Waits"
  }
}

const OPEN: OwnerAction = {
  kind: "open",
  label: "Open",
  primary: false,
  command: null,
}

/**
 * The actions of a card (spec 5.12): "Approve" and "Open" for an approval,
 * one button for each choice of a question, "Ask to fix #33" and "Open" for
 * a failed check, "Retry" and "Open" for a failed run, and "Open" for a
 * thread that waits with no open card.
 */
export function phoneCardActions(owner: OwnerLabel): OwnerAction[] {
  if (owner.case === "question") return owner.actions
  const first = owner.actions.find(
    (action) => action.primary && action.kind !== "open",
  )
  const retry = owner.actions.find((action) => action.kind === "retry")
  const lead = first ?? retry
  return lead === undefined ? [OPEN] : [{ ...lead, primary: true }, OPEN]
}
