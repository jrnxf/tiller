// The form of an automation as plain data (automations spec 5.15): the value
// of each field, where it comes from, what is wrong with it, and the body of
// the save.
//
// A value has three layers. What the owner changed by hand wins, then what
// the sentence says, then the base: the defaults for a new automation, or
// the live automation for an edit. So the summary, the controls and the save
// all read one value, and a change of another device shows at once.
import { modeName } from "@jrnxf/tiller/chat/client"
import {
  automationCreateSchema,
  automationDraftSchema,
  automationResultSchema,
  automationTriggerSchema,
  AUTOMATION_PROMPT_MAX,
  isWiderMode,
  rankedModesOf,
  REMINDER_TEXT_MAX,
  threadPlaceSchema,
  type Automation,
  type AutomationCreate,
  type AutomationDraft,
  type AutomationDraftField,
  type AutomationDraftFields,
  type AutomationPatch,
  type AutomationSettings,
  type AutomationTrigger,
  type ThreadPlace,
  type TimeTrigger,
} from "@jrnxf/tiller/chat/protocol"
import {
  AutomationError,
  checkRunRule,
  dueAfter,
} from "@shared/automations/limits"
import { ownerModeOf } from "@shared/automations/modes"
import { z } from "zod"

import { isOfSuggestion } from "./automation-suggestions"
import {
  eventGap,
  formOfEvent,
  triggerOfEvent,
  type EventInput,
} from "./event-parts"
import {
  formOfTrigger,
  sameTrigger,
  scheduleFormSchema,
  scheduleGap,
  slowerRules,
  triggerOfForm,
  type HourStep,
  type ScheduleForm,
} from "./schedule-parts"

const NAME_MAX = 80

/** The model of the runs. "" is the default model of the provider. */
const modelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  effort: z.string().nullable(),
})
export type FormModel = z.infer<typeof modelSchema>

const baseSchema = z.object({
  kind: z.enum(["run", "reminder"]),
  name: z.string(),
  prompt: z.string(),
  trigger: automationTriggerSchema.nullable(),
  timeZone: z.string(),
  place: threadPlaceSchema.nullable(),
  runner: z.string().nullable(),
  model: modelSchema,
  result: automationResultSchema,
  quiet: z.boolean(),
  mode: z.string(),
  cap: z.number(),
  /**
   * A reminder that writes in a thread. It has the runner of that thread, so
   * the form does not choose one.
   */
  line: z.boolean().default(false),
})
/** The lowest layer: the defaults, or the live automation. */
export type FormBase = z.infer<typeof baseSchema>

/** What the owner changed by hand. A field that is not here did not change. */
const handSchema = z
  .object({
    kind: z.enum(["run", "reminder"]),
    name: z.string(),
    prompt: z.string(),
    schedule: scheduleFormSchema,
    timeZone: z.string(),
    place: threadPlaceSchema.nullable(),
    runner: z.string(),
    model: modelSchema,
    result: automationResultSchema,
    quiet: z.boolean(),
    mode: z.string(),
    /** The text of the field, so it can be empty while the owner types. */
    cap: z.string(),
  })
  .partial()
export type FormHand = z.infer<typeof handSchema>
export type FormField = keyof FormHand

const pickedSchema = baseSchema.pick({
  runner: true,
  model: true,
  place: true,
})
export type FormPicked = z.infer<typeof pickedSchema>

/** What the form keeps when the owner leaves it. */
export const formStateSchema = z.object({
  text: z.string(),
  draft: automationDraftSchema.nullable(),
  /** The text that the draft came from. A newer text has to be read. */
  read: z.string().nullable(),
  hand: handSchema,
  /** The owner opened the fields with no sentence. */
  manual: z.boolean(),
  /** The fields where a new sentence says another thing than the owner. */
  clash: z.array(z.string()),
  /**
   * The live automation when the owner made the first change, to see what
   * another device changed after it. Null for a new one.
   */
  opened: baseSchema.nullable(),
  /** The text that the screen before the form handed over. */
  handed: z.string().nullable(),
  /**
   * The runner and the folder before the owner chose another runner. A folder
   * that the next runner does not have comes back with this one.
   */
  home: z
    .object({
      runner: z.string().nullable(),
      place: threadPlaceSchema.nullable(),
    })
    .nullable(),
  /**
   * What a new one takes where nothing else says it. It stays with the form,
   * so a thread that works does not move a kept form to another repository.
   */
  picked: pickedSchema.optional(),
})
export type FormState = z.infer<typeof formStateSchema>

export const emptyForm: FormState = {
  text: "",
  draft: null,
  read: null,
  hand: {},
  manual: false,
  clash: [],
  opened: null,
  handed: null,
  home: null,
}

/** True when a form holds something that the owner would miss. */
export const holdsWork = ({ text, draft, hand }: FormState) =>
  text.trim() !== "" || draft !== null || Object.keys(hand).length > 0

/** The values of the form, from its three layers. */
export type FormValues = Omit<FormBase, "cap"> & {
  schedule: ScheduleForm
  /** The repository of an event that names none, or null. */
  home: string | null
  /** Null while the field holds no whole number. */
  cap: number | null
}

/** `2027-03-01` in a zone. */
export function dateIn(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
}

const DAY = 86_400_000

/** The zone of a time. An event has none. */
const zoneOf = (trigger: AutomationTrigger | null | undefined) =>
  trigger?.kind === "time" ? trigger.rule.timeZone : undefined

const inZone = (
  trigger: AutomationTrigger,
  timeZone: string,
): AutomationTrigger =>
  trigger.kind === "event" || trigger.rule.timeZone === timeZone
    ? trigger
    : { ...trigger, rule: { ...trigger.rule, timeZone } }

/** What the sentence says about when it starts, or undefined. */
const readStart = ({ trigger, event }: AutomationDraftFields) =>
  trigger ?? event

/**
 * The controls of "When" with no change by hand. The part that does not count
 * keeps what the automation has, for a look at it.
 */
function scheduleOf(
  saved: AutomationTrigger | null,
  { trigger, event }: AutomationDraftFields,
  tomorrow: string,
): ScheduleForm {
  const under = formOfTrigger(saved, tomorrow)
  if (trigger?.kind === "time") {
    return { ...formOfTrigger(trigger, tomorrow), event: under.event }
  }
  const named = trigger ?? event
  return named === undefined
    ? under
    : { ...under, start: "event", event: formOfEvent(named) }
}

/** The trigger of the controls, or null while they do not make one. */
const triggerOf = (
  schedule: ScheduleForm,
  timeZone: string,
  home: string | null,
): AutomationTrigger | null =>
  schedule.start === "event"
    ? triggerOfEvent(schedule.event, home)
    : triggerOfForm(schedule, timeZone)

/**
 * The repository of an event that names none: the one of the event that the
 * automation has, or the one of the place.
 */
function homeOf(
  { trigger, place }: Pick<FormBase, "trigger" | "place">,
  { draft, hand }: Pick<FormState, "draft" | "hand">,
): string | null {
  if (trigger?.kind === "event") return trigger.filter.repository
  const now =
    hand.place === undefined ? (draft?.fields.place ?? place) : hand.place
  return now?.repository ?? null
}

export function valuesOf(
  base: FormBase,
  { draft, hand }: Pick<FormState, "draft" | "hand">,
  settings: Pick<AutomationSettings, "modes">,
  now: number,
  /** The kind of an automation that exists never changes. */
  fixedKind: boolean,
): FormValues {
  const read = draft?.fields ?? {}
  const under = readStart(read) === undefined ? base.trigger : read.trigger
  const timeZone = hand.timeZone ?? zoneOf(under) ?? base.timeZone
  const model = hand.model ?? base.model
  const home = homeOf(base, { draft, hand })
  const schedule =
    hand.schedule ?? scheduleOf(base.trigger, read, dateIn(now + DAY, timeZone))
  return {
    kind: fixedKind ? base.kind : (hand.kind ?? read.kind ?? base.kind),
    name: hand.name ?? read.name ?? base.name,
    prompt: hand.prompt ?? read.prompt ?? base.prompt,
    schedule,
    home,
    timeZone,
    // A rule that no control changed stays as its writer wrote it.
    trigger:
      hand.schedule === undefined && under != null
        ? inZone(under, timeZone)
        : triggerOf(schedule, timeZone, home),
    place: hand.place === undefined ? (read.place ?? base.place) : hand.place,
    runner: hand.runner ?? base.runner,
    model,
    result: hand.result ?? read.result ?? base.result,
    quiet: hand.quiet ?? read.quiet ?? base.quiet,
    line: base.line,
    // The modes of two providers do not fit each other.
    mode:
      hand.mode ??
      (model.provider === base.model.provider
        ? base.mode
        : ownerModeOf(settings, model.provider)),
    cap:
      hand.cap === undefined
        ? base.cap
        : /^\d{1,4}$/.test(hand.cap.trim())
          ? Number(hand.cap)
          : null,
  }
}

/**
 * The base of a new one: what its form took when it opened, and the defaults
 * of the machine that the settings are of.
 */
export function baseOfPicked(
  base: FormBase,
  picked: FormPicked,
  settings: AutomationSettings,
): FormBase {
  const { runner, model, place } = picked
  const { result, quiet } = settings.defaults
  const mode = ownerModeOf(settings, model.provider)
  const cap = settings.limits.runsPerDay
  return { ...base, runner, model, place, result, quiet, mode, cap }
}

/** The live automation as the base of an edit. */
export function baseOfLive(live: Automation, defaults: FormBase): FormBase {
  const { kind, name, prompt, trigger } = live
  const timeZone = zoneOf(trigger) ?? defaults.timeZone
  const own = { kind, name, prompt, trigger, timeZone }
  if (kind === "reminder") {
    // At a time and with no thread, it has no runner. The one of the defaults
    // is what the form offers for a GitHub event.
    return {
      ...defaults,
      ...own,
      place: null,
      runner: live.runner ?? defaults.runner,
      line: live.thread !== null,
    }
  }
  return {
    ...own,
    place: live.place,
    runner: live.runner,
    model: {
      provider: live.provider ?? defaults.model.provider,
      model: live.model ?? "",
      effort: live.effort,
    },
    result: live.result ?? defaults.result,
    quiet: live.quiet ?? defaults.quiet,
    mode: live.permissionMode ?? defaults.mode,
    cap: live.dailyCap ?? defaults.cap,
    line: false,
  }
}

// --- Where a value comes from -----------------------------------------------

/** The field of a sentence behind each field of the form. */
const READ_FIELD: Partial<Record<FormField, AutomationDraftField>> = {
  kind: "kind",
  name: "name",
  prompt: "prompt",
  schedule: "trigger",
  place: "place",
  result: "result",
  quiet: "quiet",
}

/**
 * Where the value of a field comes from. `guess`: from the sentence, in words
 * that can mean more than one thing. `own`: the owner wrote it, or it was
 * saved before.
 */
export type Mark = "sentence" | "guess" | "default" | "changed" | "own"

export function markOf(
  field: FormField,
  form: Pick<FormState, "draft" | "hand">,
  base: FormBase,
  edit: boolean,
): Mark {
  const { draft, hand } = form
  if (hand[field] !== undefined) return edit ? "changed" : "own"
  const under = edit ? "own" : "default"
  if (field === "timeZone") {
    const zone = zoneOf(draft?.fields.trigger)
    return zone === undefined || zone === base.timeZone ? under : "sentence"
  }
  const read = READ_FIELD[field]
  if (read === undefined || draft == null || !says(draft.fields, read)) {
    return under
  }
  return draft.guesses.some((guess) => guess.field === read)
    ? "guess"
    : "sentence"
}

/** Whether the sentence says something about a field. */
const says = (fields: AutomationDraftFields, field: AutomationDraftField) =>
  (field === "trigger" ? readStart(fields) : fields[field]) !== undefined

const samePlace = (a: ThreadPlace | null, b: ThreadPlace | null) =>
  a?.folder === b?.folder && a?.repository === b?.repository

const sameModel = (a: FormModel, b: FormModel) =>
  a.provider === b.provider && a.model === b.model && a.effort === b.effort

/**
 * The form with a change by hand. Fields that lean on the changed one go
 * with it: a mode belongs to its provider, and a folder to its runner.
 */
export function withHand(
  form: FormState,
  change: FormHand,
  base: FormBase,
  edit: boolean,
): FormState {
  const hand = { ...form.hand, ...change }
  if (
    change.model !== undefined &&
    change.model.provider !== (form.hand.model ?? base.model).provider
  ) {
    delete hand.mode
  }
  return {
    ...form,
    hand,
    clash: form.clash.filter((field) => !(field in change)),
    home: change.place === undefined ? form.home : null,
    opened: form.opened ?? (edit ? base : null),
  }
}

/**
 * The form with another runner. A folder of one Mac means nothing on the next
 * one, so `find` gives the folder there that holds the same repository. The
 * first folder stays in `home`, for a way back.
 */
export function withRunner(
  form: FormState,
  runner: string,
  values: Pick<FormValues, "runner" | "place">,
  find: (place: ThreadPlace) => ThreadPlace | null,
  base: FormBase,
  edit: boolean,
): FormState {
  if (runner === values.runner) return form
  const home = form.home ?? { runner: values.runner, place: values.place }
  if (home.place === null) return withHand(form, { runner }, base, edit)
  const place = runner === home.runner ? home.place : find(home.place)
  return { ...withHand(form, { runner, place }, base, edit), home }
}

/** The form with one change by hand taken back. */
export function withoutHand(form: FormState, field: FormField): FormState {
  const hand = { ...form.hand }
  delete hand[field]
  // The zone of a rule goes with the rule.
  if (field === "schedule") delete hand.timeZone
  return {
    ...form,
    hand,
    clash: form.clash.filter(
      (one) => one !== field && !(field === "schedule" && one === "timeZone"),
    ),
    home: field === "place" || field === "runner" ? null : form.home,
  }
}

/** The form with the value of the base in a field. */
export function withBase(form: FormState, field: FormField): FormState {
  const next = withoutHand(form, field)
  const read = READ_FIELD[field]
  if (next.draft === null || read === undefined) return next
  const fields = { ...next.draft.fields }
  delete fields[read]
  if (read === "trigger") delete fields.event
  return { ...next, draft: { ...next.draft, fields } }
}

/**
 * The form after a sentence was read. A field that the owner changed by hand
 * stays as the owner left it. Where the sentence says another thing, the
 * field goes in `clash`, and the form shows both.
 */
export function withDraft(
  form: FormState,
  draft: AutomationDraft,
  base: FormBase,
  edit: boolean,
): FormState {
  const { fields } = draft
  const { hand } = form
  const zone = zoneOf(fields.trigger)
  const home = homeOf(base, { draft, hand })
  const said =
    fields.trigger ??
    (fields.event && triggerOfEvent(formOfEvent(fields.event), home))
  const other: Partial<Record<FormField, boolean>> = {
    kind: hand.kind !== fields.kind,
    name: hand.name !== fields.name,
    prompt: hand.prompt !== fields.prompt,
    schedule:
      hand.schedule !== undefined &&
      said != null &&
      !sameTrigger(triggerOf(hand.schedule, zone ?? base.timeZone, home), said),
    place: !samePlace(hand.place ?? null, fields.place ?? null),
    result: hand.result !== fields.result,
    quiet: hand.quiet !== fields.quiet,
  }
  const clash = (Object.keys(READ_FIELD) as FormField[]).filter((field) => {
    const read = READ_FIELD[field]
    return (
      hand[field] !== undefined &&
      read !== undefined &&
      says(fields, read) &&
      other[field] === true
    )
  })
  // The read of a sentence with no zone gets the zone of the form, so another
  // zone is one that the sentence names.
  if (
    hand.timeZone !== undefined &&
    zone !== undefined &&
    zone !== hand.timeZone
  ) {
    clash.push("timeZone")
  }
  return {
    ...form,
    draft,
    read: form.text.trim(),
    clash,
    opened: form.opened ?? (edit ? base : null),
  }
}

/** The form with another text. With no text, nothing of the sentence stays. */
export const withText = (form: FormState, text: string): FormState => ({
  ...form,
  text,
  ...(text.trim() === "" && { draft: null, read: null, clash: [] }),
})

/** The fields that another device changed since the owner's first change. */
export function changedElsewhere(
  opened: FormBase | null,
  base: FormBase,
): FormField[] {
  if (opened === null) return []
  const fields: [FormField, boolean][] = [
    ["name", opened.name === base.name],
    ["prompt", opened.prompt === base.prompt],
    ["schedule", sameTrigger(opened.trigger, base.trigger)],
    ["place", samePlace(opened.place, base.place)],
    ["runner", opened.runner === base.runner],
    ["model", sameModel(opened.model, base.model)],
    ["result", opened.result === base.result],
    ["quiet", opened.quiet === base.quiet],
    ["mode", opened.mode === base.mode],
    ["cap", opened.cap === base.cap],
  ]
  return fields.filter(([, equal]) => !equal).map(([field]) => field)
}

// --- What is wrong ----------------------------------------------------------

/**
 * Why a field cannot be saved. A `gap` is a value that is not there yet, so
 * the form says it only after the owner tried to save. Each other problem
 * shows at once.
 */
export type Problem = {
  text: string
  gap?: true
  tooOften?: true
  /** The input of an event that it is about. */
  at?: EventInput
}
export type Problems = Partial<Record<FormField, Problem>>

const gap = (text: string): Problem => ({ text, gap: true })

function scheduleProblem(
  { kind, trigger, schedule, home }: FormValues,
  settings: Pick<AutomationSettings, "limits">,
  live: AutomationTrigger | null,
  now: number,
): Problem | null {
  if (schedule.start === "event") {
    const missing = eventGap(schedule.event, home)
    return missing === null ? null : { ...missing, gap: true }
  }
  if (trigger === null) return gap(scheduleGap(schedule) ?? "Choose a time.")
  // The rule of now is good, also when a limit changed since.
  if (live !== null && sameTrigger(trigger, live)) return null
  try {
    dueAfter(trigger, new Date(now))
    if (kind === "run") checkRunRule(trigger, settings.limits, new Date(now))
    return null
  } catch (error) {
    if (!(error instanceof AutomationError)) throw error
    return error.code === "too_often"
      ? { text: error.message, tooOften: true }
      : { text: error.message }
  }
}

/** Whether the owner's default refuses a mode. */
export const isTooWide = (
  provider: string,
  mode: string,
  settings: Pick<AutomationSettings, "modes">,
) =>
  isWiderMode(
    { provider, mode },
    { provider, mode: ownerModeOf(settings, provider) },
  )

function modeProblem(
  { model: { provider }, mode }: FormValues,
  settings: Pick<AutomationSettings, "modes">,
): Problem | null {
  const own = ownerModeOf(settings, provider)
  const known = rankedModesOf(provider)
  if (known !== null && !known.includes(mode)) {
    return { text: `Choose a permission mode. The one of now is not known.` }
  }
  return isTooWide(provider, mode, settings)
    ? {
        text: `${modeName(mode)} is wider than your default mode. Choose ${own === "" ? "the default of the agent" : modeName(own)}${known === null ? "" : " or a narrower one"}.`,
      }
    : null
}

/** What stops a save, by field. */
export function problemsOf(
  values: FormValues,
  settings: AutomationSettings,
  /** The live automation of an edit. */
  live: FormBase | null,
  now: number,
): Problems {
  const { kind, name, prompt, runner, cap } = values
  const run = kind === "run"
  const promptMax = run ? AUTOMATION_PROMPT_MAX : REMINDER_TEXT_MAX
  const most = settings.limits.runsPerDay
  const found: Record<string, Problem | null> = {
    name:
      name.trim() === ""
        ? gap("Give it a name.")
        : name.trim().length > NAME_MAX
          ? { text: `The name has at most ${NAME_MAX} characters.` }
          : null,
    prompt:
      prompt.trim() === ""
        ? gap(run ? "Write what the agent does." : "Write what to tell you.")
        : prompt.length > promptMax
          ? {
              text: `${run ? "The prompt" : "The text of a reminder"} has at most ${promptMax.toLocaleString()} characters. This one has ${prompt.length.toLocaleString()}.`,
            }
          : null,
    schedule: scheduleProblem(values, settings, live?.trigger ?? null, now),
    // A runner reads GitHub, so a reminder on an event needs one too.
    runner:
      runner === null && (run || values.schedule.start === "event")
        ? gap(run ? "Choose where it runs." : "Choose what checks GitHub.")
        : null,
    ...(run && {
      mode: modeProblem(values, settings),
      cap:
        cap === null || cap < 1
          ? { text: `Write a number from 1 to ${most}.` }
          : // A cap from before a lower limit can stay.
            cap > most && cap !== live?.cap
            ? { text: `Your limit is ${most} runs a day for each automation.` }
            : null,
    }),
  }
  return Object.fromEntries(
    Object.entries(found).filter(([, problem]) => problem !== null),
  )
}

/** The code of a refusal of the service, and the field that it is about. */
const REFUSED_FIELD: Readonly<Record<string, FormField>> = {
  never_due: "schedule",
  too_far: "schedule",
  too_often: "schedule",
  ended: "schedule",
  daily_cap: "cap",
  mode_too_wide: "mode",
  name_taken: "name",
}

export function fieldOfRefusal(code: string): FormField | null {
  return Object.hasOwn(REFUSED_FIELD, code)
    ? (REFUSED_FIELD[code] ?? null)
    : null
}

/** The nearest rule that the limits allow, or null. */
export function slowerRule(
  trigger: AutomationTrigger,
  settings: Pick<AutomationSettings, "limits">,
  now: number,
): { every: HourStep | null; trigger: TimeTrigger } | null {
  return (
    slowerRules(trigger).find((rule) => {
      try {
        checkRunRule(rule.trigger, settings.limits, new Date(now))
        return true
      } catch (error) {
        if (error instanceof AutomationError) return false
        throw error
      }
    }) ?? null
  )
}

// --- The save ---------------------------------------------------------------

/** The body of `POST /v1/automations`: each value that the owner saw. */
export function createOf(values: FormValues): AutomationCreate | null {
  const { kind, name, prompt, trigger, runner, place, model } = values
  const own = {
    kind,
    name: name.trim(),
    prompt,
    trigger,
    madeBy: { kind: isOfSuggestion({ kind, prompt }) ? "suggestion" : "page" },
  }
  const body = automationCreateSchema.safeParse(
    kind === "reminder"
      ? { ...own, ...(trigger?.kind === "event" && { runner }) }
      : {
          ...own,
          runner,
          ...(place !== null && { place }),
          result: values.result,
          provider: model.provider,
          model: model.model,
          ...(model.effort !== null && { effort: model.effort }),
          permissionMode: values.mode,
          quiet: values.quiet,
          dailyCap: values.cap,
        },
  )
  return body.success ? body.data : null
}

/**
 * The runner of a reminder with no thread: the one that reads GitHub for its
 * event. At a time it has none, and the service refuses one.
 */
const readerOf = ({
  trigger,
  runner,
}: Pick<FormBase, "trigger" | "runner">): string | null =>
  trigger?.kind === "event" ? runner : null

/**
 * The body of `PATCH /v1/automations/:id`: only what differs from the live
 * automation, so a change of another device stays. It never names `thread`:
 * the service drops the thread of a run that moves, and a reminder keeps its
 * own.
 */
export function patchOf(values: FormValues, live: FormBase): AutomationPatch {
  const { model } = values
  const name = values.name.trim()
  return {
    ...(name !== live.name && { name }),
    ...(values.prompt !== live.prompt && { prompt: values.prompt }),
    ...(values.trigger !== null &&
      !sameTrigger(values.trigger, live.trigger) && {
        trigger: values.trigger,
      }),
    ...(live.kind === "reminder" &&
      !live.line &&
      readerOf(values) !== readerOf(live) && { runner: readerOf(values) }),
    ...(live.kind === "run" && {
      ...(values.runner !== live.runner && { runner: values.runner }),
      ...(!samePlace(values.place, live.place) && { place: values.place }),
      ...(values.result !== live.result && { result: values.result }),
      ...(model.provider !== live.model.provider && {
        provider: model.provider,
      }),
      ...(model.model !== live.model.model && { model: model.model }),
      ...(model.effort !== live.model.effort && { effort: model.effort }),
      ...(values.mode !== live.mode && { permissionMode: values.mode }),
      ...(values.quiet !== live.quiet && { quiet: values.quiet }),
      ...(values.cap !== null &&
        values.cap !== live.cap && { dailyCap: values.cap }),
    }),
  }
}

/** The next run cannot use the thread of the runs before it. */
export function leavesThread(values: FormValues, live: FormBase): boolean {
  return (
    live.kind === "run" &&
    (values.runner !== live.runner ||
      values.model.provider !== live.model.provider ||
      !samePlace(values.place, live.place))
  )
}
