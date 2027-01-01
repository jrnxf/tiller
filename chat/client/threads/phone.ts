// The groups of the phone home list (thread sections spec 4.10): "Needs you",
// the other active threads, "Working", "Snoozed" and "Settled", in this
// order. The shared rule of the sections gives the group, so the phone says
// what the sidebar says. A child has a row of its own, in the group of its
// parent. A child that is snoozed or settled under an open parent is not open
// (`openThreadsOf`), and the phone has no tree to show it in, so its row goes
// to "Snoozed" or "Settled". The card of "Needs you" names its kind and its actions.
import { REST_WORDS } from "../owner-label"
import { byNeed, needsRowsOf } from "./list-rows"
import { isOver, isSnoozed } from "./needs-you"
import { placedSectionsOf, threadsOfTree } from "./sections"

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
  return mergedPhoneGroups([{ threads, needsYou }], now)
}

type PhoneList = {
  threads: readonly ListThread[]
  needsYou: ReadonlySet<string>
}

/** Rows that stand together in a group, with their place, the largest first. */
type PlacedRows = { rows: ListThread[]; at: number }

/** The rows of one list by section, each tree or child with its place. */
function placedRowsOf(
  { threads, needsYou }: PhoneList,
  now: number,
): Record<ThreadSection, PlacedRows[]> {
  const sections = placedSectionsOf(threads, { needsYou, now })
  const treesOf = (section: ThreadSection) =>
    sections[section].map(({ node, at }) => ({ rows: threadsOfTree(node), at }))
  const open = (section: "active" | "working") =>
    treesOf(section).map(({ rows, at }) => ({
      rows: rows.filter((row) => !isOver(row, now)),
      at,
    }))
  // The children that are over under an open parent.
  const alone = [...treesOf("active"), ...treesOf("working")]
    .flatMap(({ rows }) => rows)
    .filter((row) => isOver(row, now))
  const placed = {
    active: open("active"),
    working: open("working"),
    // The orders of `placedSectionsOf`: the next one to wake, the last settled.
    snoozed: [
      ...treesOf("snoozed"),
      ...alone
        .filter((row) => isSnoozed(row, now))
        .map((row) => ({
          rows: [row],
          at: -(row.summary.snooze?.until ?? 0),
        })),
    ],
    settled: [
      ...treesOf("settled"),
      ...alone
        .filter((row) => !isSnoozed(row, now))
        .map((row) => ({ rows: [row], at: row.summary.settled?.at ?? 0 })),
    ],
  }
  // A thread that needs you shows in "Needs you" only.
  const others = (list: PlacedRows[]) =>
    list.map(({ rows, at }) => ({
      rows: rows.filter(({ summary }) => !needsYou.has(summary.id)),
      at,
    }))
  return {
    active: others(placed.active),
    working: others(placed.working),
    snoozed: others(placed.snoozed),
    settled: others(placed.settled),
  }
}

/**
 * The groups of several lists in one order. Each list keeps its own ids, so
 * two machines can have a thread with the same id, and both show.
 */
export function mergedPhoneGroups(
  lists: readonly PhoneList[],
  now: number,
): PhoneGroups {
  const placed = lists.map((list) => placedRowsOf(list, now))
  const rows = (section: ThreadSection) =>
    placed
      .flatMap((sections) => sections[section])
      .toSorted((a, b) => b.at - a.at)
      .flatMap((one) => one.rows)
  return {
    needsYou: lists
      .flatMap(({ threads, needsYou }) => needsRowsOf(threads, needsYou, now))
      .toSorted(byNeed(now)),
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
  | typeof REST_WORDS.cut
  | typeof REST_WORDS.limit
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
    // The rule of `restOf`, which the full list and the header read.
    case "cut-turn":
      return REST_WORDS.cut
    case "limit":
      return REST_WORDS.limit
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
