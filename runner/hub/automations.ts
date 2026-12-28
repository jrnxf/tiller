// The report of the GitHub events to the hub (event triggers spec 5.7). Each
// request carries the runner credential in `Authorization`, as a put of a file
// does (`files.ts`), and goes only to the hub of the open line. No log line
// holds it.

import {
  type GitHubReport,
  gitHubReportAnswerSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"

import { type Fetch, jsonOf } from "./pairing"

import type { HubTarget } from "./files"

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

/** The most bytes of an answer: it holds the keys of one report. */
const ANSWER_BYTES = 8 * 1024 * 1024

const TIMEOUT_MS = 15_000

/** A report that got no answer. */
const lost = (reason: string) => ({ ok: false, lost: true, reason }) as const

export function makeGitHubReportApi(options: {
  /** The hub of the open line, or null while it is closed. */
  hub: () => HubTarget | null
  fetch?: Fetch
  timeoutMs?: number
}): GitHubReportApi {
  const send = options.fetch ?? fetch
  return {
    async report(body, signal) {
      const hub = options.hub()
      if (hub === null) return lost("the line is closed")
      const limit = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS)
      let response: Response
      let answer: unknown
      try {
        response = await send(`${hub.url}/v1/automations/events`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${hub.credential}`,
            [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          redirect: "error",
          signal:
            signal === undefined ? limit : AbortSignal.any([signal, limit]),
        })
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
