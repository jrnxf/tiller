// The suggestions of the Automations page (automations spec 5.16). The rows
// are data (automation-suggestions.json), so a new one needs no code.
//
// A suggestion fills the sentence field and makes nothing by itself. The
// field holds a short sentence, and the prompt behind it is longer: it holds
// the rules of the work. No model writes that prompt again. A read of a text
// with the task of a suggestion gets the prompt of the file, on each screen
// (`readSentence`), so an edit of the time loses no rule.
import {
  automationCreateSchema,
  automationResultSchema,
  cronRuleSchema,
  eventDraftSchema,
  type Automation,
  type AutomationDraft,
  type AutomationDraftAnswer,
  type AutomationDraftField,
} from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import rows from "./automation-suggestions.json"

const [reminder, run] = automationCreateSchema.options

/** The rule in the words of the owner. It opens the sentence. */
const when = z.string().min(1)

const common = {
  /** Stable: the icon, the command of the tile and a test name it. */
  id: z.string().regex(/^[a-z][a-z-]*$/),
  /** The name on the tile. */
  name: run.shape.name,
  /** The work in the sentence, after the words of the trigger. */
  task: z.string().min(1),
  trigger: z.discriminatedUnion("kind", [
    // The zone is the one of the device.
    z.strictObject({
      kind: z.literal("time"),
      cron: cronRuleSchema.shape.cron,
      when,
    }),
    // The repository is the one that the owner used last, or none.
    z.strictObject({
      kind: z.literal("event"),
      event: eventDraftSchema.shape.event,
      filter: eventDraftSchema.shape.filter,
      when,
    }),
  ]),
  /**
   * What the work needs: `shell`, or `<server>.<tool>` of the tools of a
   * thread. A test of the runner checks them (runner/tools/suggestions.test.ts).
   */
  tools: z.array(z.string()),
}

/** The lines of a text. JSON has no text of more than one line. */
const lines = z.array(z.string()).transform((all) => all.join("\n"))

export const automationSuggestionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("reminder"),
    /** The text of the push, and the name of the reminder. */
    prompt: lines.pipe(reminder.shape.prompt),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("run"),
    prompt: lines.pipe(run.shape.prompt),
    /** With none, the default of the owner. */
    result: automationResultSchema.optional(),
    quiet: z.boolean().optional(),
  }),
])
export type AutomationSuggestion = z.infer<typeof automationSuggestionSchema>

export const automationSuggestions: readonly AutomationSuggestion[] = z
  .array(automationSuggestionSchema)
  .parse(rows)

/** The name of the automation that a suggestion makes. */
export const suggestedName = ({
  kind,
  name,
  prompt,
}: AutomationSuggestion): string => (kind === "reminder" ? prompt : name)

/** The sentence that a press puts in the field. */
export const suggestionSentence = ({
  trigger,
  task,
}: AutomationSuggestion): string => `${trigger.when}, ${task}`

/** The words of a time, of an event and of a place, and nothing else. */
const START_WORDS =
  /\b(?:[ap]\.?m|every|each|on|at|in|of|the|an?|and|or|from|to|between|when|other|first|second|third|last|once|twice|daily|weekly|today|tonight|tomorrow|next|two|three|four|six|twelve|monthly|hourly|minutes?|hours?|days?|weekdays?|weekends?|weeks?|months?|mornings?|afternoons?|evenings?|nights?|noon|midnight|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:days?)?|january|february|march|april|may|june|july|august|september|october|november|december|utc|pull requests?|check|opens?|fails?|main|master)\b/gi

/** True for a text that says only when or where, such as "Mondays at 9,". */
const saysOnlyStart = (text: string): boolean =>
  text
    // A zone ("New York time") and a repository ("acme/shop").
    .replace(/\b\p{Lu}[\p{L}]*(?: \p{Lu}[\p{L}]*)* time\b/gu, "")
    .replace(/[\w.-]+\/[\w.-]+/g, "")
    // "9am", "5:30 PM" and the fields of a cron rule.
    .replace(/\d+(?:st|nd|rd|th|am|pm|h|m)?\b/gi, "")
    .replace(START_WORDS, "")
    .replace(/[\s.,;:*/-]/g, "") === ""

/** What follows `task` in a text, or null: a longer word is another task. */
function afterTask(text: string, task: string): string | null {
  const rest = text.slice(task.length)
  if (/^[\p{L}\p{N}]/u.test(rest)) return null
  return rest.replace(/^[\s.,;:!]+/, "").trim()
}

/**
 * The suggestion that a text asks for, and what the owner wants beside it. The
 * task alone is not enough: "list but do not remove the worktrees" holds it
 * too. `prompt` is the task as the model read it, with no schedule.
 *
 * Words before the task that say more than a start, such as "as a dry run,",
 * go into the prompt with the whole text, so no limit of the owner gets lost.
 * With no comma after them, and a prompt that is another one, they make
 * another task.
 */
function suggestionIn(
  text: string,
  prompt = "",
): { suggestion: AutomationSuggestion; more: string } | null {
  const said = prompt.trim()
  for (const suggestion of automationSuggestions) {
    const { task } = suggestion
    const inPrompt = said.toLowerCase().indexOf(task)
    const inText = text.toLowerCase().indexOf(task)
    const before = text.slice(0, Math.max(inText, 0))
    let more: string | null = null
    if (inPrompt === 0) more = afterTask(said, task)
    else if (
      inPrompt === -1 &&
      inText !== -1 &&
      (saysOnlyStart(before) || /[,.;:]\s*$/.test(before))
    ) {
      more = afterTask(text.slice(inText), task)
      if (more !== null && saysOnlyStart(more)) more = ""
    }
    if (more === null) continue
    if (!saysOnlyStart(before)) more = text.trim()
    // A reminder has no rules to keep, so a longer one stays as it was read.
    if (more !== "" && suggestion.kind === "reminder") continue
    return { suggestion, more }
  }
  return null
}

/** Opens what the owner wrote after the task, at the end of the prompt. */
const ADDS = "\n\nThe owner adds: "

/** Whether a prompt is the one of a suggestion, maybe with an addition. */
export const isOfSuggestion = ({
  kind,
  prompt,
}: Pick<AutomationSuggestion, "kind" | "prompt">): boolean =>
  automationSuggestions.some(
    (one) =>
      one.kind === kind &&
      (prompt === one.prompt || prompt.startsWith(one.prompt + ADDS)),
  )

/** What a suggestion says by itself, with no read. */
export function suggestionDraft(
  suggestion: AutomationSuggestion,
  timeZone: string,
): AutomationDraft {
  const { trigger } = suggestion
  const start: AutomationDraft["fields"] =
    trigger.kind === "event"
      ? { event: { event: trigger.event, filter: trigger.filter } }
      : {
          trigger: {
            kind: "time",
            rule: { type: "cron", cron: trigger.cron, timeZone },
          },
        }
  return withSuggestion({ fields: start, guesses: [], unread: [] }, suggestion)
}

/** The fields that a suggestion sets, whatever a model read in its task. */
const OWN: ReadonlySet<AutomationDraftField | undefined> = new Set([
  "kind",
  "name",
  "prompt",
] as const)
const isRead = ({ field }: { field?: AutomationDraftField }) => !OWN.has(field)

function withSuggestion(
  draft: AutomationDraft,
  suggestion: AutomationSuggestion,
  more = "",
): AutomationDraft {
  const { kind } = suggestion
  const prompt = run.shape.prompt.safeParse(
    more === "" ? suggestion.prompt : `${suggestion.prompt}${ADDS}${more}`,
  )
  return {
    ...draft,
    fields: {
      ...(kind === "run" && {
        ...(suggestion.result !== undefined && { result: suggestion.result }),
        ...(suggestion.quiet !== undefined && { quiet: suggestion.quiet }),
      }),
      ...draft.fields,
      kind,
      name: suggestedName(suggestion),
      prompt: prompt.data,
    },
    guesses: draft.guesses.filter(isRead),
    unread: [
      ...draft.unread.filter(isRead),
      ...(prompt.success
        ? []
        : [
            {
              field: "prompt" as const,
              problem: prompt.error.issues[0]?.message,
            },
          ]),
    ],
  }
}

/**
 * The answer to a text that is the sentence of a suggestion as it came, or
 * null. It needs no model, so it also works while the Mac is away.
 */
export function answerOfSuggestion(
  text: string,
  timeZone: string,
): AutomationDraftAnswer | null {
  const found = automationSuggestions.find(
    (one) => suggestionSentence(one) === text.trim(),
  )
  return found === undefined
    ? null
    : { state: "read", draft: suggestionDraft(found, timeZone) }
}

/** The answer of the reader, with the prompt of the suggestion in the text. */
export function withSuggestionOf(
  text: string,
  answer: AutomationDraftAnswer,
): AutomationDraftAnswer {
  if (answer.state !== "read") return answer
  const { fields } = answer.draft
  const found = suggestionIn(text, fields.prompt)
  if (found === null) return answer
  const { suggestion, more } = found
  // "main is red" is true only on its event, not each hour.
  const event =
    fields.trigger?.kind === "event"
      ? fields.trigger.event
      : fields.event?.event
  if (
    suggestion.trigger.kind === "event" &&
    (fields.trigger?.kind === "time" ||
      (event !== undefined && event !== suggestion.trigger.event))
  ) {
    return answer
  }
  return { ...answer, draft: withSuggestion(answer.draft, suggestion, more) }
}

/**
 * The suggestions of the grid at rest: first those that the owner has no
 * automation for, by their names. The other ones fill the grid, so it always
 * has the shape of its skeleton.
 */
export function leadingSuggestions(
  suggestions: readonly AutomationSuggestion[],
  automations: readonly Pick<Automation, "name">[],
  count: number,
): AutomationSuggestion[] {
  const held = new Set(automations.map(({ name }) => name.toLowerCase()))
  const isHeld = (one: AutomationSuggestion) =>
    held.has(suggestedName(one).toLowerCase())
  return suggestions
    .toSorted((a, b) => Number(isHeld(a)) - Number(isHeld(b)))
    .slice(0, count)
}
