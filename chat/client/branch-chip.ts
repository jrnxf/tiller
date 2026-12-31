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

/** Where a send starts its thread. `expects`: what the chip showed of it. */
export type SendPlace = {
  branch: FolderBranch | null
  pick: BranchPick
  expects?: ThreadCreate["expects"]
}

/** The place that the chip shows. `picked`: the owner picked it. */
export const chipPlace = (
  branch: FolderBranch | null | undefined,
  pick: BranchPick,
  picked: boolean,
): SendPlace => ({
  branch: branch ?? null,
  pick,
  expects: expectsOf(branch ?? null, pick, picked),
})

/**
 * What the chip shows, for the check of the runner. A branch that the owner
 * picked for a worktree is in the command itself.
 */
function expectsOf(
  branch: FolderBranch | null,
  pick: BranchPick,
  picked: boolean,
): NonNullable<ThreadCreate["expects"]> {
  const name = pick.worktree
    ? pick.from === undefined
      ? branch?.base
      : undefined
    : (branch?.current ?? branch?.commit)
  return { picked, ...(name === undefined ? {} : { branch: name }) }
}

/**
 * The command at the place of now, or null when it starts where the chip
 * said. A new worktree that was the default stays one when the checkout is
 * free again: the thread starts where the chip said.
 */
export function movedCreate(
  command: ThreadCreate,
  branch: FolderBranch | null,
): { command: ThreadCreate; label: string } | null {
  const { worktree, expects, ...rest } = command
  if (expects === undefined) return null
  const { picked } = expects
  const sent = pickOfWorktree(worktree)
  const pick = branchPickOf(branch, picked ? sent : null)
  const name = expectsOf(branch, sent, picked).branch
  const named = expects.branch === undefined || expects.branch === name
  if (named && (sent.worktree || !pick.worktree)) return null
  const next = worktreeOf(pick)
  return {
    command: {
      ...rest,
      ...(next === undefined ? {} : { worktree: next }),
      expects: expectsOf(branch, pick, picked),
    },
    label: branchChipLabel(branch, pick),
  }
}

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
  return from === null ? "Its own copy." : `Its own copy, from ${from}.`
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
