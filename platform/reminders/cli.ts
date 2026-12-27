// The reminder commands, for the owner and for a Claude session that wants a
// push or a wake later (reminders spec 4.8). They call the HTTP API of the
// service that runs now, as `tiller runs` does, and import no npm package
// (platform/reminders/no-packages.test.ts).
//
//   tiller reminders add --at <time> --text <text> [--link <url>]
//   tiller reminders add --at <time> --text <text> --agent <id> [--repository <owner/name>] [--input <json>] [--note <text>]
//   tiller reminders list
//   tiller reminders move <id> --at <time>
//   tiller reminders cancel <id>
//
// platform/cli.ts runs them.

import { parseArgs } from "node:util"

import { hostToken, missingRunsToken } from "../service-address"
import { createClient, ServiceError } from "../service-client"
import { isDuration, parseAt } from "./at"

import type {
  ApiReminder,
  ReminderResponse,
  RemindersResponse,
} from "../http/api-types"

export const remindersUsage = `Usage:
  tiller reminders add --at <time> --text <text> [--link <url>]
  tiller reminders add --at <time> --text <text> --agent <id> [--repository <owner/name>] [--input <json>] [--note <text>]
  tiller reminders list
  tiller reminders move <id> --at <time>
  tiller reminders cancel <id>

With --agent, add sets a wake: it starts a run of that agent at the time, with
the input and the note. An agent with a workspace and no fixed repository
needs --repository, the repository of that run. Without --agent, add sets a
push to your phone, and --link is the page that opens on a tap.

--at takes a duration from now, such as 20m, 2d or 1d6h, or a date and a time,
such as 2026-12-20T09:00. A time with no offset is in the time zone of this
machine. The command sends a date and a time in UTC.

Each command takes:
  --url <origin>  The service to call. The default is TILLER_URL, else the service of LISTEN_HOST and LISTEN_PORT
  --json          Print JSON, one value per line

Each request carries the runs token: the one in the file of TILLER_RUNS_TOKEN_FILE,
else RUNS_API_TOKEN. On the host, run the command with the env file of the service.`

export type RemindersCommandDeps = {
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
  /** The clock of a duration. A test sets it. */
  now?: () => Date
}

/** A bad flag, with a message for the owner. The command exits with 1. */
class CommandError extends Error {}

const options = {
  url: { type: "string" },
  json: { type: "boolean" },
  at: { type: "string" },
  text: { type: "string" },
  link: { type: "string" },
  agent: { type: "string" },
  input: { type: "string" },
  note: { type: "string" },
  repository: { type: "string" },
} as const

type Flags = ReturnType<typeof parseArgs<{ options: typeof options }>>["values"]

// The flags that each command takes, besides --url and --json, and the
// count of its positionals.
const commands: Record<
  string,
  { flags: readonly (keyof Flags)[]; positionals: number }
> = {
  add: {
    flags: ["at", "text", "link", "agent", "repository", "input", "note"],
    positionals: 0,
  },
  list: { flags: [], positionals: 0 },
  move: { flags: ["at"], positionals: 1 },
  cancel: { flags: [], positionals: 1 },
}

/** One line for a reminder in a list. */
export function reminderLine(reminder: ApiReminder): string {
  const target = reminder.kind === "wake" ? `wake ${reminder.agentId}` : "push"
  const failure = reminder.failure === null ? "" : `  (${reminder.failure})`
  return `${reminder.id}  ${reminder.status}  ${reminder.fireAt}  ${target}  ${reminder.text}${failure}`
}

/**
 * The time of --at as the command sends it. A date and a time go in UTC, and
 * one with no offset is local to this machine. A duration goes as written,
 * so it counts from the clock of the service, as its limits do: "1m" passes.
 */
function fireAtOf(flags: Flags, now: Date): string {
  if (flags.at === undefined) throw new CommandError("--at is required.")
  try {
    const fireAt = parseAt(flags.at, now, { localTime: true })
    return isDuration(flags.at) ? flags.at.trim() : fireAt.toISOString()
  } catch (error) {
    throw new CommandError(
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** The body of POST /api/reminders. */
function addBody(flags: Flags, now: Date) {
  if (flags.text === undefined) throw new CommandError("--text is required.")
  const at = fireAtOf(flags, now)
  if (flags.agent === undefined) {
    if (
      flags.input !== undefined ||
      flags.note !== undefined ||
      flags.repository !== undefined
    ) {
      throw new CommandError(
        "--input, --note and --repository are for a wake. Name the agent with --agent.",
      )
    }
    return {
      kind: "push",
      at,
      text: flags.text,
      ...(flags.link === undefined ? {} : { url: flags.link }),
    }
  }
  if (flags.link !== undefined) {
    throw new CommandError("--link is for a push. Leave out --agent.")
  }
  let input: unknown
  if (flags.input !== undefined) {
    try {
      input = JSON.parse(flags.input)
    } catch {
      throw new CommandError("--input is not valid JSON.")
    }
  }
  return {
    kind: "wake",
    at,
    text: flags.text,
    agentId: flags.agent,
    ...(flags.repository === undefined ? {} : { repository: flags.repository }),
    ...(input === undefined ? {} : { input }),
    ...(flags.note === undefined ? {} : { note: flags.note }),
  }
}

function reminderPath(id: string): string {
  return `/api/reminders/${encodeURIComponent(id)}`
}

export async function runRemindersCommand(
  args: readonly string[],
  deps: RemindersCommandDeps,
): Promise<0 | 1> {
  const [command, ...rest] = args
  const shape = command === undefined ? undefined : commands[command]
  const usage = (): 1 => {
    deps.err(remindersUsage)
    return 1
  }
  if (shape === undefined) return usage()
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
    return usage()
  }
  const extra = Object.keys(flags).filter(
    (name) =>
      name !== "url" &&
      name !== "json" &&
      !shape.flags.includes(name as keyof Flags),
  )
  if (extra.length > 0 || positionals.length !== shape.positionals) {
    return usage()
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
  const now = (deps.now ?? (() => new Date()))()
  const printOne = ({ reminder }: ReminderResponse) =>
    deps.out(json ? JSON.stringify({ reminder }) : reminderLine(reminder))
  const [id = ""] = positionals

  try {
    switch (command) {
      case "add": {
        printOne(
          await client.send<ReminderResponse>(
            "POST",
            "/api/reminders",
            addBody(flags, now),
          ),
        )
        return 0
      }
      case "list": {
        const { reminders } =
          await client.get<RemindersResponse>("/api/reminders")
        deps.out(
          json
            ? JSON.stringify({ reminders })
            : reminders.length === 0
              ? "No reminders."
              : reminders.map(reminderLine).join("\n"),
        )
        return 0
      }
      case "move": {
        printOne(
          await client.send<ReminderResponse>("PATCH", reminderPath(id), {
            at: fireAtOf(flags, now),
          }),
        )
        return 0
      }
      case "cancel": {
        printOne(
          await client.send<ReminderResponse>("DELETE", reminderPath(id)),
        )
        return 0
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
