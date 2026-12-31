// The preview of a sentence (automations spec 5.13) as plain data: what the
// owner reads before Enter, and the body that Enter sends. The page, the form
// and the palette share it.
//
// The words and the times come from `describeTrigger`, as in each answer of
// the runner. The refusals come from the checks of the save. So the preview
// and the made automation cannot differ.
import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import {
  automationCreateSchema,
  NO_EVENT_REPOSITORY_LINE,
  withEventRepository,
  type AutomationCreate,
  type AutomationDraft,
  type AutomationDraftField,
  type AutomationDraftFields,
  type AutomationMaker,
  type AutomationResult,
  type AutomationTrigger,
  type GitHubEventName,
  type ThreadPlace,
  type TimeTrigger,
} from "@jrnxf/tiller/chat/protocol"
import {
  AutomationError,
  checkRunRule,
  dueAfter,
  type AutomationLimits,
} from "@shared/automations/limits"
import { describeTrigger, ruleWords } from "@shared/automations/trigger"

/** What an automation takes where the sentence names nothing. */
export type DraftDefaults = {
  runner: string
  /** The name of the runner, for the owner. */
  runnerName: string
  provider: string
  /** "" is the default model of the provider. */
  model: string
  effort?: string
  /** The place of the screen, such as the open thread. With none, none. */
  place?: ThreadPlace
  madeBy: AutomationMaker
}

/** A calm line under the summary, with a Change control for its field. */
export type DraftNote = {
  key: string
  kind: "guess" | "place" | "unread" | "missing"
  text: string
  /** The field that Change opens. Null opens the form at its top. */
  field: AutomationDraftField | null
}

export type DraftPreview = {
  kind: "reminder" | "run"
  name: string | null
  /** What the agent does, or the text of the reminder. */
  prompt: string | null
  /** What starts it, for its icon. Null while the sentence does not say. */
  trigger: AutomationTrigger | null
  /** The event that starts it, also while its repository is not known. */
  event: GitHubEventName | null
  /** When, and where. Null with no trigger. */
  summary: string | null
  /** The next three times, in the zone of the trigger. */
  next: { at: number; text: string }[]
  notes: DraftNote[]
  /** The first field that the save needs and the draft does not have. */
  gap: AutomationDraftField | null
  /** Why the save would refuse it, or null. */
  refusal: string | null
  /** The body of the save. Null: the owner must fill in a field first. */
  create: AutomationCreate | null
}

const RESULT_WORDS: Record<AutomationResult, string> = {
  new_thread: "a new thread for each run",
  continue: "one thread that each run continues",
  fresh_session: "one thread, with an empty memory for each run",
}

const FIELD_WORDS: Record<AutomationDraftField, string> = {
  kind: "kind",
  name: "name",
  prompt: "task",
  trigger: "start",
  place: "repository",
  result: "place of the result",
  quiet: "quiet runs",
}

/** The words of a rule inside a sentence: "9:00 AM, Monday through Friday". */
const inSentence = (words: string) =>
  /^At \d+:/.test(words)
    ? words.slice(3)
    : words.slice(0, 1).toLowerCase() + words.slice(1)

/**
 * The trigger in words inside a sentence, with the zone of a time only when
 * the guess is about the zone.
 */
function triggerWords(trigger: AutomationTrigger, said: string | undefined) {
  if (trigger.kind === "event") return `“${ruleWords(trigger)}”`
  const { words } = describeTrigger(trigger, new Date())
  const zone = words.slice(ruleWords(trigger).length).toLowerCase()
  return inSentence(
    said !== undefined && zone.includes(said.toLowerCase())
      ? words
      : ruleWords(trigger),
  )
}

/** Who starts an event automation, where the words of its trigger say less. */
function whoStarts(trigger: AutomationTrigger | undefined): DraftNote[] {
  if (trigger?.kind !== "event" || trigger.event === "label.added") return []
  const { filter } = trigger
  const lines = [
    filter.from === "anyone" &&
      "Anyone can start it, also a person with no write access.",
    trigger.event !== "check.failed" &&
      (trigger.filter.mine
        ? "What you open yourself starts it too."
        : "What you open yourself does not start it."),
  ]
  return lines.flatMap((text, index) =>
    text === false
      ? []
      : [{ key: `who-${index}`, kind: "guess", text, field: "trigger" }],
  )
}

/** The name of a place for the owner, or null for a place with no project. */
export type PlaceName = (place: ThreadPlace | undefined) => string | null

/** What the words of a guess were read as: the field itself, in words. */
function reading(
  field: AutomationDraftField,
  fields: AutomationDraftFields,
  said: string | undefined,
  placeName: PlaceName,
): string | null {
  switch (field) {
    case "kind":
      return fields.kind === "reminder"
        ? "a reminder, with no agent"
        : "a task for an agent"
    case "name":
      return fields.name === undefined ? null : `the name “${fields.name}”`
    case "prompt":
      return fields.prompt === undefined ? null : `“${fields.prompt}”`
    case "trigger":
      return fields.trigger === undefined
        ? null
        : triggerWords(fields.trigger, said)
    case "place":
      return placeName(fields.place)
    case "result":
      return fields.result === undefined ? null : RESULT_WORDS[fields.result]
    case "quiet":
      return fields.quiet === true
        ? "tell me only about a problem or a change"
        : "tell me about each run"
  }
}

/** "Mon, Dec 28, 9:00 AM", in the zone of the trigger. */
function timeText(at: number, { rule }: TimeTrigger): string {
  return new Date(at).toLocaleString([], {
    timeZone: rule.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

/**
 * Why the save would refuse the trigger, or null. The two limits of a rule
 * and a time that passed show before Enter. The count of the active
 * automations stays with the save, because it can change until then.
 */
function refusalOf(
  kind: "reminder" | "run",
  trigger: AutomationTrigger,
  limits: AutomationLimits | null,
  now: Date,
): string | null {
  try {
    dueAfter(trigger, now)
    if (kind === "run" && limits !== null) checkRunRule(trigger, limits, now)
    return null
  } catch (error) {
    if (error instanceof AutomationError) return error.message
    throw error
  }
}

/** The body of the save, or null while a field is missing or not valid. */
function createOf(
  {
    kind = "run",
    name,
    prompt,
    trigger,
    place,
    result,
    quiet,
  }: AutomationDraftFields,
  defaults: DraftDefaults,
): AutomationCreate | null {
  const { runner, provider, model, effort, madeBy } = defaults
  const where = place ?? defaults.place
  const base = { name, prompt, trigger, madeBy }
  const body = automationCreateSchema.safeParse(
    kind === "reminder"
      ? // On a GitHub event it needs the runner that reads GitHub.
        { kind, ...base, ...(trigger?.kind === "event" && { runner }) }
      : {
          kind,
          ...base,
          runner,
          provider,
          model,
          ...(effort === undefined ? {} : { effort }),
          ...(where === undefined ? {} : { place: where }),
          ...(result === undefined ? {} : { result }),
          ...(quiet === undefined ? {} : { quiet }),
        },
  )
  return body.success ? body.data : null
}

/** What the owner must add when no trigger is there. */
const startGapLine = (event: GitHubEventName | null): string =>
  event === null
    ? "Add a time, for example every day at 9:00."
    : NO_EVENT_REPOSITORY_LINE

/** When and where it starts, or what the owner must add first. */
export const saidOf = ({
  summary,
  event,
}: Pick<DraftPreview, "summary" | "event">): string =>
  summary ?? startGapLine(event)

function notesOf(
  draft: AutomationDraft,
  kind: "reminder" | "run",
  defaults: DraftDefaults,
  placeName: PlaceName,
): DraftNote[] {
  const { fields } = draft
  const notes: DraftNote[] = []
  for (const { field, said } of draft.guesses) {
    const read = reading(field, fields, said, placeName)
    if (read === null) continue
    notes.push({
      key: `guess-${field}`,
      kind: "guess",
      text:
        said === undefined
          ? `The ${FIELD_WORDS[field]} is a guess: ${read}.`
          : `“${said}” was read as ${read}.`,
      field,
    })
  }
  notes.push(...whoStarts(fields.trigger))
  for (const [index, { said, field, problem }] of draft.unread.entries()) {
    const what =
      said === undefined
        ? `The ${field === undefined ? "rest" : FIELD_WORDS[field]} was not read.`
        : `“${said}” was not read.`
    notes.push({
      key: `unread-${index}`,
      kind: "unread",
      text: problem === undefined ? what : `${what} ${problem}`,
      field: field ?? null,
    })
  }
  const unread = (field: AutomationDraftField) =>
    draft.unread.some((one) => one.field === field)
  if (fields.trigger === undefined && !unread("trigger")) {
    notes.push({
      key: "missing-trigger",
      kind: "missing",
      text: startGapLine(fields.event?.event ?? null),
      field: "trigger",
    })
  }
  if (fields.prompt === undefined && !unread("prompt")) {
    notes.push({
      key: "missing-prompt",
      kind: "missing",
      text:
        kind === "reminder"
          ? "Add what to remind you of."
          : "Add what the agent must do.",
      field: "prompt",
    })
  }
  // A run in no repository is allowed, and never in silence.
  if (kind === "run" && fields.place === undefined) {
    const place = placeName(defaults.place)
    notes.push({
      key: "place",
      kind: "place",
      text: place === null ? "Works in no repository." : `Works in ${place}.`,
      field: "place",
    })
  }
  return notes
}

/**
 * The preview of a draft. An event with no repository takes the one of the
 * place here and not in the read, so a place that comes later completes it.
 */
export function previewOf(
  read: AutomationDraft,
  defaults: DraftDefaults,
  {
    now,
    limits,
    placeName = repositoryLabel,
  }: {
    now: Date
    limits: AutomationLimits | null
    placeName?: PlaceName
  },
): DraftPreview {
  const answer = withEventRepository(
    { state: "read", draft: read },
    defaults.place?.repository,
  )
  const draft = answer.state === "read" ? answer.draft : read
  const { fields } = draft
  const { kind = "run", trigger } = fields
  const create = createOf(fields, defaults)
  const refusal =
    trigger === undefined ? null : refusalOf(kind, trigger, limits, now)
  const told = trigger === undefined ? null : describeTrigger(trigger, now)
  const place = placeName(fields.place ?? defaults.place)
  // An event names a repository itself, so the words say which one is which.
  const source = trigger?.kind === "event" ? trigger.filter.repository : null
  const where =
    kind === "reminder"
      ? ""
      : place === null || place.toLowerCase() === source
        ? `, on ${defaults.runnerName}`
        : `, ${source === null ? "" : "with the work "}in ${place} on ${defaults.runnerName}`
  return {
    kind,
    name: fields.name ?? null,
    prompt: fields.prompt ?? null,
    trigger: trigger ?? null,
    event:
      trigger?.kind === "event"
        ? trigger.event
        : trigger === undefined
          ? (fields.event?.event ?? null)
          : null,
    summary: told === null ? null : `${told.words}${where}`,
    next:
      trigger?.kind !== "time" || told === null
        ? []
        : told.next.map(({ at }) => ({ at, text: timeText(at, trigger) })),
    notes: notesOf(draft, kind, defaults, placeName),
    gap:
      trigger === undefined
        ? "trigger"
        : fields.prompt === undefined
          ? "prompt"
          : null,
    refusal,
    create: refusal === null ? create : null,
  }
}
