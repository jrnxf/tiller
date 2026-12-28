// The API of automations (automations spec 5.14). The page, the form and the
// tools of a thread send these bodies, and the service checks them with the
// same schemas. Each time is in ms. An answer is loose, so an older app reads
// the answer of a newer service. A body is strict: a field that the service
// does not know must not vanish with no word.
import { z } from "zod"

import { automationTriggerSchema } from "./automation"
import { REMINDER_TEXT_MAX } from "./commands"
import { threadPlaceSchema } from "./schema"

const MINUTE = 60_000

/**
 * The version of the automations from before the read of an answer, as `live`
 * of the list stream names it (thread protocol 5.8): `<start>:<count>`.
 */
export const AUTOMATIONS_VERSION_HEADER = "Automations-Version"

function versionParts(version: string): [start: string, count: number] {
  const colon = version.lastIndexOf(":")
  return [version.slice(0, colon), Number(version.slice(colon + 1))]
}

/** True when a version is as new as another one of the same start. */
export function isAutomationsVersionFrom(version: string, other: string) {
  const [start, count] = versionParts(version)
  const [otherStart, otherCount] = versionParts(other)
  return start === otherStart && count >= otherCount
}

/** A text that Postgres can hold: it has no NUL. */
function text(what: string, max: number) {
  return z
    .string()
    .max(max, `${what} has at most ${max} characters.`)
    .refine((value) => value.trim() !== "", `${what} is empty.`)
    .refine((value) => !value.includes("\0"), `${what} holds a NUL.`)
}

/** A short value of a provider, such as a model. "" is its own default. */
const choice = z
  .string()
  .max(200)
  .refine((value) => !value.includes("\0"), "A value holds a NUL.")
const id = choice.min(1)

export const AUTOMATION_PROMPT_MAX = 10_000

/** How long a restore can take back a delete (spec 5.14). */
export const AUTOMATION_RESTORE_MS = 30 * 24 * 60 * MINUTE

const name = text("The name", 80).trim()
const reminderText = text("The text of a reminder", REMINDER_TEXT_MAX)
const prompt = text("The prompt", AUTOMATION_PROMPT_MAX)
const dailyCap = z
  .number()
  .int("The runs a day are a whole number.")
  .min(1, "An automation has at least 1 run a day.")
  .max(1440, "An automation has at most 1440 runs a day.")

/** Where the output of a run goes. */
export const automationResultSchema = z.enum([
  "new_thread",
  "continue",
  "fresh_session",
])
export type AutomationResult = z.infer<typeof automationResultSchema>

/** Who made an automation. */
export const automationMakerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("thread"), thread: z.uuid() }),
  z.strictObject({ kind: z.enum(["page", "palette", "suggestion"]) }),
])
export type AutomationMaker = z.infer<typeof automationMakerSchema>

/** The body of `POST /v1/automations`. */
export const automationCreateSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reminder"),
    name,
    prompt: reminderText,
    trigger: automationTriggerSchema,
    madeBy: automationMakerSchema,
    /** The thread that gets the line. With none, the reminder is a push only. */
    line: z.strictObject({ thread: z.uuid(), runner: id }).optional(),
    /**
     * The runner that reads GitHub for an event trigger with no `line`. With
     * a `line`, that is the runner of the line.
     */
    runner: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("run"),
    name,
    prompt,
    trigger: automationTriggerSchema,
    madeBy: automationMakerSchema,
    runner: id,
    place: threadPlaceSchema.optional(),
    /** With none, the default of the settings. */
    result: automationResultSchema.optional(),
    /** The thread to continue. With none, the first run makes it. */
    thread: z.uuid().optional(),
    provider: id,
    model: choice,
    effort: id.optional(),
    /** With none, the default mode of the owner for the provider. */
    permissionMode: choice.optional(),
    /** With none, the default of the settings. */
    quiet: z.boolean().optional(),
    /** With none, the limit of the owner. */
    dailyCap: dailyCap.optional(),
  }),
])
export type AutomationCreate = z.infer<typeof automationCreateSchema>

/**
 * The body of `PATCH /v1/automations/:id`. An absent field stays, and a null
 * empties a field that can be empty. The kind and the maker never change.
 */
export const automationPatchSchema = z
  .strictObject({
    name,
    prompt,
    trigger: automationTriggerSchema,
    /** Null only for a reminder with a time trigger and no `thread`. */
    runner: id.nullable(),
    place: threadPlaceSchema.nullable(),
    result: automationResultSchema,
    thread: z.uuid().nullable(),
    provider: id,
    model: choice,
    effort: id.nullable(),
    permissionMode: choice,
    quiet: z.boolean(),
    dailyCap,
  })
  .partial()
export type AutomationPatch = z.infer<typeof automationPatchSchema>

/** One row of the history of an automation (spec 5.11). */
export const automationRunSchema = z.looseObject({
  id: z.string(),
  dueAt: z.number(),
  /** The last due time of a row that holds more than one. */
  dueTo: z.number().nullable(),
  count: z.number().int(),
  /**
   * `ran`, `quiet`, `failed`, `skipped`, `missed` or `waits`. Null until the
   * run ends or asks.
   */
  outcome: z.string().nullable(),
  reason: z.string().nullable(),
  /** One line. While the run waits on the owner, the ask in words. */
  detail: z.string().nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  lateMs: z.number().nullable(),
  /** When the ask came that the run waits on. Null while it does not wait. */
  waitsSince: z.number().nullable(),
  /** How long it waited on the owner, without the wait of now. */
  waitedMs: z.number().nullable(),
  thread: z.string().nullable(),
  /**
   * True when a link to `thread` opens it. The owner can delete the thread of
   * a run, and a run whose command was refused never got one. Only the
   * history gives it.
   */
  threadOpens: z.boolean().optional(),
  by: z.enum(["trigger", "owner"]),
  /**
   * How many GitHub events the row holds. Null for a due time and a "Run
   * now". An older service does not send these three.
   */
  events: z.number().int().nullish(),
  /** "#431 opened by octocat", or "3 events: #428, #429 and #430 opened". */
  eventWords: z.string().nullish(),
  /** The run got the events of an absence of its runner. */
  catchUp: z.boolean().optional(),
})
export type AutomationRun = z.infer<typeof automationRunSchema>

/** One automation, as each route of an automation answers it. */
export const automationSchema = z.looseObject({
  id: z.string(),
  kind: z.enum(["reminder", "run"]),
  name: z.string(),
  prompt: z.string(),
  trigger: automationTriggerSchema,
  /** The trigger in words, with its zone. */
  words: z.string(),
  state: z.enum(["active", "paused", "ended"]),
  /** The next due time. Null while it does not fire, and for an event. */
  nextAt: z.number().nullable(),
  /** The next three due times. Empty while `nextAt` is null. */
  next: z.array(z.number()),
  runner: z.string().nullable(),
  place: threadPlaceSchema.nullable(),
  result: automationResultSchema.nullable(),
  thread: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: z.string().nullable(),
  quiet: z.boolean().nullable(),
  dailyCap: z.number().nullable(),
  note: z.string().nullable(),
  noteAt: z.number().nullable(),
  madeBy: z.looseObject({ kind: z.string(), thread: z.string().optional() }),
  createdAt: z.number(),
  updatedAt: z.number(),
  deletedAt: z.number().nullable(),
  /**
   * What is wrong with its GitHub events now, or null with no known cause.
   * Only for an event trigger. A text, so an older app can read a value that
   * it does not know. When two hold, the first of this list:
   *
   * - `runner_too_old`: the tiller of its runner cannot read events.
   * - `github_signed_out`, `github_missing`: `gh` has no sign-in there, or is
   *   not installed.
   * - `repository_no_access`: the sign-in cannot read the repository.
   * - `runner_offline`: the line of the runner is closed.
   * - `github_limited`: the limit of the sign-in is near, so GitHub is read
   *   every 5m. Events still start it.
   * - `repository_partial`: only the 50 open pull requests that changed last
   *   are read. Events still start it.
   *
   * Absent from an older service.
   */
  eventTrouble: z.string().nullable().optional(),
  /**
   * When its runner last read its repository on GitHub, in ms, as the last
   * report said. Null before the first read, and with no event trigger. A
   * report comes at least every 5m, and no frame tells of a new time. So a
   * screen that shows the time reads the automation again by itself.
   */
  eventReadAt: z.number().nullable().optional(),
  /**
   * The newest run that started or is to start. A due time that was skipped
   * or missed is no run, so a run that waits on the owner stays here while
   * later due times are skipped.
   */
  lastRun: automationRunSchema.nullable(),
})
export type Automation = z.infer<typeof automationSchema>

/** The answer of `GET /v1/automations`. */
export const automationListSchema = z.looseObject({
  automations: z.array(automationSchema),
})
export type AutomationList = z.infer<typeof automationListSchema>

/** The answer of `GET /v1/automations/:id/runs`, newest first. */
export const automationRunPageSchema = z.looseObject({
  runs: z.array(automationRunSchema),
  /** The `before` of the next page. Null on the last page. */
  next: z.string().nullable(),
})
export type AutomationRunPage = z.infer<typeof automationRunPageSchema>

/** The shortest times between two due times that the owner can pick. */
export const AUTOMATION_GAPS_MS = [
  15 * MINUTE,
  30 * MINUTE,
  60 * MINUTE,
  120 * MINUTE,
] as const

/** The answer of `GET /v1/automations/settings` (spec 5.10). */
export const automationSettingsSchema = z.looseObject({
  limits: z.looseObject({
    /** The shortest time between two due times of one automation. */
    minGapMs: z.number(),
    /** Runs a day of one automation. */
    runsPerDay: z.number(),
    /** Active automations. A reminder does not count. */
    active: z.number(),
  }),
  /** What a new automation takes when its maker names nothing. */
  defaults: z.looseObject({
    result: automationResultSchema,
    quiet: z.boolean(),
  }),
  /**
   * The default mode of the owner, by provider id. No automation gets a wider
   * one. A provider that it leaves out starts in its own default.
   */
  modes: z.record(z.string(), z.string()),
})
export type AutomationSettings = z.infer<typeof automationSettingsSchema>

/** The body of `PATCH /v1/automations/settings`: the fields to change. */
export const automationSettingsPatchSchema = z
  .strictObject({
    limits: z
      .strictObject({
        minGapMs: z
          .number()
          .refine(
            (value) => AUTOMATION_GAPS_MS.some((gap) => gap === value),
            "The time between two runs is 15m, 30m, 1h or 2h.",
          ),
        runsPerDay: z
          .number()
          .int("The runs a day are a whole number.")
          .min(1, "The limit is at least 1 run a day.")
          // One run each 15m, the shortest time between two runs.
          .max(96, "The limit is at most 96 runs a day."),
        active: z
          .number()
          .int("The active automations are a whole number.")
          .min(1, "The limit is at least 1 active automation.")
          .max(100, "The limit is at most 100 active automations."),
      })
      .partial(),
    defaults: z
      .strictObject({ result: automationResultSchema, quiet: z.boolean() })
      .partial(),
    /** A null goes back to the default of the provider. */
    modes: z.record(id, choice.nullable()),
  })
  .partial()
export type AutomationSettingsPatch = z.infer<
  typeof automationSettingsPatchSchema
>
