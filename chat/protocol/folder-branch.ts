// The branch of a folder with no thread yet (thread protocol 5.27): what the
// branch chip of the new thread page shows, `GET /v1/folder-branch?folder=`.
import { z } from "zod"

import { repositorySchema } from "./repositories"

export const folderBranchSchema = z.looseObject({
  /** The branch that the checkout has. Absent on a detached head. */
  current: z.string().optional(),
  /** The short commit of a detached head. */
  commit: z.string().optional(),
  /** The branch has no commit yet. */
  unborn: z.literal(true).optional(),
  /** What git is in the middle of, such as `merge` (`PlaceChanges`). */
  operation: z.string().optional(),
  /**
   * The branch that a new worktree starts from when the command names none.
   * Absent: the commit of the main checkout.
   */
  base: z.string().optional(),
  /**
   * The branches that a new worktree can start from, the newest commit
   * first. `ref` goes in `worktree.base`: a tag can have the same name.
   */
  branches: z.array(z.looseObject({ name: z.string(), ref: z.string() })),
  /**
   * Why no worktree can start here: `commit`, the repository has no commit,
   * or `checkout`, it has no main checkout, as a submodule. The list grows.
   */
  noWorktree: z.string().optional(),
  /**
   * As `defaults` of a repository, for a new worktree: it takes its settings
   * from the main checkout, which can be another folder than this one.
   */
  defaults: repositorySchema.shape.defaults,
  /**
   * The threads that work in this checkout now: a turn runs or waits for the
   * owner, or a background task runs. An idle thread does not count.
   */
  working: z.number().int().nonnegative(),
})
export type FolderBranch = z.infer<typeof folderBranchSchema>

/** `branch` is null for a folder with no git, or with no trust. */
export const folderBranchAnswerSchema = z.looseObject({
  branch: folderBranchSchema.nullable(),
})
