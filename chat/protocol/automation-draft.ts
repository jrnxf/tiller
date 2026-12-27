// The draft of an automation from a sentence (automations spec 5.13). The
// provider sign-in is on the runner, so a runner reads the sentence. The
// desktop app asks its runner, and the phone asks through the hub. Both get
// the same answer. A draft saves nothing: `POST /v1/automations` does.
import { z } from "zod"

import { automationTriggerSchema } from "./automation"
import { AUTOMATION_PROMPT_MAX, automationResultSchema } from "./automation-api"
import {
  type EventTrigger,
  eventTriggerSchema,
  gitHubEventNameSchema,
} from "./automation-events"
import { threadPlaceSchema } from "./schema"

import type { ProviderInfo } from "./providers"

/** The longest read of a sentence, in ms. */
export const AUTOMATION_READ_LIMIT_MS = 15_000

/** What the owner reads when the runner cannot get the sentence. */
export const RUNNER_AWAY_LINE = "This Mac is away. Fill in the fields."

/** What the owner reads for an event that starts no automation. */
export const NO_SUCH_EVENT_LINE =
  "tiller can start on a new pull request, a new issue, a label or a failed check."

/** What the owner reads for an event with no repository. */
export const NO_EVENT_REPOSITORY_LINE =
  "No repository was read. Write it as owner/name."

/** The body of `POST /v1/automations/draft`, on the runner and on the hub. */
export const automationDraftRequestSchema = z.strictObject({
  text: z
    .string()
    .max(
      AUTOMATION_PROMPT_MAX,
      `The text has at most ${AUTOMATION_PROMPT_MAX} characters.`,
    )
    .refine((value) => value.trim() !== "", "The text is empty."),
  /** The zone of the device, for a time with no zone in the text. */
  timeZone: z.string().min(1).max(100),
  /** The provider that reads the text. */
  provider: z.string().min(1).max(200),
  /** The runner that reads the text. The hub needs it. */
  runner: z.string().min(1).max(200).optional(),
})
export type AutomationDraftRequest = z.infer<
  typeof automationDraftRequestSchema
>

/** A field of the record that a sentence can set. */
export const automationDraftFieldSchema = z.enum([
  "kind",
  "name",
  "prompt",
  "trigger",
  "place",
  "result",
  "quiet",
])
export type AutomationDraftField = z.infer<typeof automationDraftFieldSchema>

/**
 * An event whose sentence names no repository. The runner does not know the
 * place of the screen, so the screen completes it (`withEventRepository`).
 */
export const eventDraftSchema = z.looseObject({
  event: gitHubEventNameSchema,
  /** The filter of the event, with no repository. */
  filter: z.looseObject({}),
})
export type EventDraft = z.infer<typeof eventDraftSchema>

/** What the sentence set. A field that is not here takes its default. */
export const automationDraftFieldsSchema = z.looseObject({
  kind: z.enum(["reminder", "run"]).optional(),
  name: z.string().optional(),
  prompt: z.string().optional(),
  trigger: automationTriggerSchema.optional(),
  /** In place of `trigger`, for an event with no repository. */
  event: eventDraftSchema.optional(),
  place: threadPlaceSchema.optional(),
  result: automationResultSchema.optional(),
  quiet: z.boolean().optional(),
})
export type AutomationDraftFields = z.infer<typeof automationDraftFieldsSchema>

export const automationDraftSchema = z.looseObject({
  fields: automationDraftFieldsSchema,
  /**
   * The fields whose words can mean more than one thing. `said`: the words of
   * the owner, such as "morning". What they were read as is the field itself,
   * so the line and the value cannot differ.
   */
  guesses: z.array(
    z.looseObject({
      field: automationDraftFieldSchema,
      said: z.string().optional(),
    }),
  ),
  /** The parts that were not read. Each has its words, a reason, or both. */
  unread: z.array(
    z.looseObject({
      said: z.string().optional(),
      field: automationDraftFieldSchema.optional(),
      problem: z.string().optional(),
    }),
  ),
})
export type AutomationDraft = z.infer<typeof automationDraftSchema>

/**
 * The answer. `none`: no draft came, and the form opens with its fields.
 * - `away`: the runner has no line to the hub, or is too old to read.
 * - `no_reader`: the provider reads no sentence, as an ACP agent or a Codex
 *   CLI that is too old.
 * - `timed_out` and `failed`: the read ended with no answer. `failed` is also
 *   the answer to an event that starts no automation. It has no reason of its
 *   own: an older hub or app refuses a reason that it does not know, and the
 *   owner would lose the message.
 * - `replaced`: a newer sentence took the place of this one.
 */
export const automationDraftAnswerSchema = z.discriminatedUnion("state", [
  z.looseObject({ state: z.literal("read"), draft: automationDraftSchema }),
  z.looseObject({
    state: z.literal("none"),
    reason: z.enum(["away", "no_reader", "timed_out", "failed", "replaced"]),
    /** A sentence for the owner. */
    message: z.string(),
  }),
])
export type AutomationDraftAnswer = z.infer<typeof automationDraftAnswerSchema>
export type NoDraftReason = Extract<
  AutomationDraftAnswer,
  { state: "none" }
>["reason"]

const noDraftLines: Record<NoDraftReason, string> = {
  away: RUNNER_AWAY_LINE,
  no_reader: "This agent reads no sentences. Fill in the fields.",
  timed_out: "The read took too long. Fill in the fields.",
  failed: "The sentence was not read. Fill in the fields.",
  replaced: "A newer sentence took the place of this one.",
}

/** The answer with no draft, with its sentence for the owner. */
export function noDraft(
  reason: NoDraftReason,
  message = noDraftLines[reason],
): AutomationDraftAnswer {
  return { state: "none", reason, message }
}

/** The trigger of an event in a repository, by the rules of the save. */
export function eventTriggerIn(
  { event, filter }: EventDraft,
  repository: string,
): z.ZodSafeParseResult<EventTrigger> {
  return eventTriggerSchema.safeParse({
    kind: "event",
    source: "github",
    event,
    filter: { ...filter, repository },
  })
}

/**
 * The answer with its event in this repository: that of the place of the
 * screen. An answer with no such gap, or with no repository to fill it, stays
 * as it is.
 */
export function withEventRepository(
  answer: AutomationDraftAnswer,
  repository: string | undefined,
): AutomationDraftAnswer {
  if (answer.state !== "read" || repository === undefined) return answer
  const { event, ...fields } = answer.draft.fields
  if (event === undefined || fields.trigger !== undefined) return answer
  const trigger = eventTriggerIn(event, repository)
  if (!trigger.success) return answer
  return {
    ...answer,
    draft: { ...answer.draft, fields: { ...fields, trigger: trigger.data } },
  }
}

/**
 * True for a kind of provider that reads sentences. With another one, the
 * sentence field does not show, and the form opens with its fields.
 */
export function readsSentences(provider: Pick<ProviderInfo, "kind">): boolean {
  return provider.kind !== "acp"
}
