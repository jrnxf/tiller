// The groups of the phone home list (thread sections spec 4.10): "Needs you",
// the other active threads, "Working", "Snoozed" and "Settled", in this
// order. The shared rule of the sections gives the group, so the phone says
// what the sidebar says. A child has a row of its own, in the group of its
// parent. The card of "Needs you" names its kind and its actions.
import { needsRowsOf } from "./list-rows"
import { sectionsOf, threadsOfTree } from "./sections"

import type { ThreadSection } from "../../protocol"
import type { OwnerAction, OwnerLabel } from "../owner-label"
import type { ListThread } from "./join"

/** The threads of each section, less the ones that need you. */
export type PhoneGroups = Record<ThreadSection, ListThread[]> & {
  /** The threads that need you, in the order of the sidebar. */
  needsYou: ListThread[]
}

/** The groups, from the threads of the list and the needs-you set. */
export function phoneGroupsOf(
  threads: readonly ListThread[],
  needsYou: ReadonlySet<string>,
  now: number,
): PhoneGroups {
  const sections = sectionsOf(threads, { needsYou, now })
  const rows = (section: ThreadSection) =>
    sections[section]
      .flatMap(threadsOfTree)
      .filter(({ summary }) => !needsYou.has(summary.id))
  return {
    needsYou: needsRowsOf(threads, needsYou, now),
    active: rows("active"),
    working: rows("working"),
    snoozed: rows("snoozed"),
    settled: rows("settled"),
  }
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
 * The actions of a card (spec 5.12): "Open" for an approval and for a thread
 * that waits, one button for each choice of a question, "Ask to fix #33" and
 * "Open" for a failed check, and "Retry" and "Open" for a failed run.
 */
export function phoneCardActions(owner: OwnerLabel): OwnerAction[] {
  if (
    owner.case === "question" ||
    owner.case === "approval" ||
    owner.case === "waiting"
  ) {
    return owner.actions
  }
  const first = owner.actions.find(
    (action) => action.primary && action.kind !== "open",
  )
  const retry = owner.actions.find((action) => action.kind === "retry")
  const lead = first ?? retry
  return lead === undefined ? [OPEN] : [{ ...lead, primary: true }, OPEN]
}
