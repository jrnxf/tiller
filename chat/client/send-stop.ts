// The one check of a new thread before it starts (thread screens spec 5.13).
// A send can wait for an upload, for the branch and for a dialog, and the page
// can change in that time. Pure, so `bun test` covers it.
import { branchChipLabel, type BranchPick } from "./branch-chip"

import type { FolderBranch } from "../protocol"

/** Where a new thread works: the branch of the folder, and the pick. */
export type SendPlace = { branch: FolderBranch | null; pick: BranchPick }

/** What the page shows of a new thread. */
export type SendView = {
  text: string
  /** The key of each file. */
  files: readonly string[]
  /** What the owner picked, as text. A default that loads is no change. */
  picks: string
  /** What the branch chip shows. Null: the page shows no chip. */
  place: SendPlace | null
}

/** True when the thread works in another place than the chip said. */
function moved(said: SendPlace, now: SendPlace): boolean {
  if (said.pick.worktree !== now.pick.worktree) return true
  // With no answer yet, the chip named no branch.
  return (
    said.branch !== null &&
    branchChipLabel(said.branch, said.pick) !==
      branchChipLabel(now.branch, now.pick)
  )
}

/**
 * Why a send stops, or null when it starts at `now.place`. `press` is what the
 * page showed at the press of Send. A place that it did not show is no change.
 */
export function sendStop(
  press: SendView,
  now: SendView & { place: SendPlace },
): string | null {
  if (
    now.text !== press.text ||
    now.picks !== press.picks ||
    now.files.join(" ") !== press.files.join(" ")
  ) {
    return "The message changed before it went. Send it again."
  }
  if (press.place === null || !moved(press.place, now.place)) return null
  const label = branchChipLabel(now.place.branch, now.place.pick)
  return `The place changed to “${label}”. Send it again to start there.`
}
