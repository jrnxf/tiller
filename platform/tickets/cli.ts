// The ticket list commands, for the owner and for the session that ran
// `/to-tickets` (ticket loop spec 5.1, 7). They call the HTTP API of the
// service that runs now, as the run commands do, so they open no database and
// import no npm package: a machine that is not the service host runs them
// from a copy of the source with no node_modules.
//
//   tiller tickets propose <owner/repo> <spec issue> <issue>...
//   tiller tickets list [--state pending|approved|denied|closed]
//
// Since the sign-in, the service proves each request, from loopback too
// (sign-in spec 5.13). `list` reads a route that takes only the ticket token,
// so it sends TICKETS_API_TOKEN. `propose` sends the runs token, as
// `tiller runs` does. Each comes from the env file of the service on the host.
// platform/cli.ts runs them.

import { parseArgs } from "node:util"

import {
  hostToken,
  missingRunsToken,
  missingTicketsToken,
} from "../service-address"
import { createClient, ServiceError } from "../service-client"

import type {
  ApiTicketList,
  ProposeTicketListRequest,
  ProposeTicketListResponse,
  TicketListsResponse,
} from "../http/api-types"

export const ticketsUsage = `Usage:
  tiller tickets propose <owner/repo> <spec issue> <issue>...
  tiller tickets list [--state pending|approved|denied|closed]

Each command takes:
  --url <origin>  The service to call. The default is TILLER_URL, else the service of LISTEN_HOST and LISTEN_PORT

list sends TICKETS_API_TOKEN, and propose sends RUNS_API_TOKEN. On the host,
run the command with the env file of the service.`

/** The outcome of one command: the text to print and the exit code. */
export type TicketsCommandResult = { output: string; code: 0 | 1 }

const states = ["pending", "approved", "denied", "closed"] as const

function fail(output: string): TicketsCommandResult {
  return { output, code: 1 }
}

// "#12" and "12" both name issue 12.
function issueNumber(text: string): number | null {
  const match = /^#?(\d+)$/.exec(text)
  return match ? Number(match[1]) : null
}

function describe(list: ApiTicketList): string {
  const head = `${list.id}  ${list.state} v${list.version}  ${list.repository}  spec #${list.specIssue}  ${list.createdAt}`
  const tickets = list.tickets.map((ticket) => {
    const blockers = ticket.blockers.map((blocker) =>
      blocker.repository.toLowerCase() === list.repository.toLowerCase()
        ? `#${blocker.number}`
        : `${blocker.repository}#${blocker.number}`,
    )
    const after = blockers.length > 0 ? `  (after ${blockers.join(", ")})` : ""
    const cancelled = ticket.cancelledAt ? "  cancelled" : ""
    const stopped = ticket.stopReason
      ? `  changed since approval: ${ticket.stopReason}`
      : ""
    return `  #${ticket.number}  ${ticket.title}${after}${cancelled}${stopped}`
  })
  return [head, ...tickets].join("\n")
}

async function list(
  client: ReturnType<typeof createClient>,
  state: string | undefined,
  positionals: readonly string[],
): Promise<TicketsCommandResult> {
  if (positionals.length > 0) return fail(ticketsUsage)
  let query = ""
  if (state !== undefined) {
    const picked = states.find((name) => name === state)
    if (picked === undefined) return fail(ticketsUsage)
    query = `?state=${picked}`
  }
  const { lists } = await client.get<TicketListsResponse>(
    `/api/ticket-lists${query}`,
  )
  if (lists.length === 0) return { output: "No ticket lists.", code: 0 }
  return { output: lists.map(describe).join("\n\n"), code: 0 }
}

async function propose(
  client: ReturnType<typeof createClient>,
  positionals: readonly string[],
): Promise<TicketsCommandResult> {
  const [repository, ...texts] = positionals
  if (repository === undefined || texts.length < 2) return fail(ticketsUsage)
  const bad = texts.filter((text) => issueNumber(text) === null)
  if (bad.length > 0) return fail(`Not an issue number: ${bad.join(", ")}.`)
  const [specIssue, ...issues] = texts.flatMap((text) => {
    const number = issueNumber(text)
    return number === null ? [] : [number]
  })
  if (specIssue === undefined) return fail(ticketsUsage)
  const body: ProposeTicketListRequest = { repository, specIssue, issues }
  let answer: ProposeTicketListResponse
  try {
    answer = await client.send<ProposeTicketListResponse>(
      "POST",
      "/api/ticket-lists",
      body,
    )
  } catch (error) {
    // The service refuses a list that breaks a rule with 400, and one
    // sentence per issue.
    if (error instanceof ServiceError && error.status === 400) {
      return fail(`The list is refused: ${error.message}`)
    }
    throw error
  }
  return {
    output: `Proposed. The list waits for the owner's answer.\n\n${describe(answer.list)}`,
    code: 0,
  }
}

export async function runTicketsCommand(
  args: readonly string[],
  deps: {
    /** The origin of the service, unless --url names another. */
    url: string
  },
): Promise<TicketsCommandResult> {
  const [command, ...rest] = args
  let flags: { url?: string; state?: string }
  let positionals: string[]
  try {
    const parsed = parseArgs({
      args: rest,
      options: { url: { type: "string" }, state: { type: "string" } },
      allowPositionals: true,
      strict: true,
    })
    flags = parsed.values
    positionals = parsed.positionals
  } catch {
    return fail(ticketsUsage)
  }
  const origin = (flags.url ?? deps.url).replace(/\/+$/, "")
  try {
    if (command === "list") {
      const token = hostToken(process.env, "TICKETS_API_TOKEN")
      if (token === undefined) return fail(missingTicketsToken)
      return await list(createClient(origin, token), flags.state, positionals)
    }
    if (command === "propose" && flags.state === undefined) {
      const token = hostToken(process.env, "RUNS_API_TOKEN")
      if (token === undefined) return fail(missingRunsToken)
      return await propose(createClient(origin, token), positionals)
    }
  } catch (error) {
    if (error instanceof ServiceError) return fail(error.message)
    throw error
  }
  return fail(ticketsUsage)
}
