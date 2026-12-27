// The own folder of a thread with no folder (no-folder threads spec 4.3):
// `GET /v1/threads/:thread/home`, on a runner and on a hub. The hub asks the
// runner of the thread down its line.
import { z } from "zod"

/** The most files that the runner counts: a folder can hold `node_modules`. */
export const HOME_FILES_MAX = 10_000

export const threadHomeSchema = z.looseObject({
  /** The absolute path on the Mac of the runner. */
  path: z.string().min(1),
  /**
   * The files in it and in the folders below it. A link is no file, and the
   * count goes into none. `HOME_FILES_MAX` at most.
   */
  files: z.number().int().nonnegative(),
  /** The folder holds more files than `files` says. */
  more: z.boolean().optional(),
})
export type ThreadHome = z.infer<typeof threadHomeSchema>

/**
 * `home` is null for a thread with a folder, for one whose agent has no
 * folder of its own (Codex), and on a hub whose runner is away or too old to
 * say.
 */
export const threadHomeAnswerSchema = z.looseObject({
  home: threadHomeSchema.nullable(),
})
export type ThreadHomeAnswer = z.infer<typeof threadHomeAnswerSchema>
