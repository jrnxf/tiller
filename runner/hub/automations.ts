// The automations of the hub, for the tools of a thread (automations spec
// 5.12 and 5.14). Each request carries the runner credential in
// `Authorization`, as a put of a file does (`files.ts`), and goes only to the
// hub of the open line. No log line holds it.
//
// The report of the GitHub events goes the same way (event triggers spec 5.7).
//
// Each failure of a tool comes back as one sentence for the agent. A refusal of a rule
// (400) has a sentence for the owner, which goes through as it is.

import {
  type Automation,
  type AutomationCreate,
  automationListSchema,
  type AutomationPatch,
  automationSchema,
  type AutomationSettings,
  automationSettingsSchema,
  type GitHubReport,
  gitHubReportAnswerSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { type Fetch, jsonOf } from "./pairing"

import type { HubTarget } from "./files"

export type AutomationAnswer<T> =
  | { ok: true; value: T }
  | {
      ok: false
      message: string
      /** The first automation of a refused twin (`name_taken`). */
      twin?: Automation
    }

export type AutomationApi = {
  list(): Promise<AutomationAnswer<Automation[]>>
  read(id: string): Promise<AutomationAnswer<Automation>>
  settings(): Promise<AutomationAnswer<AutomationSettings>>
  create(body: AutomationCreate): Promise<AutomationAnswer<Automation>>
  change(
    id: string,
    patch: AutomationPatch,
  ): Promise<AutomationAnswer<Automation>>
  act(
    id: string,
    act: "pause" | "resume",
  ): Promise<AutomationAnswer<Automation>>
  remove(id: string): Promise<AutomationAnswer<Automation>>
}

/**
 * What the hub says of a report: the keys that it took, or why it took none.
 * `lost`: no answer came, so the hub may have taken the events. `reason` has
 * no text of the hub: it can repeat a title.
 */
export type GitHubReportResult =
  | { ok: true; taken: string[] }
  | { ok: false; lost: boolean; reason: string }

export type GitHubReportApi = {
  /** Hands the events of a read to the hub. It never throws. */
  report(
    report: GitHubReport,
    signal?: AbortSignal,
  ): Promise<GitHubReportResult>
}

/** The most bytes of an answer: a list holds the prompts, of 10,000 each. */
const ANSWER_BYTES = 8 * 1024 * 1024

const TIMEOUT_MS = 15_000

const refusalSchema = z.object({
  error: z.object({ message: z.string().min(1) }),
  automation: automationSchema.nullish().catch(undefined),
})

const one = (id: string) => `/${encodeURIComponent(id)}`

/** A report that got no answer. */
const lost = (reason: string) => ({ ok: false, lost: true, reason }) as const

const failed = (message: string) => ({ ok: false, message }) as const

export function makeAutomationApi(options: {
  /** The hub of the open line, or null while it is closed. */
  hub: () => HubTarget | null
  fetch?: Fetch
  timeoutMs?: number
}): AutomationApi & GitHubReportApi {
  const send = options.fetch ?? fetch

  /** One request to the hub. It throws when no answer comes in time. */
  function request(
    hub: HubTarget,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    const limit = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS)
    return send(`${hub.url}/v1/automations${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${hub.credential}`,
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
    })
  }

  async function call<T>(
    schema: z.ZodType<T>,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path = "",
    body?: unknown,
  ): Promise<AutomationAnswer<T>> {
    const hub = options.hub()
    if (hub === null) {
      return failed(
        "The hub cannot be reached now, and it keeps the automations. Nothing changed. Try again later.",
      )
    }
    // A write whose answer is lost can have reached the hub.
    const lost =
      method === "GET"
        ? "The hub did not answer. Try again later."
        : "The hub did not answer, so the change may or may not be made. Call list before you try again."
    let response: Response
    try {
      response = await request(hub, method, path, body)
    } catch {
      return failed(lost)
    }
    const answer = await jsonOf(response, ANSWER_BYTES)
    if (response.ok) {
      const parsed = schema.safeParse(answer)
      return parsed.success ? { ok: true, value: parsed.data } : failed(lost)
    }
    const refusal = refusalSchema.safeParse(answer)
    if (response.status === 400 && refusal.success) {
      const { error, automation } = refusal.data
      return {
        ...failed(error.message),
        ...(automation ? { twin: automation } : {}),
      }
    }
    if (response.status === 404) {
      return failed(
        path === "" || path === "/settings"
          ? "The hub has an older tiller with no automations. Ask the owner to update it."
          : "No automation has this id. Call list.",
      )
    }
    return failed(`The hub refused it with the status ${response.status}.`)
  }

  return {
    async list() {
      const answer = await call(automationListSchema, "GET")
      return answer.ok ? { ok: true, value: answer.value.automations } : answer
    },
    read: (id) => call(automationSchema, "GET", one(id)),
    settings: () => call(automationSettingsSchema, "GET", "/settings"),
    create: (body) => call(automationSchema, "POST", "", body),
    change: (id, patch) => call(automationSchema, "PATCH", one(id), patch),
    act: (id, act) => call(automationSchema, "POST", `${one(id)}/${act}`),
    remove: (id) => call(automationSchema, "DELETE", one(id)),
    async report(body, signal) {
      const hub = options.hub()
      if (hub === null) return lost("the line is closed")
      let response: Response
      let answer: unknown
      try {
        response = await request(hub, "POST", "/events", body, signal)
        answer = await jsonOf(response, ANSWER_BYTES)
      } catch {
        return lost("no answer")
      }
      if (!response.ok) {
        return { ok: false, lost: false, reason: `status ${response.status}` }
      }
      const parsed = gitHubReportAnswerSchema.safeParse(answer)
      return parsed.success
        ? { ok: true, taken: parsed.data.taken }
        : lost("an answer that is not valid")
    },
  }
}
