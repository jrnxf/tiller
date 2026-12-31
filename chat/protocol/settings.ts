// The settings of a runner (tools for threads spec 5.11): `GET /v1/settings`
// answers them whole, and `PATCH /v1/settings` takes a part of them. Only
// the schemas live here. Each later field is optional (rule 7), so an older
// app reads the answer of a newer runner, and a newer app reads the answer
// of an older runner: a field that the answer leaves out is a field that
// the runner does not have.
import { z } from "zod"

/**
 * "Keep the Mac awake while a turn runs" (runner spec 5.6): `off` never
 * holds, `power` holds only on power, and `battery` also holds on battery.
 */
export const keepAwakeSchema = z.enum(["off", "power", "battery"])
export type KeepAwake = z.infer<typeof keepAwakeSchema>

/** The days of "Settle after no activity". */
const settleDaysSchema = z.number().int().positive().max(365)

/** The answer of `GET /v1/settings`. */
export const runnerSettingsSchema = z.looseObject({
  /**
   * Auto-fix is on for each pull request that the runner links from now on.
   * False by default.
   */
  autoFix: z.boolean(),
  /**
   * The keep-awake. `power` by default (runner spec, section 6, item 3). A
   * value that this app does not know, from a later runner, reads as left
   * out, so only its row reads "Needs a newer runner" and the rest parses.
   */
  keepAwake: keepAwakeSchema.optional().catch(undefined),
  /**
   * "Resume a cut turn after a restart" (runner spec 5.5). True by default.
   */
  resumeCutTurn: z.boolean().optional(),
  /**
   * The overrides of each repository, by its `owner/name` in lowercase, as
   * GitHub names do not depend on case. A patch may send any case. A repository with no entry, or an entry with no
   * `resumeCutTurn`, takes the default above.
   */
  repositories: z
    .record(
      z.string(),
      z.looseObject({ resumeCutTurn: z.boolean().optional() }),
    )
    .optional(),
  /**
   * "Pause new runs" (runner spec 5.14): no new turn starts, and each message
   * that would start one waits in its queue. False by default.
   */
  paused: z.boolean().optional(),
  /**
   * "Settle after no activity" (thread sections spec 4.6), in days. Null is
   * off. 7 by default. It covers a quiet run of an automation too, which
   * settles at its end.
   */
  settleAfterDays: settleDaysSchema.nullable().optional(),
  /** "Settle when the pull request ends". True by default. */
  settleOnPullRequestEnd: z.boolean().optional(),
  /**
   * "Keep threads with an open pull request": no activity does not settle
   * them. False by default.
   */
  keepOpenPullRequests: z.boolean().optional(),
  /**
   * "Paired devices may add folders" (runner spec 5.11): a phone or a browser
   * can add and trust a folder. False by default. Only this path, on the
   * socket, changes it. A paired device reads it in `GET /v1/new-thread`.
   */
  pairedDevicesAddFolders: z.boolean().optional(),
})
export type RunnerSettings = z.infer<typeof runnerSettingsSchema>

/**
 * The body of `PATCH /v1/settings`: the fields to change. A field that it
 * leaves out keeps its value. `repositories` merges by repository, as a
 * JSON merge patch does (RFC 7396): a repository that it leaves out keeps
 * its overrides, and a null `resumeCutTurn` removes the override of that
 * repository.
 */
export const runnerSettingsPatchSchema = z.looseObject({
  autoFix: z.boolean().optional(),
  keepAwake: keepAwakeSchema.optional(),
  resumeCutTurn: z.boolean().optional(),
  paused: z.boolean().optional(),
  settleAfterDays: settleDaysSchema.nullable().optional(),
  settleOnPullRequestEnd: z.boolean().optional(),
  keepOpenPullRequests: z.boolean().optional(),
  pairedDevicesAddFolders: z.boolean().optional(),
  repositories: z
    .record(
      z.string(),
      z.looseObject({ resumeCutTurn: z.boolean().nullable().optional() }),
    )
    .optional(),
})
export type RunnerSettingsPatch = z.infer<typeof runnerSettingsPatchSchema>
