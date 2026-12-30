// The automation tools: `automations.remind`, `automate`, `change`, `pause`,
// `resume`, `delete` and `list` (automations spec 5.12). With them, the owner
// makes a reminder or an automation with a plain sentence in a thread, and
// changes it with a later one. The clock of this runner keeps them
// (`runner/clock/`), so each tool calls it in the same process.
//
// The rules of a call from a thread are here:
// - The time zone is that of the device that sent the message of the owner.
//   No tool reads the zone of this machine.
// - A turn that an automation, the watch or another thread started has no
//   words of the owner. It can list and pause, and it makes and changes
//   nothing, so no automation makes more of them by itself.
// - A thread acts only on the automations that it made. The clock reaches
//   each automation of this runner.
// - No automation runs in a wider mode than the live mode of this thread. The
//   clock knows only the limits of the owner.
//
// Each change writes one `automation.link` entry: the receipt of the owner.

import {
  type Automation,
  type AutomationCreate,
  type AutomationFields,
  type AutomationLinkEvent,
  type AutomationPatch,
  type AutomationTrigger,
  type EventDraft,
  type TimeTrigger,
  AUTOMATION_LINK_PROMPT_MAX,
  automationTriggerSchema,
  defaultModeOf,
  eventTriggerIn,
  gitHubEventNameSchema,
  isTimeZone,
  isWiderMode,
  type ModeOfProvider,
  type ThreadPlace,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { mayChange } from "./modes"
import {
  type Caller,
  defineTool,
  fail,
  ok,
  type ThreadTool,
  type ToolContext,
  type ToolResult,
} from "./tool"

import type { ClockAnswer } from "../clock/clock"

/** The sentence of a message with no time zone (automations spec 5.12). */
export const NO_ZONE =
  "No time zone came with the message. Ask the owner for their time zone."

/** With no open app and no phone, nobody would see a reminder. */
export const NO_ROUTE =
  "Nobody would see this reminder now, so tell the owner to keep the Mac app open with its alerts on, or to pair a phone in Settings → Phone."

/** A sentence for the agent, as the result of the tool. */
class Refusal extends Error {}

const refuse = (message: string): never => {
  throw new Refusal(message)
}

/** Runs the work of a tool, and turns a refusal into its sentence. */
async function guarded(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof Refusal) return fail(error.message)
    throw error
  }
}

/** Refuses a turn that the owner did not start (see the head of the file). */
function checkAsked({ caller, signal }: ToolContext): void {
  if (signal.aborted) refuse("The calling turn ended.")
  if (caller.asked === null) {
    refuse(
      "No message of the owner started this turn, so it can only list and pause automations. Tell the owner what you would make or change.",
    )
  }
}

/**
 * The context as it is now. The owner can stop the turn or narrow the mode
 * after the call came. So each tool takes this after its last read, and writes
 * with no wait in between.
 */
function live(context: ToolContext): ToolContext {
  const { caller, runner, signal } = context
  const now = runner.caller(caller.thread)
  if (signal.aborted || now === null || now.turn !== caller.turn) {
    return refuse("The calling turn ended.")
  }
  return { ...context, caller: now }
}

function ownThread({ caller, runner }: ToolContext): ThreadSummary {
  return (
    runner.threads().find(({ id }) => id === caller.thread) ??
    refuse("This runner holds no such thread.")
  )
}

// --- The time ----------------------------------------------------------------

const timeFields = {
  cron: z
    .string()
    .optional()
    .describe(
      'For a time that repeats: a cron rule of five fields in the local time of the owner. Every weekday at 9 is "0 9 * * 1-5".',
    ),
  at: z
    .string()
    .optional()
    .describe(
      "For one time: the local date and time of the owner, with no offset, like 2027-03-01T09:00. list gives the date and the time now.",
    ),
  timeZone: z
    .string()
    .optional()
    .describe(
      "Leave it out: the time zone of the device of the owner counts. Give an IANA name, like Europe/Paris, only when the owner named a zone or a city. Never take it from this machine.",
    ),
}

type TimeInput = {
  cron?: string | undefined
  at?: string | undefined
  timeZone?: string | undefined
}

const noSuchZone = (zone: string) =>
  `"${zone}" is not an IANA time zone. Give a name like Europe/Paris.`

/** The zone of the device that sent the message of the owner, or null. */
function deviceZone({ asked }: Caller): string | null {
  const zone = asked?.timeZone
  return zone != null && isTimeZone(zone) ? zone : null
}

/**
 * The trigger of the input, or null when it names no time. `before` is the
 * trigger that a change starts from: a zone alone keeps its rule.
 */
function triggerOf(
  { cron, at, timeZone: named }: TimeInput,
  { caller }: ToolContext,
  before?: AutomationTrigger,
): AutomationTrigger | null {
  if (cron !== undefined && at !== undefined) {
    return refuse("Give cron for a time that repeats or at for one time.")
  }
  if (cron === undefined && at === undefined && named === undefined) return null
  if (named !== undefined && !isTimeZone(named)) {
    return refuse(noSuchZone(named))
  }
  const device = deviceZone(caller)
  const old = before?.kind === "time" ? before.rule : null
  if (before?.kind === "event" && cron === undefined && at === undefined) {
    return refuse(
      "This one starts on a GitHub event, so it has no time zone. Give cron or at to start it at a time instead.",
    )
  }
  const kept = old?.timeZone ?? null
  // A new time for a zone that the owner may have named, such as Paris: only
  // the agent can know which of the two zones the sentence means.
  if (
    named === undefined &&
    kept !== null &&
    device !== null &&
    kept !== device
  ) {
    return refuse(
      `This one is in the time zone ${kept}, and the device of the owner is in ${device}. Call change again with timeZone: the zone that the owner means.`,
    )
  }
  const timeZone = named ?? kept ?? device
  if (timeZone === null) return refuse(NO_ZONE)
  const rule =
    cron !== undefined
      ? { type: "cron", cron, timeZone }
      : at !== undefined
        ? { type: "once", at, timeZone }
        : old === null
          ? refuse("Give cron for a time that repeats or at for one time.")
          : { ...old, timeZone }
  const parsed = automationTriggerSchema.safeParse({ kind: "time", rule })
  if (parsed.success) return parsed.data
  return refuse(
    at === undefined
      ? (parsed.error.issues[0]?.message ?? "The cron rule is not valid.")
      : `"${at}" is not a time. Write the local time with no offset, like 2027-03-01T09:00.`,
  )
}

// --- The event ---------------------------------------------------------------

const eventFields = {
  event: gitHubEventNameSchema
    .optional()
    .describe(
      "To start on an event of GitHub, not at a time. pull_request.opened: a pull request opens. issue.opened: an issue opens. label.added: a label is added to an issue or a pull request. check.failed: a check fails, or a branch goes red. There is no other event: for a merge, a push, a comment or a review, make nothing and tell the owner which four there are.",
    ),
  filter: z
    .strictObject({
      repository: z
        .string()
        .optional()
        .describe(
          "Where the event happens, as owner/name. Leave it out for the one that the agent works in.",
        ),
      label: z
        .string()
        .optional()
        .describe("For label.added, and needed there: the name of the label."),
      branch: z
        .string()
        .optional()
        .describe(
          "For check.failed, only for a branch that is not the default one, like release. For main or master, leave it out: the default branch counts then, whatever its name is.",
        ),
      pullRequests: z
        .boolean()
        .optional()
        .describe("For check.failed. True: the open pull requests, no branch."),
      from: z
        .enum(["writers", "anyone"])
        .optional()
        .describe(
          "Who can start it: people with write access by default. Give anyone only when the owner says that strangers or forks count.",
        ),
      mine: z
        .boolean()
        .optional()
        .describe(
          "For pull_request.opened and issue.opened. True: also what the owner opens, which starts nothing by default.",
        ),
    })
    .optional()
    .describe("Which events count. Give it only with event, and whole."),
}

type StartInput = TimeInput & {
  event?: EventDraft["event"] | undefined
  filter?: Record<string, unknown> | undefined
}

/**
 * The trigger of the input: an event, or a time. Null when it names neither.
 * `repository` is the one of an event that names none.
 */
function startOf(
  // The whole input of a tool comes here, so each field is named.
  { event, filter = {}, cron, at, timeZone }: StartInput,
  context: ToolContext,
  repository: string | undefined,
  before?: AutomationTrigger,
): AutomationTrigger | null {
  if (event === undefined) {
    if (Object.keys(filter).length > 0) {
      refuse("Give event with the filter, and the whole filter.")
    }
    return triggerOf({ cron, at, timeZone }, context, before)
  }
  if ((cron ?? at ?? timeZone) !== undefined) {
    refuse("Give a time or an event, not both. An event has no time zone.")
  }
  const { repository: named = repository, ...rest } = filter
  if (typeof named !== "string") {
    return refuse(
      "This thread has no repository on GitHub. Ask the owner for one, as owner/name.",
    )
  }
  const trigger = eventTriggerIn({ event, filter: rest }, named)
  if (trigger.success) return trigger.data
  return refuse(trigger.error.issues[0]?.message ?? "The filter is not valid.")
}

/** "Mon, Dec 28, 2026, 9:00 AM", in the zone of the automation. */
function timeText(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(at)
}

// --- The mode ----------------------------------------------------------------

/** The live mode of the thread: the limit of an automation that it makes. */
function threadMode(context: ToolContext): ModeOfProvider {
  return { provider: ownThread(context).provider, mode: context.caller.mode }
}

/**
 * Refuses an automation that runs an agent, when this thread may not change
 * anything, or when the automation would run in a wider mode than it.
 */
function checkMode(
  context: ToolContext,
  target: ModeOfProvider,
  named: boolean,
): void {
  const { modes, mode } = context.caller
  if (!mayChange(modes, mode)) {
    refuse(
      `The thread is in the mode "${mode}", which starts no work that changes something. Ask the owner to change the mode.`,
    )
  }
  if (!isWiderMode(target, threadMode(context))) return
  refuse(
    named
      ? `The mode "${target.mode}" is wider than the mode "${mode}" of this thread. Choose a mode that is not wider.`
      : `This automation runs in the mode "${target.mode}", which is wider than the mode "${mode}" of this thread. Give it a mode that is not wider too, or ask the owner to change the mode of this thread.`,
  )
}

/** The narrower of the mode of the thread and the default of the owner. */
function defaultMode(
  thread: ModeOfProvider,
  modes: Readonly<Record<string, string>>,
): string {
  const { provider } = thread
  const mode = Object.hasOwn(modes, provider)
    ? (modes[provider] ?? defaultModeOf(provider))
    : defaultModeOf(provider)
  return isWiderMode({ provider, mode }, thread) ? thread.mode : mode
}

function checkModel(context: ToolContext, model: string): void {
  const models = context.runner.driver(context.caller.thread)?.models ?? []
  if (models.some(({ value }) => value === model)) return
  refuse(
    `No such model. The models: ${models.map(({ value }) => value).join(", ")}.`,
  )
}

// --- The place ---------------------------------------------------------------

/**
 * The place of an automation of this thread. A worktree goes when its thread
 * is archived, so a new thread of the automation works in the main checkout.
 */
function placeOf(place: ThreadPlace): ThreadPlace {
  const { worktree, repository } = place
  if (worktree === undefined) return place
  return {
    ...(repository === undefined ? {} : { repository }),
    folder: worktree.main,
  }
}

/** The place of a repository that the owner named: one that they trust. */
function repositoryPlace(name: string, context: ToolContext): ThreadPlace {
  const own = placeOf(ownThread(context).place)
  const wanted = name.trim().toLowerCase()
  if (own.repository?.toLowerCase() === wanted) return own
  const { repositories } = context.runner
  const known = repositories
    .list()
    .filter(
      ({ folder, exists }) =>
        exists && repositories.trusted(folder).kind === "trusted",
    )
  const found = known.find(
    ({ folder, repository }) =>
      folder === name.trim() || repository?.toLowerCase() === wanted,
  )
  if (found === undefined) {
    const names = known.map(({ folder, repository }) => repository ?? folder)
    return refuse(
      `The owner trusts no folder of "${name}" on this machine. ${names.length === 0 ? "They trust none yet." : `The ones they trust: ${names.join(", ")}.`}`,
    )
  }
  return {
    folder: found.folder,
    ...(found.repository === null ? {} : { repository: found.repository }),
  }
}

// --- The answer and the receipt ----------------------------------------------

function timesOf({ rule }: TimeTrigger, next: readonly number[]) {
  return {
    ...(rule.type === "cron" ? { cron: rule.cron } : { at: rule.at }),
    timeZone: rule.timeZone,
    next: next.map((at) => timeText(at, rule.timeZone)),
  }
}

/** An automation as the agent reads it. */
function viewOf(automation: Automation) {
  const { trigger, next } = automation
  const shared = {
    id: automation.id,
    kind: automation.kind === "run" ? "automation" : "reminder",
    name: automation.name,
    state: automation.state,
    when: automation.words,
    ...(trigger.kind === "event"
      ? { event: trigger.event, filter: trigger.filter }
      : timesOf(trigger, next)),
  }
  if (automation.kind === "reminder") {
    return { ...shared, text: automation.prompt }
  }
  return {
    ...shared,
    prompt: automation.prompt,
    result: automation.result,
    mode: automation.permissionMode,
    model: automation.model,
    place: automation.place?.repository ?? automation.place?.folder ?? null,
    quiet: automation.quiet,
    maxRunsPerDay: automation.dailyCap,
  }
}

/** The answer of the clock, or its refusal with the first automation. */
function valueOf<T>(answer: ClockAnswer<T>): T {
  if (answer.ok) return answer.value
  const { code, message, twin } = answer
  if (code === "not_found") refuse(`${message} Call list.`)
  return refuse(
    twin === undefined
      ? message
      : `${message} Call change with the id of the first one: ${JSON.stringify(viewOf(twin))}`,
  )
}

function fieldsOf(automation: Automation): AutomationFields {
  const { prompt } = automation
  return {
    kind: automation.kind,
    name: automation.name,
    prompt:
      prompt.length > AUTOMATION_LINK_PROMPT_MAX
        ? // The cut leaves no half of a character.
          `${prompt.slice(0, AUTOMATION_LINK_PROMPT_MAX - 1).replace(/[\uD800-\uDBFF]$/, "")}…`
        : prompt,
    trigger: automation.trigger,
    words: automation.words,
    state: automation.state,
    next: automation.next,
    runner: automation.runner,
    place: automation.place,
    result: automation.result,
    thread: automation.thread,
    provider: automation.provider,
    model: automation.model,
    effort: automation.effort,
    permissionMode: automation.permissionMode,
    quiet: automation.quiet,
    dailyCap: automation.dailyCap,
  }
}

/** Writes the receipt in the thread, and gives the agent the new state. */
async function receipt(
  context: ToolContext,
  act: AutomationLinkEvent["act"],
  after: Automation,
  before?: Automation,
  more: Record<string, unknown> = {},
): Promise<ToolResult> {
  const { caller, toolUseId } = context
  const written = await context.runner.automations.record(
    caller.thread,
    caller.turn,
    {
      type: "automation.link",
      automation: after.id,
      act,
      after: fieldsOf(after),
      ...(before === undefined ? {} : { before: fieldsOf(before) }),
      ...(toolUseId === null ? {} : { toolUseId }),
    },
  )
  return ok({
    act,
    ...viewOf(after),
    ...(written
      ? {}
      : {
          receipt:
            "The thread could not show a receipt. Tell the owner each fact yourself.",
        }),
    ...more,
  })
}

/** An automation that this thread made. */
async function ownAutomation(
  context: ToolContext,
  id: string,
): Promise<Automation> {
  const { api } = context.runner.automations
  const automation = valueOf(await api.read(id))
  const { madeBy } = automation
  if (madeBy.kind !== "thread" || madeBy.thread !== context.caller.thread) {
    return refuse(
      "This thread did not make that automation, so it cannot change it. The owner can change it on the Automations page.",
    )
  }
  return automation
}

// --- The tools ---------------------------------------------------------------
//
// Each input is strict: a field that a tool does not know is an error for the
// agent. Zod drops one with no word, and the agent then tells the owner of a
// change that never came.

// No length here: the clock refuses a long one with a sentence for the owner.
const name = z
  .string()
  .describe("A short name of the work, like Check the deploy.")
const id = z.string().describe("The id of the automation. list gives it.")

const runFields = {
  result: z
    .enum(["fresh_session", "continue", "new_thread"])
    .optional()
    .describe(
      "Where each run goes. fresh_session: this thread, with no memory of the turns before. continue: this thread, with them. new_thread: a new thread for each run.",
    ),
  mode: z
    .string()
    .optional()
    .describe(
      "The permission mode of the runs, not wider than that of this thread. Leave it out unless the owner asks for one.",
    ),
  model: z.string().optional().describe("A model of your provider."),
  repository: z
    .string()
    .optional()
    .describe(
      "Another repository to work in, as owner/name or as its folder. This place by default.",
    ),
}

export const automationRemind = defineTool({
  name: "remind",
  description:
    "Makes a reminder: at its time or on its event, the owner gets an alert with the text in the open Mac app and on a paired phone, and this thread gets a line. No agent runs. Give cron, at or event.",
  input: z.strictObject({
    name,
    text: z.string().describe("What the owner reads then, in 200 characters."),
    ...timeFields,
    ...eventFields,
  }),
  // It starts no agent and changes no file, so each mode may make one.
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      checkAsked(context)
      const trigger =
        startOf(input, context, ownThread(context).place.repository) ??
        refuse("Give cron, at or event: when it starts.")
      const { thread } = context.caller
      const made = await api.create({
        kind: "reminder",
        name: input.name,
        prompt: input.text,
        trigger,
        madeBy: { kind: "thread", thread },
        line: { thread, runner: context.runner.id },
      })
      return receipt(
        context,
        "made",
        valueOf(made),
        undefined,
        context.runner.automations.reaches() ? {} : { warning: NO_ROUTE },
      )
    })
  },
})

export const automationAutomate = defineTool({
  name: "automate",
  description:
    "Makes an automation: at its time or on its event, an agent does the work of the prompt with nobody present. It gets the place, the provider, the model and the mode of this thread, unless you name others. Give cron, at or event.",
  input: z.strictObject({
    name,
    prompt: z
      .string()
      .describe(
        "The whole task for the agent of each run. It may not see this thread, so name each file, link and rule that it needs.",
      ),
    ...timeFields,
    ...eventFields,
    ...runFields,
  }),
  changes: true,
  handler(input, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      checkAsked(context)
      const trigger =
        startOf(
          input,
          context,
          // An event with no repository is one of the place of the work.
          input.repository === undefined
            ? ownThread(context).place.repository
            : repositoryPlace(input.repository, context).repository,
        ) ?? refuse("Give cron, at or event: when it starts.")
      const settings = valueOf(await api.settings())
      const now = live(context)
      const { runner, caller } = now
      const own = ownThread(now)
      const { provider } = own
      const mode = input.mode ?? defaultMode(threadMode(now), settings.modes)
      checkMode(now, { provider, mode }, true)
      if (input.model !== undefined) checkModel(context, input.model)
      // Another model takes its own default effort.
      const effort =
        input.model === undefined || input.model === own.model
          ? runner
              .state(caller.thread)
              ?.options.find((option) => option.id === "effort")?.value
          : undefined
      const home = placeOf(own.place)
      const place =
        input.repository === undefined
          ? home
          : repositoryPlace(input.repository, context)
      const result = input.result ?? settings.defaults.result
      // This thread works in its own place. For another one, the first run
      // makes the thread.
      const here = result !== "new_thread" && Bun.deepEquals(place, home)
      const body: AutomationCreate = {
        kind: "run",
        name: input.name,
        prompt: input.prompt,
        trigger,
        madeBy: { kind: "thread", thread: caller.thread },
        runner: runner.id,
        place,
        result,
        ...(here ? { thread: caller.thread } : {}),
        provider,
        model: input.model ?? own.model,
        ...(effort ? { effort } : {}),
        permissionMode: mode,
      }
      return receipt(context, "made", valueOf(await api.create(body)))
    })
  },
})

export const automationChange = defineTool({
  name: "change",
  description:
    "Changes a reminder or an automation that this thread made. Give only the fields that change. Give cron, at or event only for a new start. One automation has one start: for a second event, ask the owner about a second automation.",
  input: z.strictObject({
    id,
    name: name.optional(),
    text: z.string().optional().describe("The new text of a reminder."),
    prompt: z
      .string()
      .optional()
      .describe("The new prompt of an automation, whole."),
    ...timeFields,
    ...eventFields,
    ...runFields,
    quiet: z
      .boolean()
      .optional()
      .describe("True: a run that finds nothing to report tells nobody."),
    maxRunsPerDay: z
      .number()
      .optional()
      .describe(
        "A safety limit on the runs of one day. It is not the schedule.",
      ),
  }),
  // A reminder takes a change in each mode. `checkMode` holds an automation.
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      checkAsked(context)
      if (input.text !== undefined && input.prompt !== undefined) {
        refuse("Give text for a reminder or prompt for an automation.")
      }
      // The store keeps both in one field, so either name gives the words.
      const words = input.prompt ?? input.text
      const before = await ownAutomation(context, input.id)
      const now = live(context)
      const own = ownThread(now)
      if (before.kind === "run") {
        checkMode(
          now,
          {
            provider: before.provider ?? own.provider,
            mode: input.mode ?? before.permissionMode ?? "",
          },
          input.mode !== undefined,
        )
      }
      if (input.model !== undefined && before.kind === "run") {
        if (before.provider !== own.provider) {
          refuse(
            `This automation runs with ${before.provider}, and not with the provider of this thread. The owner can choose its model on the Automations page.`,
          )
        }
        checkModel(now, input.model)
      }
      const home = placeOf(own.place)
      const place =
        input.repository === undefined
          ? undefined
          : repositoryPlace(input.repository, context)
      const watched =
        before.trigger.kind === "event"
          ? before.trigger.filter.repository
          : (before.place ?? own.place).repository
      const trigger = startOf(
        input,
        now,
        place === undefined ? watched : place.repository,
        before.trigger,
      )
      // A result in one thread means this one, while the place is this one.
      const joins =
        before.kind === "run" &&
        before.thread === null &&
        input.result !== undefined &&
        input.result !== "new_thread" &&
        Bun.deepEquals(place ?? before.place, home)
      const patch: AutomationPatch = {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(words === undefined ? {} : { prompt: words }),
        ...(trigger === null ? {} : { trigger }),
        ...(place === undefined ? {} : { place }),
        ...(input.result === undefined ? {} : { result: input.result }),
        ...(joins ? { thread: context.caller.thread } : {}),
        ...(input.model === undefined
          ? {}
          : {
              model: input.model,
              // Another model takes its own default effort.
              ...(input.model === before.model ? {} : { effort: null }),
            }),
        ...(input.mode === undefined ? {} : { permissionMode: input.mode }),
        ...(input.quiet === undefined ? {} : { quiet: input.quiet }),
        ...(input.maxRunsPerDay === undefined
          ? {}
          : { dailyCap: input.maxRunsPerDay }),
      }
      if (Object.keys(patch).length === 0) refuse("Give a field to change.")
      const after = valueOf(await api.change(before.id, patch))
      return receipt(context, "changed", after, before)
    })
  },
})

export const automationPause = defineTool({
  name: "pause",
  description:
    "Pauses a reminder or an automation that this thread made. It does not fire until resume.",
  input: z.strictObject({ id }),
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      const before = await ownAutomation(context, input.id)
      live(context)
      const after = valueOf(await api.act(before.id, "pause"))
      if (before.state === after.state) return ok(viewOf(after))
      return receipt(context, "paused", after, before)
    })
  },
})

export const automationResume = defineTool({
  name: "resume",
  description:
    "Starts a paused reminder or automation of this thread again, at its next time.",
  input: z.strictObject({ id }),
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      checkAsked(context)
      const before = await ownAutomation(context, input.id)
      const now = live(context)
      const { kind, provider, permissionMode } = before
      if (kind === "run" && provider !== null && permissionMode !== null) {
        checkMode(now, { provider, mode: permissionMode }, false)
      }
      const after = valueOf(await api.act(before.id, "resume"))
      if (before.state === after.state) return ok(viewOf(after))
      return receipt(context, "resumed", after, before)
    })
  },
})

export const automationDelete = defineTool({
  name: "delete",
  description:
    "Deletes a reminder or an automation that this thread made. The owner can take it back for 30 days.",
  input: z.strictObject({ id }),
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      checkAsked(context)
      const before = await ownAutomation(context, input.id)
      live(context)
      const after = valueOf(await api.remove(before.id))
      return receipt(context, "deleted", after, before)
    })
  },
})

export const automationList = defineTool({
  name: "list",
  description:
    "Gives the reminders and the automations that this thread made, with their state and next times. Gives the date and the time now in the time zone of the owner too.",
  input: z.strictObject({ timeZone: timeFields.timeZone }),
  changes: false,
  handler({ timeZone }, context) {
    return guarded(async () => {
      const { api } = context.runner.automations
      const { thread } = context.caller
      const all = valueOf(await api.list())
      if (timeZone !== undefined && !isTimeZone(timeZone)) {
        return refuse(noSuchZone(timeZone))
      }
      const zone = timeZone ?? deviceZone(context.caller)
      return ok({
        now:
          zone === null
            ? null
            : { time: timeText(Date.now(), zone), timeZone: zone },
        automations: all
          .filter(
            ({ madeBy }) =>
              madeBy.kind === "thread" && madeBy.thread === thread,
          )
          .map(viewOf),
      })
    })
  },
})

export const automationTools: readonly ThreadTool[] = [
  automationRemind,
  automationAutomate,
  automationChange,
  automationPause,
  automationResume,
  automationDelete,
  automationList,
]
