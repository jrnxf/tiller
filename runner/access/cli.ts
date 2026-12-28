// The commands of the owner on a machine with no screen (no server spec 5.2
// and 5.3). Each one asks the runner that serves the data folder, over its
// socket, as only that runner can write the store and hold the door.
//
// - `tiller-runner pair [--origin <url>]` makes a pairing for a device. The
//   code goes to the terminal of the owner and nowhere else: no log.
// - `tiller-runner phone on|off|status` turns the door on or off, and says
//   whether its public address reaches this runner.
import {
  doorCheckSchema,
  doorPatchSchema,
  doorSchema,
  doorTailscaleSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  runnerPairingCreateSchema,
  runnerPairingSchema,
} from "@jrnxf/tiller/chat/protocol"
import { renderUnicodeCompact } from "uqr"

import { formatPairingCode } from "../../shared/access/pairing"

const PAIR_USAGE = "Usage: tiller-runner pair [--origin https://<host>]"
const PHONE_USAGE = `Usage: tiller-runner phone on [--origin https://<host>] [--port <port>]
       tiller-runner phone off
       tiller-runner phone status`

const UNKNOWN_ANSWER =
  "The runner gave an answer that this version does not know."

/**
 * The limit ends a wait for a hung runner. A local socket answers fast, but
 * the check of the address waits up to 10s for a server.
 */
const ANSWER_MS = 15_000

/** The JSON answer of the runner, or the sentence that says what failed. */
async function ask(
  socket: string,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<{ value: unknown } | string> {
  let response: Response
  try {
    response = await fetch(`http://runner${path}`, {
      method,
      unix: socket,
      headers: {
        "content-type": "application/json",
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(ANSWER_MS),
    })
  } catch {
    return `No runner answers at ${socket}. Start the runner first.`
  }
  const value: unknown = await response.json().catch(() => null)
  if (response.ok) return { value }
  const { message } = (value ?? {}) as { message?: unknown }
  return typeof message === "string"
    ? message
    : `The runner answered ${response.status}.`
}

type Deps = { socket: string; print?: (line: string) => void }

/** The origin of the arguments, or null when they are wrong. */
function readArgs(args: readonly string[]): { origin?: string } | null {
  if (args.length === 0) return {}
  const [flag, origin] = args
  if (args.length !== 2 || flag !== "--origin" || !origin) return null
  return { origin }
}

export async function runPair(
  args: readonly string[],
  deps: Deps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const body = readArgs(args)
  if (body === null) {
    print(PAIR_USAGE)
    return 2
  }
  // The runner checks it too. This line names the flag.
  if (!runnerPairingCreateSchema.safeParse(body).success) {
    print(
      "The --origin must be an https URL, such as https://tiller.example.com, or http on this computer.",
    )
    return 2
  }
  const answer = await ask(deps.socket, "POST", "/v1/pairings", body)
  if (typeof answer === "string") {
    print(answer)
    return 1
  }
  const pairing = runnerPairingSchema.safeParse(answer.value)
  if (!pairing.success) {
    // No detail: the answer can hold the code.
    print(UNKNOWN_ANSWER)
    return 1
  }
  const { code, link, expiresAt } = pairing.data
  const minutes = Math.max(1, Math.round((expiresAt - Date.now()) / 60_000))
  const lines = [
    `A pairing for one device. It works one time and ends in ${minutes}m.`,
    "",
    `  Code: ${formatPairingCode(code)}`,
  ]
  if (link !== null) {
    lines.push(`  Link: ${link}`, "", renderUnicodeCompact(link, { border: 2 }))
  }
  print(lines.join("\n"))
  return 0
}

/** The body of `PATCH /v1/door`, `status`, or null when the words are wrong. */
function readPhoneArgs(
  args: readonly string[],
): { on: boolean; origin?: string; port?: number } | "status" | null {
  const [word, ...rest] = args
  if (word === "status" && rest.length === 0) return "status"
  if (word === "off" && rest.length === 0) return { on: false }
  if (word !== "on" || rest.length % 2 !== 0) return null
  const body: { on: boolean; origin?: string; port?: number } = { on: true }
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value = ""] = rest.slice(index, index + 2)
    if (flag === "--origin" && body.origin === undefined) body.origin = value
    else if (flag === "--port" && body.port === undefined) {
      body.port = Number(value)
    } else return null
  }
  return body
}

export async function runPhone(
  args: readonly string[],
  deps: Deps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const body = readPhoneArgs(args)
  if (body === null) {
    print(PHONE_USAGE)
    return 2
  }
  // The runner checks it too. This line names the flags.
  if (body !== "status" && !doorPatchSchema.safeParse(body).success) {
    print(
      "The --origin must be an https URL, such as https://tiller.example.com, or http on this computer. The --port must be from 1024 to 65535.",
    )
    return 2
  }
  const answer =
    body === "status"
      ? await ask(deps.socket, "GET", "/v1/door")
      : await ask(deps.socket, "PATCH", "/v1/door", body)
  if (typeof answer === "string") {
    print(answer)
    return 1
  }
  const door = doorSchema.safeParse(answer.value)
  if (!door.success) {
    print(UNKNOWN_ANSWER)
    return 1
  }
  const { on, origin, port, state } = door.data
  if (!on) {
    print("Phone access is off.")
    return 0
  }
  const local = `http://127.0.0.1:${port}`
  if (state !== "on") {
    print(
      state === "port_taken"
        ? `Phone access is on, but another program uses port ${port}. Pick another one with --port.`
        : `Phone access is on, but the runner cannot listen at ${local}. Its log says why.`,
    )
    return 1
  }
  print(`Phone access is on. ${origin} must send its requests to ${local}.`)
  const checked = await ask(deps.socket, "POST", "/v1/door/check")
  const check =
    typeof checked === "string"
      ? null
      : doorCheckSchema.safeParse(checked.value)
  if (!check?.success) {
    print(typeof checked === "string" ? checked : UNKNOWN_ANSWER)
    return 1
  }
  print(check.data.message)
  if (check.data.result === "ok") {
    print("Pair a phone with: tiller-runner pair")
    return 0
  }
  // Tailscale is one way to get the address. Its absence is no error.
  const said = await ask(deps.socket, "GET", "/v1/door/tailscale")
  const tailscale =
    typeof said === "string" ? null : doorTailscaleSchema.safeParse(said.value)
  if (tailscale?.success && tailscale.data.command !== null) {
    print(
      `Tailscale can serve it at ${tailscale.data.origin}. Run: ${tailscale.data.command}`,
    )
  }
  return 0
}
