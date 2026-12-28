// The automations of this runner for its paths and its tools (automations
// spec 5.12 and 5.14). The tools use a part of it (`AutomationAccess`). Only
// the owner does the rest: run now, the history, restore, the settings and
// the note.
//
// Each write is one step of the clock. The rules of a write are in
// shared/automations/.
import {
  AUTOMATION_RESTORE_MS,
  automationCreateSchema,
  automationPatchSchema,
  automationSettingsPatchSchema,
  type Automation,
  type AutomationCreate,
  type AutomationPatch,
  type AutomationRunPage,
  type AutomationSettings,
  type AutomationSettingsPatch,
  type ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

import { automationAnswer, runAnswer } from "../../shared/automations/answers"
import {
  changeOf,
  checkActive,
  checkDailyCap,
  nameTaken,
  pauseOf,
  restoreOf,
  resumeOf,
  type AutomationWrite,
} from "../../shared/automations/changes"
import {
  AutomationError,
  checkRunRule,
  dueAfter,
  type AutomationErrorCode,
} from "../../shared/automations/limits"
import {
  checkAutomationMode,
  checkKnownMode,
  ownerModeOf,
} from "../../shared/automations/modes"
import {
  badBody,
  checkReminderRunner,
  checkShape,
  movedPatch,
  targetOf,
} from "../../shared/automations/shape"
import { act } from "./act"
import { fireNow } from "./fire"
import { gitHubOf } from "./reads"

import type { z } from "zod"

import type { AutomationRecord } from "../../shared/automations/record"
import type { ClockStore, Work } from "./work"

/** `not_found`: no automation has the id. `stopped`: the runner stops. */
export type ClockRefusalCode = AutomationErrorCode | "not_found" | "stopped"

export type ClockAnswer<T> =
  | { ok: true; value: T }
  | {
      ok: false
      code: ClockRefusalCode
      /** A sentence for the owner or for the agent. */
      message: string
      /** The first automation of a refused twin (`name_taken`). */
      twin?: Automation
    }

type Answer<T> = Promise<ClockAnswer<T>>

/**
 * Each call answers a refusal of a rule, and rejects only on a fault.
 *
 * `key`: the id that a device gave a write. A write with a key that this
 * runner did before does nothing, and answers with the automation of now. A
 * refused write did nothing, so its key stays free.
 */
export type ClockApi = {
  list(): Answer<Automation[]>
  /** `deleted`: also one that a restore can take back. */
  read(id: string, options?: { deleted?: boolean }): Answer<Automation>
  settings(): Answer<AutomationSettings>
  /** The body can come from a request: the call checks it. */
  create(body: AutomationCreate, key?: string): Answer<Automation>
  change(id: string, patch: AutomationPatch, key?: string): Answer<Automation>
  act(id: string, act: "pause" | "resume", key?: string): Answer<Automation>
  remove(id: string, key?: string): Answer<Automation>
  restore(id: string, key?: string): Answer<Automation>
  /**
   * Starts a run now, also of a paused or an ended one. The checks of a due
   * time hold, so the last row of the history can be a skipped one.
   */
  runNow(id: string): Answer<Automation>
  /** Clears the note that the last run left for the next one. */
  clearNote(id: string, key?: string): Answer<Automation>
  /** A page of the history, the newest first. `before`: the id of a row. */
  history(
    id: string,
    options?: { before?: string | undefined; limit?: number | undefined },
  ): Answer<AutomationRunPage>
  changeSettings(patch: AutomationSettingsPatch): Answer<AutomationSettings>
}

const HISTORY_PAGE = 50
const HISTORY_PAGE_MAX = 200

/** No automation has the id. */
class Unknown extends Error {}

/** The refusal of a second automation of a thread with one name. */
class Twin extends Error {
  readonly first: string
  constructor(first: string) {
    super("name_taken")
    this.first = first
  }
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)
  if (result.success) return result.data
  throw badBody(result.error)
}

/** A patch with no undefined field: that one stays, as an absent one does. */
const named = (patch: AutomationPatch): AutomationPatch =>
  Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  )

/**
 * Refuses a place that names a main checkout. Only the runner writes
 * `worktree`, for a worktree that it made: the agent takes its hooks, its
 * permissions and its MCP servers from the `main` of it, and the trust check
 * of a run reads `folder` only.
 */
function checkPlace(place: ThreadPlace | null | undefined): void {
  if (place?.worktree === undefined) return
  throw new AutomationError(
    "invalid",
    "An automation cannot name the main checkout of its place. Give the folder of that checkout.",
  )
}

export function makeClockApi({
  store,
  runner,
  step,
  settle,
  isStopped,
  settingsChanged,
  now,
}: {
  store: ClockStore
  runner: string
  step: <T>(does: (work: Work) => T) => T
  /** Settles the events of an automation that wait. */
  settle: (automation: string) => void
  isStopped: () => boolean
  settingsChanged: () => void
  now: () => Date
}): ClockApi {
  const { automations, automationRuns } = store

  const view = (record: AutomationRecord): Automation =>
    automationAnswer(
      record,
      automationRuns.last(record.id) ?? undefined,
      gitHubOf(store, record),
      now(),
    )

  // Async, so a fault rejects and never throws at the call.
  async function answer<T>(does: () => T): Answer<T> {
    if (isStopped()) {
      return { ok: false, code: "stopped", message: "The runner stops now." }
    }
    try {
      return { ok: true, value: does() }
    } catch (error) {
      if (error instanceof AutomationError) {
        return { ok: false, code: error.code, message: error.message }
      }
      if (error instanceof Unknown) {
        const message = "No automation has this id."
        return { ok: false, code: "not_found", message }
      }
      if (error instanceof Twin) {
        // The refusal gives the first one, so the agent can change it.
        const first = automations.get(error.first)
        const { code, message } = nameTaken()
        return {
          ok: false,
          code,
          message,
          ...(first === null ? {} : { twin: view(first) }),
        }
      }
      throw error
    }
  }

  function found(id: string, { deleted = false } = {}): AutomationRecord {
    const record = automations.get(id)
    if (record === null) throw new Unknown()
    const { deletedAt } = record
    if (deletedAt === null) return record
    const age = now().getTime() - deletedAt.getTime()
    if (deleted && age < AUTOMATION_RESTORE_MS) return record
    throw new Unknown()
  }

  /**
   * One step that writes, and the id of its automation. The key goes in the
   * same transaction, so no crash leaves a write without it.
   */
  function once(key: string | undefined, does: (work: Work) => string): string {
    return step((work) => {
      const before = key === undefined ? null : automations.written(key)
      if (before !== null) return before
      const id = does(work)
      if (key !== undefined) automations.keepWritten(key, id, work.now)
      return id
    })
  }

  /** One write of the owner, and the automation after it. */
  function write(
    of: string,
    does: (work: Work, row: AutomationRecord) => void,
    { key, ...options }: { deleted?: boolean; key?: string | undefined } = {},
  ): Automation {
    const id = once(key, (work) => {
      does(work, found(of, options))
      return of
    })
    // Events that wait can fit no more, or have no run before them now.
    settle(id)
    const after = automations.get(id)
    if (after === null) throw new Unknown()
    return view(after)
  }

  /** Writes what a rule made of a row. */
  function apply(
    { now: at, changed }: Work,
    { id }: AutomationRecord,
    { set, starts }: AutomationWrite,
  ): void {
    if (set === null) return
    const { limits } = automations.settings()
    if (starts) checkActive(automations.active(), limits)
    // Each automation of this store is on this runner.
    const { runner: _, ...fields } = set
    automations.set(id, { ...fields, updatedAt: at })
    changed.push(id)
  }

  /** Refuses a second automation of the same thread, kind and name. */
  function checkTwin(
    row: Pick<AutomationRecord, "id" | "kind" | "madeBy">,
    name: string,
  ) {
    if (row.madeBy.kind !== "thread") return
    const twin = automations.twin(row.madeBy.thread, row.kind, name)
    if (twin !== null && twin !== row.id) throw new Twin(twin)
  }

  function checkTarget(names: {
    runner?: string | null | undefined
    thread?: string | null | undefined
  }): void {
    const { runner: on, thread } = names
    if (on !== undefined && on !== null && on !== runner) {
      throw new AutomationError(
        "invalid",
        "This runner keeps only its own automations.",
      )
    }
    if (typeof thread === "string" && store.thread(thread) === null) {
      throw new AutomationError(
        "invalid",
        "This thread is not on the runner of the automation.",
      )
    }
  }

  function make(work: Work, body: AutomationCreate): string {
    const { now: at, changed } = work
    const target = targetOf(body)
    checkTarget(target)
    const { kind, name, prompt, trigger, madeBy } = body
    const id = crypto.randomUUID()
    const none = {
      place: null,
      result: null,
      provider: null,
      model: null,
      effort: null,
      permissionMode: null,
      quiet: null,
      dailyCap: null,
    }
    let ofRun: Pick<AutomationRecord, keyof typeof none> = none
    if (body.kind === "reminder") {
      checkReminderRunner({ trigger, ...target })
    } else {
      const settings = automations.settings()
      const { limits, defaults } = settings
      const { provider } = body
      const mode = body.permissionMode ?? ownerModeOf(settings, provider)
      const dailyCap = body.dailyCap ?? limits.runsPerDay
      checkPlace(body.place)
      checkAutomationMode({ provider, mode }, settings)
      checkRunRule(trigger, limits, at)
      checkDailyCap(dailyCap, limits)
      checkActive(automations.active(), limits)
      ofRun = {
        place: body.place ?? null,
        result: body.result ?? defaults.result,
        provider,
        model: body.model,
        effort: body.effort ?? null,
        permissionMode: mode,
        quiet: body.quiet ?? defaults.quiet,
        dailyCap,
      }
    }
    const nextAt = dueAfter(trigger, at)
    checkTwin({ id, kind, madeBy }, name)
    automations.add({
      id,
      kind,
      name,
      prompt,
      trigger,
      state: "active",
      nextAt,
      thread: target.thread,
      ...ofRun,
      note: null,
      noteAt: null,
      madeBy,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
      eventsSince: null,
    })
    changed.push(id)
    return id
  }

  function patchRow(
    work: Work,
    before: AutomationRecord,
    body: AutomationPatch,
  ): void {
    checkPlace(body.place)
    const patch = movedPatch(before, body)
    checkTarget({
      runner: patch.runner,
      // The thread of before can be gone. The next run makes a new one.
      thread: patch.thread === before.thread ? undefined : patch.thread,
    })
    const settings = automations.settings()
    const written = changeOf(before, patch, {
      limits: settings.limits,
      now: work.now,
    })
    const after = { ...before, ...written.set }
    checkShape(after)
    const { provider, permissionMode: mode } = after
    if (provider !== null && mode !== null) {
      checkAutomationMode({ provider, mode }, settings)
    }
    checkTwin(before, after.name)
    apply(work, before, written)
  }

  return {
    list: () => answer(() => automations.list().map(view)),
    read: (id, options) => answer(() => view(found(id, options))),
    settings: () => answer(() => automations.settings()),

    create: (body, key) =>
      answer(() => {
        const checked = parsed(automationCreateSchema, body)
        const id = once(key, (work) => make(work, checked))
        // The owner can have deleted it before a repeat.
        return view(found(id, { deleted: true }))
      }),

    change: (id, body, key) =>
      answer(() => {
        const patch = named(parsed(automationPatchSchema, body))
        return write(id, (work, row) => patchRow(work, row, patch), { key })
      }),

    act: (id, action, key) =>
      answer(() =>
        write(
          id,
          (work, row) =>
            apply(
              work,
              row,
              action === "pause" ? pauseOf(row) : resumeOf(row, work.now),
            ),
          { key },
        ),
      ),

    remove: (id, key) =>
      answer(() =>
        write(
          id,
          (work, row) => {
            const set = { deletedAt: work.now, nextAt: null }
            apply(work, row, { set, starts: false })
          },
          { key },
        ),
      ),

    restore: (id, key) =>
      answer(() =>
        write(
          id,
          (work, row) => {
            checkTwin(row, row.name)
            apply(work, row, restoreOf(row, work.now))
          },
          { deleted: true, key },
        ),
      ),

    runNow: (id) =>
      answer(() => write(id, (work, row) => fireNow(work, row, act))),

    clearNote: (id, key) =>
      answer(() =>
        write(
          id,
          ({ now: at, changed }) => {
            automations.set(id, {
              note: null,
              noteAt: null,
              noteClearedAt: at,
              updatedAt: at,
            })
            changed.push(id)
          },
          { key },
        ),
      ),

    history: (id, { before, limit = HISTORY_PAGE } = {}) =>
      answer(() => {
        found(id, { deleted: true })
        const { runs, next } = automationRuns.page(id, {
          before,
          limit: Math.min(Math.max(limit, 1), HISTORY_PAGE_MAX),
        })
        return {
          runs: runs.map((row) => ({
            ...runAnswer(row, now()),
            threadOpens:
              row.thread !== null && store.thread(row.thread) !== null,
          })),
          next,
        }
      }),

    changeSettings: (body) =>
      answer(() => {
        const patch = parsed(automationSettingsPatchSchema, body)
        for (const [provider, mode] of Object.entries(patch.modes ?? {})) {
          if (mode !== null) checkKnownMode({ provider, mode })
        }
        const settings = step(() => automations.changeSettings(patch))
        settingsChanged()
        return settings
      }),
  }
}
