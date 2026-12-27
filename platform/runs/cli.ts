// The run commands, for the owner and for a coding session that hands work
// to an agent. A run lives in the service process, so these commands do not
// open the database as the store command does: they call the HTTP API of the
// service that runs now.
//
//   tiller runs start <agent> [input]
//   tiller runs list
//   tiller runs show <run>
//   tiller runs watch <run>
//   tiller runs cancel <run>
//   tiller runs steer <run> <text>
//   tiller runs retry <run>
//   tiller runs follow-up <run> <text>
//
// platform/cli.ts runs them.

import { parseArgs } from "node:util"

import { efforts } from "../effort"
import { hostToken, missingRunsToken } from "../service-address"
import { createClient, ServiceError } from "../service-client"
import { credentialFact } from "./credential-fact"
import { feedFilters } from "./feed"
import {
  readEvents,
  runHead,
  runLine,
  runPath,
  transcriptLines,
  type Frame,
} from "./run-client"

import type {
  AllRunsResponse,
  ApiCredentialPause,
  CredentialsResponse,
  RunDetailResponse,
  RunResponse,
  SteerRunResponse,
} from "../http/api-types"

export const runsUsage = `Usage:
  tiller runs start <agent> [input] [--repository <owner/name>] [--model <id>] [--effort <level>] [--wait]
  tiller runs list [--agent <id>] [--state <state>] [--limit <n>]
  tiller runs show <run>
  tiller runs watch <run> [--timeout <seconds>]
  tiller runs cancel <run>
  tiller runs steer <run> <text>
  tiller runs retry <run> [--from step|start] [--model <id>] [--effort <level>] [--wait]
  tiller runs follow-up <run> <text> [--model <id>] [--effort <level>] [--wait]

Each command takes:
  --url <origin>  The service to call. The default is TILLER_URL, else the service of LISTEN_HOST and LISTEN_PORT
  --json          Print JSON, one value per line

show prints the transcript so far. watch follows the run to its end, and so does --wait.
A command with --wait also takes --timeout <seconds>.
Each request carries the runs token: the one in the file of TILLER_RUNS_TOKEN_FILE,
else RUNS_API_TOKEN. On the host, run the command with the env file of the service.

watch and --wait exit with:
  0  The run succeeded
  1  The run failed or was cancelled
  2  The run waits for your approval. Answer it in the console, then watch the run again
  3  The time of --timeout passed, and the run goes on`

export type RunsCommandDeps = {
  /** The origin of the service, such as http://127.0.0.1:3000. */
  url: string
  /**
   * The runs token from TILLER_RUNS_TOKEN_FILE. Without it, the command sends
   * RUNS_API_TOKEN of its environment, and refuses to run with neither.
   */
  token?: string
  /** Prints one line of the answer. */
  out: (line: string) => void
  /** Prints one line of an error. */
  err: (line: string) => void
  /** The wait before a new try of a stream that broke. The default is 1 s. */
  retryMs?: number
}

/** A bad flag, with a message for the owner. The command exits with 1. */
class CommandError extends Error {}

const options = {
  url: { type: "string" },
  json: { type: "boolean" },
  wait: { type: "boolean" },
  agent: { type: "string" },
  state: { type: "string" },
  limit: { type: "string" },
  repository: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  from: { type: "string" },
  timeout: { type: "string" },
} as const

type Flags = ReturnType<typeof parseArgs<{ options: typeof options }>>["values"]

// The flags that each command takes, besides --url and --json.
const flagsOf: Record<string, readonly (keyof Flags)[]> = {
  start: ["repository", "model", "effort", "wait", "timeout"],
  list: ["agent", "state", "limit"],
  show: [],
  watch: ["timeout"],
  cancel: [],
  steer: [],
  retry: ["from", "model", "effort", "wait", "timeout"],
  "follow-up": ["model", "effort", "wait", "timeout"],
}

/** The exit code of a command. The usage text names each one. */
export type RunsExitCode = 0 | 1 | 2 | 3

/* ------------------------------------------------------------------
   The commands
------------------------------------------------------------------ */

function effortOf(flags: Flags) {
  if (flags.effort === undefined) return undefined
  const effort = efforts.find((level) => level === flags.effort)
  if (effort === undefined) {
    throw new CommandError(`--effort must be one of ${efforts.join(", ")}.`)
  }
  return effort
}

function modelFields(flags: Flags) {
  const effort = effortOf(flags)
  return {
    ...(flags.model === undefined ? {} : { model: flags.model }),
    ...(effort === undefined ? {} : { effort }),
  }
}

export async function runRunsCommand(
  args: readonly string[],
  deps: RunsCommandDeps,
): Promise<RunsExitCode> {
  const [command, ...rest] = args
  const allowed = command === undefined ? undefined : flagsOf[command]
  if (allowed === undefined) {
    deps.err(runsUsage)
    return 1
  }
  let flags: Flags
  let positionals: string[]
  try {
    const parsed = parseArgs({
      args: [...rest],
      options,
      allowPositionals: true,
      strict: true,
    })
    flags = parsed.values
    positionals = parsed.positionals
  } catch {
    deps.err(runsUsage)
    return 1
  }
  const extra = Object.keys(flags).filter(
    (name) =>
      name !== "url" &&
      name !== "json" &&
      !allowed.includes(name as keyof Flags),
  )
  if (extra.length > 0) {
    deps.err(runsUsage)
    return 1
  }

  // Since the sign-in, the service proves each request, from loopback too
  // (sign-in spec 5.13). So a command with no token calls nothing.
  const token = deps.token ?? hostToken(process.env, "RUNS_API_TOKEN")
  if (token === undefined) {
    deps.err(missingRunsToken)
    return 1
  }
  const json = flags.json === true
  const client = createClient(
    (flags.url ?? deps.url).replace(/\/+$/, ""),
    token,
  )
  const retryMs = deps.retryMs ?? 1000
  const print = (value: unknown, text: string) =>
    deps.out(json ? JSON.stringify(value) : text)

  /**
   * Follows a run to its end, or to the point where it can go no further
   * without the owner. The exit code is 0 only for a run that passed.
   */
  async function watch(
    runId: string,
    seconds: number | undefined,
  ): Promise<RunsExitCode> {
    const abort = new AbortController()
    const timer =
      seconds === undefined
        ? undefined
        : setTimeout(() => abort.abort(), seconds * 1000)
    let state: Awaited<ReturnType<typeof readEvents>>
    try {
      state = await readEvents(
        client,
        runId,
        { follow: true, retryMs, signal: abort.signal },
        (event) => {
          if (json) return deps.out(JSON.stringify(event))
          const lines = transcriptLines(event)
          if (lines !== null) deps.out(lines)
        },
      )
    } finally {
      clearTimeout(timer)
    }
    const again = `tiller runs watch ${runId}`
    if (state === "waiting") {
      print(
        { type: "waiting" },
        `The run waits for your approval. Answer it in the console, then follow the run again: ${again}`,
      )
      return 2
    }
    if (state === "timeout") {
      print(
        { type: "timeout", seconds },
        `The run did not end in ${seconds}s. It goes on. Follow it again: ${again}`,
      )
      return 3
    }
    print({ type: "end", state }, `Run ${state}.`)
    return state === "succeeded" ? 0 : 1
  }

  /** Prints a new run, then follows it when the command has --wait. */
  async function started(
    { run }: RunResponse,
    seconds: number | undefined,
  ): Promise<RunsExitCode> {
    print({ run }, runLine(run))
    return flags.wait === true ? watch(run.id, seconds) : 0
  }

  // The flags are checked before a request, so a bad one starts no run.
  function timeoutSeconds(): number | undefined {
    if (flags.timeout === undefined) return undefined
    if (command !== "watch" && flags.wait !== true) {
      throw new CommandError("--timeout needs --wait.")
    }
    const seconds = Number(flags.timeout)
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new CommandError("--timeout must be a number of seconds above 0.")
    }
    return seconds
  }

  // The paused pools (credential health spec 4.7). A service with no
  // credential health, or an older one, lists the runs alone.
  async function pausedPools(): Promise<ApiCredentialPause[]> {
    try {
      return (await client.get<CredentialsResponse>("/api/credentials")).pools
    } catch (error) {
      if (error instanceof ServiceError) return []
      throw error
    }
  }

  const usage = (): 1 => {
    deps.err(runsUsage)
    return 1
  }
  const [first, second, ...more] = positionals

  try {
    const seconds = timeoutSeconds()
    switch (command) {
      case "start": {
        if (first === undefined || more.length > 0) return usage()
        return await started(
          await client.send<RunResponse>("POST", "/api/runs", {
            agentId: first,
            ...(second === undefined ? {} : { input: second }),
            ...(flags.repository === undefined
              ? {}
              : { repository: flags.repository }),
            ...modelFields(flags),
          }),
          seconds,
        )
      }
      case "list": {
        if (first !== undefined) return usage()
        const filter = feedFilters.find((name) => name === flags.state)
        if (flags.state !== undefined && filter === undefined) {
          throw new CommandError(
            `--state must be one of ${feedFilters.join(", ")}.`,
          )
        }
        const query = new URLSearchParams()
        if (flags.agent !== undefined) query.set("agent", flags.agent)
        if (filter !== undefined) query.set("filter", filter)
        query.set("limit", flags.limit ?? "20")
        const [page, paused] = await Promise.all([
          client.get<AllRunsResponse>(`/api/runs?${query}`),
          pausedPools(),
        ])
        const runs = page.feed.flatMap((entry) =>
          entry.kind === "missed" ? [] : [entry.run],
        )
        const now = Date.now()
        print(
          { runs, nextCursor: page.nextCursor, paused },
          [
            ...paused.map(
              (pause) =>
                `${credentialFact(pause, now)} Put a new ${pause.variable} in the deploy vault and deploy.`,
            ),
            runs.length === 0 ? "No runs." : runs.map(runLine).join("\n"),
          ].join("\n"),
        )
        return 0
      }
      case "show": {
        if (first === undefined || second !== undefined) return usage()
        const detail = await client.get<RunDetailResponse>(runPath(first))
        const events: Frame[] = []
        await readEvents(client, first, { follow: false, retryMs }, (event) => {
          events.push(event)
        })
        const lines = events.flatMap((event) => transcriptLines(event) ?? [])
        print(
          { ...detail, events },
          [runHead(detail.run), "", ...lines].join("\n").trimEnd(),
        )
        return 0
      }
      case "watch": {
        if (first === undefined || second !== undefined) return usage()
        return await watch(first, seconds)
      }
      case "cancel": {
        if (first === undefined || second !== undefined) return usage()
        const body = await client.send<RunResponse>(
          "POST",
          `${runPath(first)}/cancel`,
        )
        print(body, runLine(body.run))
        return 0
      }
      case "steer": {
        if (first === undefined || second === undefined || more.length > 0) {
          return usage()
        }
        const body = await client.send<SteerRunResponse>(
          "POST",
          `${runPath(first)}/steer`,
          { text: second },
        )
        print(
          body,
          body.kind === "steer"
            ? "Sent. The agent reads it at its next model call."
            : "Kept as a note for your coming answer.",
        )
        return 0
      }
      case "retry": {
        if (first === undefined || second !== undefined) return usage()
        const from = flags.from ?? "step"
        if (from !== "step" && from !== "start") {
          throw new CommandError("--from must be step or start.")
        }
        return await started(
          await client.send<RunResponse>("POST", `${runPath(first)}/retry`, {
            from,
            ...modelFields(flags),
          }),
          seconds,
        )
      }
      case "follow-up": {
        if (first === undefined || second === undefined || more.length > 0) {
          return usage()
        }
        return await started(
          await client.send<RunResponse>(
            "POST",
            `${runPath(first)}/follow-up`,
            {
              text: second,
              ...modelFields(flags),
            },
          ),
          seconds,
        )
      }
      default:
        return usage()
    }
  } catch (error) {
    if (!(error instanceof CommandError || error instanceof ServiceError)) {
      throw error
    }
    deps.err(error.message)
    return 1
  }
}
