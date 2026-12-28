// The automations of this runner over HTTP (no server spec 5.8, automations
// spec 5.14): `/v1/automations` and its parts. The clock checks each rule and
// writes. This file only turns a request into a call of it.
//
// The Automations page reads these paths as it read those of the hub, so the
// bodies, the status codes and the shape of an error,
// `{ error: { code, message } }`, are the same. Each other path of the runner
// answers `{ code, message }`.
//
// The draft of a sentence, `POST /v1/automations/draft`, is in ./server.ts.
import type {
  AutomationCreate,
  AutomationList,
  AutomationPatch,
  AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"

import type { ClockAnswer, ClockApi } from "../clock/clock"

const PATH = /^\/v1\/automations(?:\/([^/]+)(?:\/([^/]+))?)?$/

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const RUNS_PAGE_MAX = 200

/**
 * The id that a device gives a write, a UUID. The device sends the write again
 * with the same one when no answer came, and it has one effect.
 */
export const WRITE_KEY_HEADER = "idempotency-key"

function problem(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status })
}

/** A request that the clock must not see. */
class BadRequest extends Error {}

/** The JSON of a body. With no body, an empty object. */
async function bodyOf(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new BadRequest("The body is not valid JSON.")
  }
}

/** The page of a history that the query asks for. */
function pageOf(query: URLSearchParams): { before?: string; limit?: number } {
  const before = query.get("before")
  if (before !== null && !UUID.test(before)) {
    throw new BadRequest('The query "before" is not a cursor of this list.')
  }
  const text = query.get("limit")
  const limit = Number(text)
  if (
    text !== null &&
    (!/^\d+$/.test(text) || limit < 1 || limit > RUNS_PAGE_MAX)
  ) {
    throw new BadRequest(
      `The query "limit" must be a whole number from 1 to ${RUNS_PAGE_MAX}.`,
    )
  }
  return {
    ...(before === null ? {} : { before }),
    ...(text === null ? {} : { limit }),
  }
}

/** The key of a write, or undefined for a caller that sends it one time. */
function keyOf(request: Request): string | undefined {
  const key = request.headers.get(WRITE_KEY_HEADER)
  if (key === null) return undefined
  if (UUID.test(key)) return key.toLowerCase()
  throw new BadRequest(`The header "${WRITE_KEY_HEADER}" must be a UUID.`)
}

/** What the clock said, as HTTP. */
function respond<T>(
  answer: ClockAnswer<T>,
  body: (value: T) => unknown = (value) => value,
  status = 200,
): Response {
  if (answer.ok) return Response.json(body(answer.value), { status })
  const { code, message, twin } = answer
  if (code === "not_found") return problem(404, code, message)
  if (code === "stopped") return problem(503, "unavailable", message)
  if (code !== "name_taken") return problem(400, code, message)
  // The refusal gives the first one, so its reader can change it.
  return Response.json(
    { error: { code, message }, automation: twin ?? null },
    { status: 400 },
  )
}

/** The answer of a path of the automations, or null for another path. */
export async function automationPaths(
  api: ClockApi,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const match = PATH.exec(url.pathname)
  if (match === null) return null
  const [, id = "", part] = match
  const shape =
    id === "" || (id === "settings" && part === undefined)
      ? id
      : `:id${part === undefined ? "" : `/${part}`}`
  try {
    const key = keyOf(request)
    // The clock checks the shape of each body.
    switch (`${request.method} ${shape}`) {
      case "GET ":
        return respond(await api.list(), (automations): AutomationList => ({
          automations,
        }))
      case "POST ": {
        const body = (await bodyOf(request)) as AutomationCreate
        return respond(await api.create(body, key), undefined, 201)
      }
      case "GET settings":
        return respond(await api.settings())
      case "PATCH settings": {
        const body = (await bodyOf(request)) as AutomationSettingsPatch
        return respond(await api.changeSettings(body))
      }
      // An old link still offers the restore of a deleted one.
      case "GET :id":
        return respond(await api.read(id, { deleted: true }))
      case "PATCH :id": {
        const body = (await bodyOf(request)) as AutomationPatch
        return respond(await api.change(id, body, key))
      }
      case "DELETE :id":
        return respond(await api.remove(id, key))
      case "GET :id/runs":
        return respond(await api.history(id, pageOf(url.searchParams)))
      case "POST :id/run":
        return respond(await api.runNow(id))
      case "POST :id/pause":
        return respond(await api.act(id, "pause", key))
      case "POST :id/resume":
        return respond(await api.act(id, "resume", key))
      case "POST :id/restore":
        return respond(await api.restore(id, key))
      case "DELETE :id/note":
        return respond(await api.clearNote(id, key))
      default:
        return null
    }
  } catch (error) {
    if (error instanceof BadRequest) {
      return problem(400, "bad_request", error.message)
    }
    console.error("A request of the automations failed.", error)
    return problem(500, "internal", "The runner failed to answer.")
  }
}
