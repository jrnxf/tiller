// The reminders API (reminders spec 4.8): the owner, the CLI and a Claude
// session set, list, move and cancel reminders from outside a run. Each route
// takes the runs token, so `tiller reminders` works from a machine that the
// service does not trust. A refused set answers 400 with the reason. The note
// and the input go only to the owner: a caller with the runs token is a peer,
// and the note is for run B and the owner's screen.

import { z } from "zod"

import {
  cancelReminder,
  listReminders,
  moveReminder,
  setReminder,
  sourceNumbers,
  type ReminderChangeError,
  type ReminderRecord,
} from "../../db/reminders"
import { parseAt } from "../../reminders/at"
import {
  checkFireAt,
  checkReminder,
  ReminderError,
  type CheckWake,
} from "../../reminders/check"
import { parseBody, readBody, uuidPattern } from "../request"
import { HttpError, json, type Route } from "../router"

import type { Json } from "@jrnxf/tiller/chat/protocol"

import type { Db } from "../../db/pool"
import type { NotificationChannel } from "../../notify/channel"
import type {
  ApiReminder,
  ApiReminderSource,
  ReminderResponse,
  RemindersResponse,
} from "../api-types"

const DAY = 24 * 60 * 60_000

// The input of the remind tool, plus the agent of a wake and its repository. A key is for the
// replay of a tool call, so the API takes none.
const setBody = z
  .object({
    at: z.string().min(1),
    kind: z.enum(["push", "wake"]),
    text: z.string(),
    url: z.string().optional(),
    agentId: z.string().optional(),
    input: z.json().optional(),
    note: z.string().optional(),
    repository: z.string().optional(),
  })
  .strict()

const moveBody = z.object({ at: z.string().min(1) }).strict()

/**
 * The reminders as the API sends them, each with run A and its number. A
 * caller with the runs token gets no note and no input.
 */
async function toApi(
  db: Db,
  list: readonly ReminderRecord[],
  byRunsToken: boolean,
): Promise<ApiReminder[]> {
  const numbers = await sourceNumbers(db, list)
  return list.map((reminder) => {
    const api = toApiReminder(reminder, sourceOf(reminder, numbers))
    if (!byRunsToken) return api
    const { note: _note, input: _input, ...shared } = api
    return shared
  })
}

/** Who set a reminder, as the run page says it (platform/reminders/note.ts). */
function sourceOf(
  reminder: ReminderRecord,
  numbers: ReadonlyMap<string, number>,
): ApiReminderSource {
  const number =
    reminder.createdByRunId === null
      ? undefined
      : numbers.get(reminder.createdByRunId)
  if (reminder.createdByRunId !== null && number !== undefined) {
    return { runId: reminder.createdByRunId, number }
  }
  // A deleted run A leaves its id, or none, but a depth over 0 says a run
  // set it.
  return reminder.chainDepth > 0 ? "gone" : "owner"
}

function toApiReminder(
  reminder: ReminderRecord,
  from: ApiReminderSource,
): ApiReminder {
  return {
    id: reminder.id,
    kind: reminder.kind,
    fireAt: reminder.fireAt.toISOString(),
    text: reminder.text,
    url: reminder.url,
    agentId: reminder.agentId,
    input: reminder.input,
    note: reminder.note,
    repository: reminder.repository,
    createdByRunId: reminder.createdByRunId,
    from,
    status: reminder.status,
    failure: reminder.failure,
    firedRunId: reminder.firedRunId,
    createdAt: reminder.createdAt.toISOString(),
    firedAt: reminder.firedAt?.toISOString() ?? null,
  }
}

function refused(error: unknown): unknown {
  return error instanceof ReminderError
    ? new HttpError(400, "bad_request", error.message)
    : error
}

/** The time that `at` names, or a 400 that says how to write it. */
function fireAtOf(at: string, now: Date): Date {
  try {
    return parseAt(at, now)
  } catch (error) {
    throw new HttpError(
      400,
      "bad_request",
      error instanceof Error ? error.message : String(error),
    )
  }
}

function notFound(id: string): HttpError {
  return new HttpError(404, "not_found", `No reminder has the id ${id}.`)
}

/** The id of the path. An id that is not a UUID names no reminder. */
function idOf(params: Record<string, string>): string {
  const id = params.id ?? ""
  if (!uuidPattern.test(id)) throw notFound(id)
  return id
}

/** The answer of a set, a move or a cancel: one reminder. */
async function one(
  db: Db,
  reminder: ReminderRecord,
  byRunsToken: boolean,
  status = 200,
): Promise<Response> {
  const [api] = await toApi(db, [reminder], byRunsToken)
  if (api === undefined) throw new Error("No reminder to answer with.")
  const body: ReminderResponse = { reminder: api }
  return json(body, { status })
}

/** The answer of a move or a cancel. */
function changed(
  db: Db,
  result: ReminderRecord | ReminderChangeError,
  id: string,
  byRunsToken: boolean,
): Promise<Response> {
  if (result === "not_found") throw notFound(id)
  if (result === "not_pending") {
    throw new HttpError(
      409,
      "conflict",
      `The reminder ${id} is not pending, so it cannot change.`,
    )
  }
  return one(db, result, byRunsToken)
}

export function reminderRoutes(deps: {
  db: Db
  /** The check of a wake. With none, a wake is refused. */
  checkWake?: CheckWake
  /** The push channel. Undefined when push is off, so a push is refused. */
  channel?: NotificationChannel
  now?: () => Date
}): Route[] {
  const now = deps.now ?? (() => new Date())
  return [
    {
      method: "GET",
      path: "/api/reminders",
      acceptsRunsToken: true,
      handler: async ({ byRunsToken }) => {
        const at = now()
        const body: RemindersResponse = {
          now: at.toISOString(),
          reminders: await toApi(
            deps.db,
            await listReminders(deps.db, new Date(at.getTime() - 7 * DAY)),
            byRunsToken,
          ),
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/reminders",
      acceptsRunsToken: true,
      handler: async ({ request, byRunsToken }) => {
        const asked = parseBody(setBody, await readBody(request))
        if (asked.kind === "push" && deps.channel === undefined) {
          throw new HttpError(
            400,
            "bad_request",
            "Push is not set up on this service, so a push reminder cannot be sent.",
          )
        }
        // One clock read for the parse and the check, so "1m" passes.
        const at = now()
        let set: ReminderRecord
        try {
          const checked = checkReminder(
            {
              kind: asked.kind,
              fireAt: fireAtOf(asked.at, at),
              text: asked.text,
              ...(asked.url === undefined ? {} : { url: asked.url }),
              ...(asked.agentId === undefined
                ? {}
                : { agentId: asked.agentId }),
              ...(asked.input === undefined
                ? {}
                : { input: asked.input as Json }),
              ...(asked.note === undefined ? {} : { note: asked.note }),
              ...(asked.repository === undefined
                ? {}
                : { repository: asked.repository }),
            },
            { now: at, checkWake: deps.checkWake },
          )
          ;({ reminder: set } = await setReminder(deps.db, {
            ...checked,
            createdByRunId: null,
            chainDepth: 0,
            dedupeKey: null,
          }))
        } catch (error) {
          throw refused(error)
        }
        // Outside the try: a failed lookup after the set is a 500, not a 400
        // that tells the caller that nothing was set.
        return one(deps.db, set, byRunsToken, 201)
      },
    },
    {
      method: "PATCH",
      path: "/api/reminders/:id",
      acceptsRunsToken: true,
      handler: async ({ request, params, byRunsToken }) => {
        const id = idOf(params)
        const { at: text } = parseBody(moveBody, await readBody(request))
        const at = now()
        const fireAt = fireAtOf(text, at)
        try {
          checkFireAt(fireAt, at)
        } catch (error) {
          throw refused(error)
        }
        return changed(
          deps.db,
          await moveReminder(deps.db, id, fireAt),
          id,
          byRunsToken,
        )
      },
    },
    {
      method: "DELETE",
      path: "/api/reminders/:id",
      acceptsRunsToken: true,
      handler: async ({ params, byRunsToken }) => {
        const id = idOf(params)
        return changed(
          deps.db,
          await cancelReminder(deps.db, id),
          id,
          byRunsToken,
        )
      },
    },
  ]
}
