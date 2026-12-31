// The repository list of a runner and its trust marks (runner spec 5.11).
// The paths are on the socket only: `GET` and `POST /v1/repositories`,
// `PATCH` and `DELETE /v1/repositories/:id`, and the approvals of git shell
// settings below. The door takes the `POST` too, while the owner lets paired
// devices add folders. No command sets a mark (runner rule 9). Only the
// schemas live here. Each later field is
// optional (rule 7), so an older app reads the answer of a newer runner.
import { z } from "zod"

/** One step of a setup script: its name and its argv. */
export const setupStepSchema = z.looseObject({
  name: z.string(),
  run: z.array(z.string()),
})
export type SetupStep = z.infer<typeof setupStepSchema>

/**
 * The setup script of a repository (runner issue 30): the steps of
 * `.tiller/worktree.jsonc` in the folder, their hash, and whether the owner
 * approved that hash.
 */
export const repositorySetupSchema = z.looseObject({
  hash: z.string(),
  steps: z.array(setupStepSchema),
  approved: z.boolean(),
})
export type RepositorySetup = z.infer<typeof repositorySetupSchema>

/** One folder of the list, as `GET /v1/repositories` gives it. */
export const repositorySchema = z.looseObject({
  id: z.string(),
  /** The real path of the folder on the Mac. */
  folder: z.string(),
  /** The `owner/name` of its `origin` remote, or null. */
  repository: z.string().nullable(),
  /** The folder has a mark of its own. */
  trusted: z.boolean(),
  /** When the runner added it, in ms. */
  addedAt: z.number(),
  /** When the owner trusted it, in ms, or null with no mark. */
  trustedAt: z.number().nullable(),
  /** False when the folder is gone from the Mac. */
  exists: z.boolean(),
  /**
   * The setup script of the folder, or null with none (runner issue 30). An
   * older runner leaves it out.
   */
  setup: repositorySetupSchema.nullable().optional(),
  /**
   * The model that the default of a provider runs in this folder, by the id
   * of the provider: the settings of a folder can name another one. No entry
   * when the runner does not know it.
   */
  defaults: z
    .record(
      z.string(),
      z.looseObject({ model: z.string(), effort: z.string().optional() }),
    )
    .optional(),
})
export type Repository = z.infer<typeof repositorySchema>

/** The answer of `GET /v1/repositories`. */
export const repositoryListSchema = z.looseObject({
  repositories: z.array(repositorySchema),
})

/**
 * The body of `POST /v1/repositories`. The folder must exist on the Mac.
 * `trust: true` sets the mark. The same folder again changes only the mark.
 */
export const repositoryAddSchema = z.looseObject({
  folder: z.string().min(1),
  trust: z.boolean(),
})

/**
 * The body of `PATCH /v1/repositories/:id`: sets or takes back the mark,
 * and approves the setup script by its hash (runner issue 30). The runner
 * refuses a hash that is not the hash of the file now.
 */
export const repositoryPatchSchema = z
  .looseObject({
    trust: z.boolean().optional(),
    setup: z.string().min(1).optional(),
  })
  .refine((body) => body.trust !== undefined || body.setup !== undefined)

// The approvals of the git shell settings of a repository (runner spec
// 5.11): `GET` and `POST /v1/repository-commands`, `DELETE
// /v1/repository-commands/:id`. The paths are on the socket only, as the
// marks are: no command approves (runner rule 9).

/**
 * One path that a shell setting names, as the runner reads it from the
 * folder of the thread or from the root of the work tree. `kind` is what
 * the path is now. `watched` is true when a thread can write it: the
 * approval then pins its content, and each check compares it again.
 * `changed` is true when it differs from each version that the owner
 * approved.
 */
export const gitCommandFileSchema = z.looseObject({
  /** The word of the command that names it. */
  word: z.string(),
  /** The absolute path that the runner read. */
  path: z.string(),
  kind: z.enum(["absent", "file", "folder", "other"]),
  /** The SHA-256 of a watched file, or null. */
  hash: z.string().nullable(),
  watched: z.boolean(),
  changed: z.boolean(),
})
export type GitCommandFile = z.infer<typeof gitCommandFileSchema>

/**
 * One shell setting of the repository of a folder: a command of its git
 * config that is not one of the known tool shapes. `state` is `new` with no
 * approval of this text, `changed` when a file that it names changed after
 * the approval, `approved`, or `blocked` when no approval can take it: the
 * runner cannot tell which files it runs (runner spec 5.11). `before` gives
 * each approved text of
 * the same file and key that the config no longer holds.
 */
export const gitCommandSchema = z.looseObject({
  /** The key as git spells it (`alias.co`). */
  key: z.string(),
  /** The real absolute path of the config file that sets it. */
  file: z.string(),
  /** The command as the config file holds it. */
  value: z.string(),
  state: z.enum(["new", "changed", "approved", "blocked"]),
  /** When the owner approved this text, in ms, or null. */
  approvedAt: z.number().nullable(),
  files: z.array(gitCommandFileSchema),
  /** Each placeholder that git fills with a file of the work tree. */
  placeholders: z.array(z.string()),
  /** True when the runner cannot read the paths of the command. */
  unread: z.boolean(),
  before: z.array(z.string()),
})
export type GitCommand = z.infer<typeof gitCommandSchema>

/** The answer of `GET` and `POST /v1/repository-commands` with a folder. */
export const gitCommandListSchema = z.looseObject({
  /** The real path of the folder. */
  folder: z.string(),
  commands: z.array(gitCommandSchema),
})
export type GitCommandList = z.infer<typeof gitCommandListSchema>

/**
 * The body of `POST /v1/repository-commands`: the texts that the screen
 * showed, each with its files as the screen read them. The runner approves
 * each one only when the config holds it now and each watched file has
 * the same kind and hash, so a thread cannot swap a file between the read
 * of the screen and the approval.
 */
export const gitCommandApproveSchema = z.looseObject({
  folder: z.string().min(1),
  commands: z
    .array(
      z.looseObject({
        key: z.string().min(1),
        file: z.string().min(1),
        value: z.string(),
        files: z.array(
          z.looseObject({
            path: z.string(),
            kind: z.enum(["absent", "file", "folder", "other"]),
            hash: z.string().nullable(),
          }),
        ),
      }),
    )
    .min(1),
})
export type GitCommandApprove = z.infer<typeof gitCommandApproveSchema>

/** One approval of the store, as `GET /v1/repository-commands` gives it. */
export const gitCommandApprovalSchema = z.looseObject({
  id: z.string(),
  file: z.string(),
  key: z.string(),
  value: z.string(),
  approvedAt: z.number(),
})
export type GitCommandApproval = z.infer<typeof gitCommandApprovalSchema>

/** The answer of `GET /v1/repository-commands` with no folder. */
export const gitCommandApprovalListSchema = z.looseObject({
  approvals: z.array(gitCommandApprovalSchema),
})
export type GitCommandApprovalList = z.infer<
  typeof gitCommandApprovalListSchema
>
