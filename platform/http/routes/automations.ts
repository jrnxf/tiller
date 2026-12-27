// The API of automations (automations spec 5.14). The Automations page, the
// form and the tools of a thread all write through it, so each rule of a
// save is checked here or in the store below it. A refused save answers 400
// with a code and a sentence for the owner.
//
// A device credential or a runner credential opens each route. A device is
// the owner. A runner is held to the automations that it runs: with another
// runner id, one Mac could start an agent on another one, and sign-in spec
// rule 4 gives a runner nothing but its own work. A runner reads the settings
// and never changes them, or it could widen the default mode that holds it.

import {
  type Automation,
  type AutomationCreate,
  automationCreateSchema,
  automationDraftRequestSchema,
  type AutomationList,
  type AutomationPatch,
  automationPatchSchema,
  type AutomationRun,
  type AutomationRunPage,
  type AutomationSettings,
  automationSettingsPatchSchema,
  type GitHubReportAnswer,
  gitHubReportSchema,
  type ModeOfProvider,
  REMINDER_TEXT_MAX,
  sessionInfoSchema,
} from "@jrnxf/tiller/chat/protocol"

import {
  eventTroubleOf,
  gitHubPush,
  type RunnerFacts,
} from "../../../shared/automations/github-states"
import { AutomationError } from "../../../shared/automations/limits"
import {
  checkAutomationMode,
  checkKnownMode,
  ownerModeOf,
} from "../../../shared/automations/modes"
import { describeTrigger } from "../../../shared/automations/trigger"
import { publishAutomationChange } from "../../automations/changes"
import { takeEvents } from "../../automations/door"
import { readGitHubStates, storeGitHubStates } from "../../db/automation-events"
import {
  lastAutomationRuns,
  pageAutomationRuns,
  readLiveThreads,
} from "../../db/automation-history"
import {
  runAutomationNow,
  type AutomationRunRow,
} from "../../db/automation-runs"
import {
  changeAutomationSettings,
  readAutomationSettings,
} from "../../db/automation-settings"
import {
  changeAutomation,
  clearAutomationNote,
  deleteAutomation,
  findTwin,
  getAutomation,
  listAutomations,
  makeAutomation,
  pauseAutomation,
  restoreAutomation,
  resumeAutomation,
  type AutomationWriteOptions,
  type NewAutomation,
} from "../../db/automations"
import { readCopyRow } from "../../db/copy-reads"
import { readRunnerFeatures, readRunnerName } from "../../db/hub-line"
import { positiveInteger, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route, type RouteContext } from "../router"

import type { z } from "zod"

import type { GitHubPushClaim } from "../../../shared/automations/github-states"
import type { AutomationRecord } from "../../../shared/automations/record"
import type { Db } from "../../db/pool"
import type { LineServer } from "../../hub/line"
import type { NotificationChannel } from "../../notify/channel"
import type { ApiError } from "../api-types"

const RUNS_PAGE = 50
const RUNS_PAGE_MAX = 200

const unknown = () =>
  new HttpError(404, "not_found", "No automation has this id.")

const invalid = (message: string) => new AutomationError("invalid", message)

/** The runner of the request, or null for a device: the owner. */
function runnerOf({ credential }: RouteContext): string | null {
  if (credential?.kind === "device") return null
  if (credential?.kind === "runner" && credential.runnerId !== null) {
    return credential.runnerId
  }
  throw new HttpError(
    403,
    "forbidden",
    "This path takes a device credential or a runner credential.",
  )
}

/** The id of the path. Text that is no uuid names no row. */
function idOf({ params }: RouteContext): string {
  const id = params.id ?? ""
  if (!uuidPattern.test(id)) throw unknown()
  return id
}

/**
 * The most bytes of a report of GitHub events. It holds 100 events, and one
 * with a long title, branch and label in 4-byte characters takes about 4 KB.
 */
const GITHUB_REPORT_BYTES = 512 * 1024

/** The body, or a refusal with the sentence of its first problem. */
async function bodyOf<T>(
  { request }: RouteContext,
  schema: z.ZodType<T>,
  limit?: number,
): Promise<T> {
  const parsed = schema.safeParse(await readBody(request, limit))
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const message = issue?.message ?? "check the fields"
  const field = issue?.path.length ? `field "${issue.path.join(".")}"` : "body"
  // A message of the schemas is a sentence. A message of zod is not.
  throw invalid(
    message.endsWith(".") ? message : `The ${field} is not valid: ${message}.`,
  )
}

function runAnswer(row: AutomationRunRow): AutomationRun {
  return {
    id: row.id,
    dueAt: row.dueAt.getTime(),
    dueTo: row.dueTo?.getTime() ?? null,
    count: row.count,
    outcome: row.outcome,
    reason: row.reason,
    detail: row.detail,
    startedAt: row.startedAt?.getTime() ?? null,
    endedAt: row.endedAt?.getTime() ?? null,
    lateMs: row.lateMs,
    // The clock of the Mac can be ahead.
    waitsSince:
      row.waitsSince === null
        ? null
        : Math.min(row.waitsSince.getTime(), Date.now()),
    waitedMs: row.waitedMs,
    thread: row.thread,
    by: row.by === "owner" ? "owner" : "trigger",
    events: row.events,
    eventWords: row.eventWords,
    catchUp: row.catchUp,
  }
}

/** The lines to the runners, as these routes use them. */
type Lines = Pick<LineServer, "askDraft" | "isOpen">

/** Where the routes read automations and the state of their runners. */
type Reads = { db: Db; line: Lines | undefined }

function answerOf(
  record: AutomationRecord,
  lastRun: AutomationRunRow | undefined,
  facts: RunnerFacts,
  now: Date,
): Automation {
  // Only the door and the settle read this time.
  const { eventsSince: _, ...fields } = record
  const { trigger } = record
  const { words, next } = describeTrigger(trigger, now)
  const read =
    trigger.kind === "event"
      ? facts.github?.repositories.get(trigger.filter.repository)
      : undefined
  return {
    ...fields,
    words,
    nextAt: record.nextAt?.getTime() ?? null,
    next: record.nextAt === null ? [] : next.map((slot) => slot.at),
    noteAt: record.noteAt?.getTime() ?? null,
    createdAt: record.createdAt.getTime(),
    updatedAt: record.updatedAt.getTime(),
    deletedAt: record.deletedAt?.getTime() ?? null,
    eventTrouble: eventTroubleOf(record, facts),
    eventReadAt: read?.readAt.getTime() ?? null,
    lastRun: lastRun === undefined ? null : runAnswer(lastRun),
  }
}

async function answersOf(
  { db, line }: Reads,
  records: readonly AutomationRecord[],
): Promise<Automation[]> {
  const last = await lastAutomationRuns(
    db,
    records.map((record) => record.id),
  )
  const runners = records.flatMap(({ trigger, runner }) =>
    trigger.kind === "event" && runner !== null ? [runner] : [],
  )
  const features = await readRunnerFeatures(db, runners)
  const github = await readGitHubStates(db, runners)
  const now = new Date()
  return records.map((record) => {
    const runner = record.runner ?? ""
    const facts = {
      features: features.get(runner),
      open: line?.isOpen(runner) ?? true,
      github: github.get(runner),
    }
    return answerOf(record, last.get(record.id), facts, now)
  })
}

async function answer(
  reads: Reads,
  record: AutomationRecord,
  status = 200,
): Promise<Response> {
  const [body] = await answersOf(reads, [record])
  return json(body, { status })
}

/** Refuses a runner that acts for another runner. */
function checkOwnRunner(caller: string | null, runner: string | null): void {
  if (caller === null || caller === runner) return
  throw new HttpError(
    403,
    "forbidden",
    "A runner makes automations only for itself.",
  )
}

/** Hides the automations of other runners from a runner. */
function checkReach(caller: string | null, record: AutomationRecord): void {
  if (caller !== null && record.runner !== caller) throw unknown()
}

/**
 * The runner of a thread and the mode that it is in, from its copy. Null
 * when the hub has no copy: the thread can be new. The mode is null when the
 * copy has none yet. The tool of the thread checks the mode too, on the
 * runner, where it is always known.
 */
async function readThread(
  db: Db,
  thread: string,
): Promise<{ runner: string; mode: ModeOfProvider | null } | null> {
  const row = await readCopyRow(db, thread)
  if (row === null) return null
  const state = sessionInfoSchema.safeParse(row.copy.state)
  const { provider } = row.copy.summary as { provider?: unknown }
  const mode = state.data?.options.find(({ id }) => id === "permissionMode")
  return {
    runner: row.copy.runnerId,
    mode:
      mode === undefined || typeof provider !== "string"
        ? null
        : { provider, mode: mode.value },
  }
}

/**
 * Refuses a target thread that is on another runner. The mailbox sends a
 * command to the runner of the thread, so the work would go to that one and
 * not to the runner that the automation names.
 */
async function checkTarget(
  db: Db,
  thread: string | null | undefined,
  runner: string | null | undefined,
): Promise<void> {
  if (typeof thread !== "string") return
  const target = await readThread(db, thread)
  if (target !== null && target.runner !== runner) {
    throw invalid("This thread is not on the runner of the automation.")
  }
}

/**
 * The patch of an automation that moves to another runner or folder. The
 * thread of a run stays in the old one, so the next run starts a new thread.
 */
function movedPatch(
  before: AutomationRecord,
  patch: AutomationPatch,
): AutomationPatch {
  const { runner, place, thread } = patch
  const moves =
    (runner !== undefined && runner !== before.runner) ||
    (place !== undefined && !Bun.deepEquals(place, before.place))
  // A form sends each field, also the thread that stays.
  const names = thread !== undefined && thread !== before.thread
  if (!moves || names || before.thread === null) return patch
  if (before.kind === "run") return { ...patch, thread: null }
  throw invalid("A reminder moves to another runner together with its thread.")
}

/**
 * Refuses a reminder whose runner does not fit. On a GitHub event it needs
 * one: nobody else reads GitHub for it, so it would never fire (event triggers
 * spec 5.8). At a time, only a thread gives it one.
 */
function checkReminderRunner({
  trigger,
  runner,
  thread,
}: Pick<AutomationRecord, "trigger" | "runner" | "thread">): void {
  if (trigger.kind === "event" && runner === null) {
    throw invalid(
      "A reminder on a GitHub event needs a Mac that reads GitHub. Choose a Mac.",
    )
  }
  const alone = thread === null && trigger.kind === "time"
  if (alone ? runner !== null : runner === null) {
    throw invalid(
      "A reminder names a thread together with its runner, or neither.",
    )
  }
}

/**
 * Refuses a change whose row does not fit its kind (the CHECK constraints of
 * the table, spec 5.1). A create has this from its schema.
 */
function checkShape(after: AutomationRecord): void {
  if (after.kind === "run") {
    if (after.runner === null) throw invalid("An automation needs a runner.")
    return
  }
  const { place, result, provider, model, effort, permissionMode } = after
  const ofRun = [place, result, provider, model, effort, permissionMode]
  const { quiet, dailyCap } = after
  if ([...ofRun, quiet, dailyCap].some((value) => value !== null)) {
    throw invalid(
      "A reminder runs no agent, so it takes only a name, a text, a trigger and a thread.",
    )
  }
  if (after.prompt.length > REMINDER_TEXT_MAX) {
    throw invalid(
      `The text of a reminder has at most ${REMINDER_TEXT_MAX} characters.`,
    )
  }
  checkReminderRunner(after)
}

/** The runner of a new automation, and the thread that it writes in. */
function targetOf(body: AutomationCreate): {
  runner: string | null
  thread: string | null
} {
  if (body.kind === "run") {
    return { runner: body.runner, thread: body.thread ?? null }
  }
  const { line, runner } = body
  if (line === undefined) return { runner: runner ?? null, thread: null }
  if (runner !== undefined && runner !== line.runner) {
    throw invalid("A reminder with a thread takes the runner of that thread.")
  }
  return line
}

function newAutomation(
  body: AutomationCreate,
  settings: AutomationSettings,
): NewAutomation {
  if (body.kind === "reminder") return { ...body, line: body.line ?? null }
  return {
    ...body,
    place: body.place ?? null,
    result: body.result ?? settings.defaults.result,
    quiet: body.quiet ?? settings.defaults.quiet,
    permissionMode: body.permissionMode ?? ownerModeOf(settings, body.provider),
  }
}

/** Runs a handler, and answers a refusal of the rules with 400. */
function refusing(
  handler: (context: RouteContext) => Promise<Response>,
): Route["handler"] {
  return async (context) => {
    try {
      return await handler(context)
    } catch (error) {
      if (error instanceof AutomationError) {
        throw new HttpError(400, error.code, error.message)
      }
      throw error
    }
  }
}

function route(
  method: Route["method"],
  path: string,
  handler: (context: RouteContext) => Promise<Response>,
): Route {
  return {
    method,
    path: `/v1/automations${path}`,
    acceptsRunner: true,
    handler: refusing(handler),
  }
}

/**
 * Passes a sentence to a runner and gives its answer (spec 5.13). It writes
 * nothing. Only a device asks: a runner reads its sentences itself.
 */
function draftRoute(line: Pick<Lines, "askDraft">): Route {
  return {
    method: "POST",
    path: "/v1/automations/draft",
    handler: refusing(async (context) => {
      if (context.credential?.kind !== "device") {
        throw new HttpError(
          403,
          "forbidden",
          "This path takes a device credential.",
        )
      }
      const { runner, ...sentence } = await bodyOf(
        context,
        automationDraftRequestSchema,
      )
      if (runner === undefined) throw invalid("The sentence names no runner.")
      return json(await line.askDraft(runner, sentence, context.request.signal))
    }),
  }
}

/**
 * Takes the GitHub events that a runner read (event triggers spec 5.7). The
 * credential names the runner, so a report reaches only its own automations.
 */
function eventsRoute({
  db,
  channel,
  log,
}: {
  db: Db
  channel: NotificationChannel | undefined
  log: (line: string) => void
}): Route {
  /** A push that fails fails no report, and the report does not wait for it. */
  async function tell(runner: string, claim: GitHubPushClaim): Promise<void> {
    if (channel === undefined) return
    const failed = (error: unknown) => {
      const text = error instanceof Error ? error.message : String(error)
      log(`The push of a GitHub state failed (${channel.name}): ${text}`)
    }
    try {
      const name = (await readRunnerName(db, runner)) ?? "your Mac"
      channel.send(gitHubPush(claim, name)).catch(failed)
    } catch (error) {
      failed(error)
    }
  }

  return route("POST", "/events", async (context) => {
    const runner = runnerOf(context)
    if (runner === null) {
      throw new HttpError(
        403,
        "forbidden",
        "This path takes a runner credential.",
      )
    }
    const report = await bodyOf(
      context,
      gitHubReportSchema,
      GITHUB_REPORT_BYTES,
    )
    const { events } = report
    const stored = await storeGitHubStates(db, runner, report, new Date())
    // Before the events: an error of one must not hide a state that began.
    if (stored.changed) publishAutomationChange()
    if (stored.push !== null) await tell(runner, stored.push)
    await takeEvents({ db }, { source: "runner", runner, events })
    const body: GitHubReportAnswer = { taken: events.map(({ key }) => key) }
    return json(body)
  })
}

export function automationRoutes({
  db,
  line,
  channel,
  log = (text) => console.warn(text),
}: {
  db: Db
  /**
   * The lines to the runners. With none, no route reads a sentence, and no
   * runner counts as offline.
   */
  line?: Lines | undefined
  /** The push channel. With none, push is off. */
  channel?: NotificationChannel | undefined
  log?: ((line: string) => void) | undefined
}): Route[] {
  const reads: Reads = { db, line }

  /** A write of one automation with no body. */
  const act = (
    method: Route["method"],
    path: string,
    write: (
      db: Db,
      id: string,
      options: AutomationWriteOptions,
    ) => Promise<AutomationRecord | null>,
  ): Route =>
    route(method, path, async (context) => {
      const caller = runnerOf(context)
      const id = idOf(context)
      const { limits } = await readAutomationSettings(db)
      const written = await write(db, id, {
        limits,
        reach: (before) => checkReach(caller, before),
      })
      if (written === null) throw unknown()
      publishAutomationChange()
      return answer(reads, written)
    })

  /** The automation of the path that the caller may read. */
  async function found(
    context: RouteContext,
    options: { deleted?: boolean } = {},
  ): Promise<AutomationRecord> {
    const record = await getAutomation(db, idOf(context), options)
    if (record === null) throw unknown()
    checkReach(runnerOf(context), record)
    return record
  }

  /**
   * The same for a read. The owner also reads a deleted one while a restore
   * can take it back, so an old link still offers that.
   */
  const readable = (context: RouteContext) =>
    found(context, { deleted: runnerOf(context) === null })

  async function create(context: RouteContext): Promise<Response> {
    const caller = runnerOf(context)
    const body = await bodyOf(context, automationCreateSchema)
    const thread = body.madeBy.kind === "thread" ? body.madeBy.thread : null
    const target = targetOf(body)
    let threadMode: ModeOfProvider | null = null
    if (caller !== null) {
      checkOwnRunner(caller, target.runner)
      // The maker is what keeps a thread from a twin (spec 5.12).
      if (thread === null) {
        throw invalid("An automation that a runner makes names its thread.")
      }
      const maker = await readThread(db, thread)
      if (maker !== null) checkOwnRunner(caller, maker.runner)
      threadMode = maker?.mode ?? null
    }
    await checkTarget(db, target.thread, target.runner)
    if (body.kind === "reminder") {
      checkReminderRunner({ trigger: body.trigger, ...target })
    }
    const settings = await readAutomationSettings(db)
    const input = newAutomation(body, settings)
    if (input.kind === "run") {
      const { provider, permissionMode: mode } = input
      checkAutomationMode({ provider, mode }, settings, threadMode)
    }
    try {
      const made = await makeAutomation(db, input, { limits: settings.limits })
      publishAutomationChange()
      return await answer(reads, made, 201)
    } catch (error) {
      if (
        !(error instanceof AutomationError) ||
        error.code !== "name_taken" ||
        thread === null
      ) {
        throw error
      }
      // The refusal gives the first one, so the agent can change it.
      const twin = await findTwin(db, { ...input, thread })
      const refusal: ApiError = {
        error: { code: error.code, message: error.message },
      }
      const [automation] =
        twin === null || (caller !== null && twin.runner !== caller)
          ? []
          : await answersOf(reads, [twin])
      return json(
        { ...refusal, automation: automation ?? null },
        { status: 400 },
      )
    }
  }

  async function change(context: RouteContext): Promise<Response> {
    const caller = runnerOf(context)
    const body: AutomationPatch = await bodyOf(context, automationPatchSchema)
    const before = await found(context)
    const patch = movedPatch(before, body)
    if (patch.runner !== undefined || patch.thread !== undefined) {
      const { runner, thread } = { ...before, ...patch }
      await checkTarget(db, thread, runner)
    }
    // The owner can move an automation away from the runner of its maker, so
    // only the mode of the maker counts here.
    const { madeBy } = before
    const maker =
      caller !== null && madeBy.kind === "thread"
        ? await readThread(db, madeBy.thread)
        : null
    const settings = await readAutomationSettings(db)
    const changed = await changeAutomation(db, before.id, patch, {
      limits: settings.limits,
      reach: (row) => checkReach(caller, row),
      check: (after) => {
        checkOwnRunner(caller, after.runner)
        checkShape(after)
        const { provider, permissionMode: mode } = after
        if (provider !== null && mode !== null) {
          checkAutomationMode({ provider, mode }, settings, maker?.mode)
        }
      },
    })
    if (changed === null) throw unknown()
    publishAutomationChange()
    return answer(reads, changed)
  }

  return [
    route("GET", "", async (context) => {
      const caller = runnerOf(context)
      const all = await listAutomations(db)
      const own = all.filter(
        ({ runner }) => caller === null || runner === caller,
      )
      const body: AutomationList = { automations: await answersOf(reads, own) }
      return json(body)
    }),
    route("POST", "", create),
    ...(line === undefined ? [] : [draftRoute(line)]),
    eventsRoute({ db, channel, log }),
    // Before `/:id`: the router takes the first path that fits.
    route("GET", "/settings", async () =>
      json(await readAutomationSettings(db)),
    ),
    route("PATCH", "/settings", async (context) => {
      if (runnerOf(context) !== null) {
        throw new HttpError(
          403,
          "forbidden",
          "Only the owner changes the settings of automations.",
        )
      }
      const patch = await bodyOf(context, automationSettingsPatchSchema)
      for (const [provider, mode] of Object.entries(patch.modes ?? {})) {
        if (mode !== null) checkKnownMode({ provider, mode })
      }
      const settings = await changeAutomationSettings(db, patch)
      publishAutomationChange()
      return json(settings)
    }),
    route("GET", "/:id", async (context) =>
      answer(reads, await readable(context)),
    ),
    route("PATCH", "/:id", change),
    route("GET", "/:id/runs", async (context) => {
      const { id } = await readable(context)
      const query = context.url.searchParams
      const before = query.get("before") ?? undefined
      if (before !== undefined && !uuidPattern.test(before)) {
        throw new HttpError(
          400,
          "bad_request",
          'The query "before" is not a cursor of this list.',
        )
      }
      const limit =
        positiveInteger("limit", query.get("limit"), RUNS_PAGE_MAX) ?? RUNS_PAGE
      const { runs, next } = await pageAutomationRuns(db, id, { before, limit })
      const live = await readLiveThreads(
        db,
        runs.flatMap(({ thread }) => thread ?? []),
      )
      const body: AutomationRunPage = {
        runs: runs.map((row) => ({
          ...runAnswer(row),
          threadOpens: row.thread !== null && live.has(row.thread),
        })),
        next,
      }
      return json(body)
    }),
    // The fire writes the history row, and its own frame follows.
    act("POST", "/:id/run", runAutomationNow),
    act("POST", "/:id/pause", pauseAutomation),
    act("POST", "/:id/resume", resumeAutomation),
    act("POST", "/:id/restore", restoreAutomation),
    act("DELETE", "/:id", deleteAutomation),
    act("DELETE", "/:id/note", clearAutomationNote),
  ]
}
