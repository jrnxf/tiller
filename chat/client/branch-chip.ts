// The branch chip of the new thread page (thread screens spec 5.13): the
// checkout or a new worktree, and the words of both. Pure, so `bun test`
// covers it.
import { z } from "zod"

import type { FolderBranch } from "../protocol"
import type { ThreadCreate } from "./new-thread"

/** A branch that a new worktree starts from. */
export type BranchRef = { name: string; ref: string }

/** Where a new thread works. No `from`: the default branch, fetched first. */
export const branchPickSchema = z.union([
  z.object({ worktree: z.literal(false) }),
  z.object({
    worktree: z.literal(true),
    from: z.object({ name: z.string(), ref: z.string() }).optional(),
  }),
])
export type BranchPick = z.infer<typeof branchPickSchema>

export const CHECKOUT: BranchPick = { worktree: false }
export const NEW_WORKTREE: BranchPick = { worktree: true }

/**
 * Where the thread starts: the pick of the owner, or else a new worktree
 * while another thread works in the checkout. `branch` is undefined while
 * the machine did not say, and null when the folder has no branch to show.
 */
export function branchPickOf(
  branch: FolderBranch | null | undefined,
  picked: BranchPick | null,
): BranchPick {
  if (branch === undefined) return picked ?? CHECKOUT
  if (branch === null || branch.noWorktree !== undefined) return CHECKOUT
  return picked ?? (branch.working > 0 ? NEW_WORKTREE : CHECKOUT)
}

/** `worktree` of `thread.create`, or undefined for the checkout. */
export function worktreeOf(pick: BranchPick): ThreadCreate["worktree"] {
  if (!pick.worktree) return undefined
  return pick.from === undefined ? {} : { base: pick.from.ref }
}

/** The pick of a command that did not start: `worktreeOf` the other way. */
export function pickOfWorktree(worktree: ThreadCreate["worktree"]): BranchPick {
  if (worktree === undefined) return CHECKOUT
  const { base: ref } = worktree
  if (ref === undefined) return NEW_WORKTREE
  const name = ref.replace(/^refs\/(?:heads|remotes)\//, "")
  return { worktree: true, from: { name, ref } }
}

/** The branch of the checkout, or its commit on a detached head. */
const headOf = ({ current, commit }: FolderBranch) =>
  current ?? (commit === undefined ? "No branch" : `Detached at ${commit}`)

const fromOf = (branch: FolderBranch | null, pick: BranchPick) =>
  (pick.worktree ? pick.from?.name : undefined) ?? branch?.base ?? null

/** The words of the chip. */
export function branchChipLabel(
  branch: FolderBranch | null,
  pick: BranchPick,
): string {
  if (!pick.worktree) return branch === null ? "This checkout" : headOf(branch)
  const from = fromOf(branch, pick)
  return from === null ? "New worktree" : `New worktree from ${from}`
}

/** The small line of "New worktree". */
export function worktreeLine(
  branch: FolderBranch | null,
  pick: BranchPick,
): string {
  if (branch?.noWorktree === "commit") return "It needs a first commit."
  if (branch?.noWorktree !== undefined)
    return "This repository has no main checkout."
  const from = fromOf(branch, pick)
  return from === null ? "Its own copy" : `Its own copy, from ${from}`
}

/** The small line of "This checkout". */
export function checkoutLine(branch: FolderBranch | null): string | null {
  if (branch === null) return null
  const { current, operation, unborn, working } = branch
  const where = [
    current === undefined ? headOf(branch) : `On ${current}`,
    ...(unborn === true ? ["with no commit yet"] : []),
    ...(operation === undefined ? [] : [`in the middle of a ${operation}`]),
  ].join(", ")
  if (working === 0) return `${where}.`
  return `${where}. ${working} ${working === 1 ? "thread works" : "threads work"} here now.`
}
