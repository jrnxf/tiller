// The commands of the owner on a machine with no screen (no server spec 5.2
// and 5.3). Each one asks the runner that serves the data folder, over its
// socket, as only that runner can write the store and hold the door.
//
// - `tiller-runner pair [--origin <url>]` makes a pairing for a device. The
//   code goes to the terminal of the owner and nowhere else: no log.
// - `tiller-runner phone on|off|status` turns the door on or off, and says
//   whether its public address reaches this runner. `phone on` with no address
//   lets Tailscale give one: the runner makes the rule of Tailscale Serve. It
//   makes the rule again when the stored address lost it. An address that the
//   owner gave before stays.
// - `tiller-runner device list|remove <id>` lists the paired devices, and ends
//   the access of one. The socket never gives a credential, so none can show.
// - `tiller-runner home …` names the one other machine whose page may read this
//   one, and `tiller-runner machine …` names the machines that the page of this
//   one may read (no server spec 5.7). The Mac app does both for a machine that
//   it adds, with `home --json`.
// - `tiller-runner apple-key …` gives the runner the push key of Apple for the
//   phone app (phone app spec 5.5). Settings of the Mac app does it for the
//   Mac only. The key comes on stdin, because arguments show in the list of
//   processes, and no line goes out with it.
import {
  appleKeyPutSchema,
  appleKeyStateSchema,
  appleKeyTestSchema,
  type Door,
  type DoorMachines,
  doorCheckSchema,
  doorMachinePutSchema,
  doorMachinesSchema,
  doorPatchSchema,
  doorSchema,
  doorServeSchema,
  doorTailscaleSchema,
  homePatchSchema,
  homeSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  runnerDeviceListSchema,
  type RunnerDeviceRow,
  runnerPairingCreateSchema,
  runnerPairingSchema,
} from "@jrnxf/tiller/chat/protocol"
import { renderUnicodeCompact } from "uqr"

import { formatPairingCode } from "../../shared/access/pairing"

const PAIR_USAGE = "Usage: tiller-runner pair [--origin https://<host>]"
const PHONE_USAGE = `Usage: tiller-runner phone on [--origin https://<host>] [--port <port>]
       tiller-runner phone off
       tiller-runner phone status`

const DEVICE_USAGE = `Usage: tiller-runner device list
       tiller-runner device remove <id>`

const HOME_USAGE = `Usage: tiller-runner home https://<host>
       tiller-runner home off
       tiller-runner home status`
const MACHINE_USAGE = `Usage: tiller-runner machine add https://<host>
       tiller-runner machine remove https://<host>
       tiller-runner machine list`
const APPLE_KEY_USAGE = `Usage: tiller-runner apple-key add <key id> <team id> < AuthKey.p8
       tiller-runner apple-key test
       tiller-runner apple-key remove
       tiller-runner apple-key status`
const ORIGIN_SHAPE =
  "The address must be an https URL with a plain host name, such as https://build.example.com, or http on this computer."

const UNKNOWN_ANSWER =
  "The runner gave an answer that this version does not know."

/**
 * The limit ends a wait for a hung runner. A local socket answers fast, but
 * the check of the address waits up to 10s for a server.
 */
const ANSWER_MS = 15_000
/** The runner waits up to 15s for Apple, and sends the alerts one by one. */
const APPLE_TEST_MS = 60_000

/**
 * The runner reads Tailscale, asks the address, reads again, changes the rule
 * and reads it. Each step has a limit, and 50s is their sum.
 */
const SERVE_ANSWER_MS = 60_000

/** The JSON answer of the runner, or the sentence that says what failed. */
async function ask(
  socket: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  answerMs = ANSWER_MS,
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
      signal: AbortSignal.timeout(answerMs),
    })
  } catch (error) {
    return error instanceof Error && error.name === "TimeoutError"
      ? `The runner did not answer in ${answerMs / 1000}s. Try again.`
      : `No runner answers at ${socket}. Start the runner first.`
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

/** Turns the access on at the address of Tailscale, or prints why it cannot. */
async function phoneOnTailscale(
  port: number | undefined,
  socket: string,
  print: (line: string) => void,
): Promise<Door | null> {
  if (port !== undefined) {
    const moved = await ask(socket, "PATCH", "/v1/door", { port })
    if (typeof moved === "string") {
      print(moved)
      return null
    }
  }
  const answer = await ask(
    socket,
    "POST",
    "/v1/door/tailscale",
    { on: true },
    SERVE_ANSWER_MS,
  )
  const served =
    typeof answer === "string" ? null : doorServeSchema.safeParse(answer.value)
  if (!served?.success) {
    print(typeof answer === "string" ? answer : UNKNOWN_ANSWER)
    return null
  }
  const { door, tailscale, problem } = served.data
  if (problem === null) {
    print(`Tailscale serves this runner at ${tailscale.origin}.`)
    return door
  }
  print(
    [
      problem.message,
      ...(problem.link === null ? [] : [`  Link: ${problem.link}`]),
      ...(problem.command === null ? [] : [`  Run: ${problem.command}`]),
      "To use an address of your own: tiller-runner phone on --origin https://<host>",
    ].join("\n"),
  )
  return null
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
  const readDoor = async (method: "GET" | "PATCH"): Promise<Door | null> => {
    const answer = await ask(
      deps.socket,
      method,
      "/v1/door",
      method === "GET" ? undefined : body,
    )
    const door =
      typeof answer === "string" ? null : doorSchema.safeParse(answer.value)
    if (door?.success) return door.data
    print(typeof answer === "string" ? answer : UNKNOWN_ANSWER)
    return null
  }
  let door: Door | null
  if (body === "status") door = await readDoor("GET")
  else if (body.on && body.origin === undefined) {
    const now = await readDoor("GET")
    if (now === null) return 1
    door =
      now.origin === null
        ? await phoneOnTailscale(body.port, deps.socket, print)
        : await readDoor("PATCH")
  } else door = await readDoor("PATCH")
  if (door === null) return 1
  const { on, origin, port, state } = door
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
  if (!tailscale?.success) return 0
  const { data } = tailscale
  const turnsOn =
    body !== "status" && body.on === true && body.origin === undefined
  if (turnsOn && data.state === "ready" && data.origin === origin) {
    // The stored address is the one of Tailscale, and its rule is gone.
    const served = await phoneOnTailscale(undefined, deps.socket, print)
    return served === null ? 1 : runPhone(["status"], deps)
  }
  if (data.command !== null) {
    print(`Tailscale can serve it at ${data.origin}. Run: ${data.command}`)
  } else if (data.state === "serving" && data.origin === origin) {
    print(
      "Tailscale gets the certificate of an address at its first use. Check again with: tiller-runner phone status",
    )
  }
  return 0
}

/** The length of the id that `device list` prints, and the least to remove. */
const SHORT_ID = 8

const SEE_DEVICES = "See the ids with: tiller-runner device list"

/**
 * An age in one unit, as the app shows it. The `shortAge` of the app lives in
 * the browser half of the chat code, which the runner does not load.
 */
function shortAge(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000))
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86_400)}d`
}

function deviceLine(device: RunnerDeviceRow, now: number): string {
  const ago = (at: number) => `${shortAge(now - at)} ago`
  const seen =
    device.lastUsedAt === null
      ? "never seen"
      : `last seen ${ago(device.lastUsedAt)}`
  return [
    device.id.slice(0, SHORT_ID),
    device.name,
    `paired ${ago(device.createdAt)}`,
    device.expired ? `${seen}, access ended` : seen,
  ].join("  ")
}

export async function runDevice(
  args: readonly string[],
  deps: Deps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const [word, value = ""] = args
  const known =
    word === "list"
      ? args.length === 1
      : word === "remove" && args.length === 2 && value !== ""
  if (!known) {
    print(DEVICE_USAGE)
    return 2
  }
  const answer = await ask(deps.socket, "GET", "/v1/devices")
  const list =
    typeof answer === "string"
      ? null
      : runnerDeviceListSchema.safeParse(answer.value)
  if (!list?.success) {
    print(typeof answer === "string" ? answer : UNKNOWN_ANSWER)
    return 1
  }
  const { devices } = list.data
  if (word === "list") {
    const now = Date.now()
    print(
      devices.length === 0
        ? "No device is paired. Pair one with: tiller-runner pair"
        : [
            "The paired devices:",
            ...devices.map((device) => deviceLine(device, now)),
          ].join("\n  "),
    )
    return 0
  }
  if (value.length < SHORT_ID) {
    print(`The id needs at least ${SHORT_ID} characters. ${SEE_DEVICES}`)
    return 2
  }
  const [device, second] = devices.filter(({ id }) =>
    id.startsWith(value.toLowerCase()),
  )
  if (device === undefined) {
    print(`No device has the id ${value}. ${SEE_DEVICES}`)
    return 1
  }
  if (second !== undefined) {
    print(
      `More than one device has an id that starts with ${value}: ${device.id} and ${second.id}. Give the whole id.`,
    )
    return 1
  }
  const removed = await ask(deps.socket, "DELETE", `/v1/devices/${device.id}`)
  if (typeof removed === "string") {
    print(removed)
    return 1
  }
  print(`Removed ${device.name}. Its access ended.`)
  return 0
}

const failed = (error: string) => ({ ok: false, error })

/**
 * `home --json`: the body of `PUT /v1/home` comes on stdin, because it holds
 * the private push key, and arguments show in the list of processes. One JSON
 * line goes out, with no key: `{ ok: true, home, door, push }`, or
 * `{ ok: false, error }`.
 */
async function homeJson(
  deps: Deps,
  read: () => Promise<string>,
): Promise<Record<string, unknown>> {
  let given: unknown
  try {
    given = JSON.parse(await read())
  } catch {
    // Not the error: it can quote the input.
    return failed("The input is not JSON.")
  }
  const body = homePatchSchema.safeParse(given)
  if (!body.success) return failed("The input is not { home?, push?, leave? }.")
  const answer = await ask(deps.socket, "PUT", "/v1/home", body.data)
  if (typeof answer === "string") return failed(answer)
  const home = homeSchema.safeParse(answer.value)
  return home.success ? { ok: true, ...home.data } : failed(UNKNOWN_ANSWER)
}

export async function runHome(
  args: readonly string[],
  deps: Deps & { read?: () => Promise<string> },
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const [word] = args
  if (word === undefined || args.length !== 1) {
    print(HOME_USAGE)
    return 2
  }
  if (word === "--json") {
    const line = await homeJson(deps, deps.read ?? (() => Bun.stdin.text()))
    print(JSON.stringify(line))
    return line.ok === true ? 0 : 1
  }
  const body = homePatchSchema.safeParse({ home: word === "off" ? null : word })
  if (word !== "status" && !body.success) {
    print(ORIGIN_SHAPE)
    return 2
  }
  const answer =
    word === "status"
      ? await ask(deps.socket, "GET", "/v1/home")
      : await ask(deps.socket, "PUT", "/v1/home", body.data)
  const home =
    typeof answer === "string" ? null : homeSchema.safeParse(answer.value)
  if (!home?.success) {
    print(typeof answer === "string" ? answer : UNKNOWN_ANSWER)
    return 1
  }
  print(
    home.data.home === null
      ? "No page of another machine may read this one."
      : `The page of ${home.data.home} may read this machine, after a pairing.`,
  )
  return 0
}

export async function runMachine(
  args: readonly string[],
  deps: Deps,
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const [word, value] = args
  const known =
    word === "list"
      ? args.length === 1
      : (word === "add" || word === "remove") && args.length === 2
  if (!known) {
    print(MACHINE_USAGE)
    return 2
  }
  const list = async (put?: unknown): Promise<DoorMachines | string> => {
    const answer =
      put === undefined
        ? await ask(deps.socket, "GET", "/v1/door/machines")
        : await ask(deps.socket, "PUT", "/v1/door/machines", put)
    if (typeof answer === "string") return answer
    const read = doorMachinesSchema.safeParse(answer.value)
    return read.success ? read.data : UNKNOWN_ANSWER
  }
  let now = await list()
  if (word !== "list") {
    const put = doorMachinePutSchema.safeParse({ key: value, origin: value })
    if (!put.success || put.data.origin === null) {
      print(ORIGIN_SHAPE)
      return 2
    }
    const { origin } = put.data
    if (word === "add") now = await list({ key: origin, origin })
    else if (typeof now !== "string") {
      // The Mac app can have added the same machine under a key of its own.
      for (const { key } of now.machines.filter((m) => m.origin === origin)) {
        now = await list({ key, origin: null })
      }
    }
  }
  if (typeof now === "string") {
    print(now)
    return 1
  }
  const origins = [...new Set(now.machines.map(({ origin }) => origin))]
  print(
    origins.length === 0
      ? "The page of this machine reads no other machine."
      : ["The page of this machine may read:", ...origins].join("\n  "),
  )
  return 0
}

const APPLE_KEY = "/v1/push/apple-key"
const NO_APPLE_KEY = "This machine has no push key of Apple."

/** The text on stdin, or "" at a terminal, which would show a pasted key. */
async function readKey(): Promise<string> {
  return process.stdin.isTTY ? "" : Bun.stdin.text()
}

export async function runAppleKey(
  args: readonly string[],
  deps: Deps & { read?: () => Promise<string> },
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const [word, keyId, teamId] = args
  const known =
    word === "add"
      ? args.length === 3
      : (word === "test" || word === "remove" || word === "status") &&
        args.length === 1
  if (!known) {
    print(APPLE_KEY_USAGE)
    return 2
  }
  if (word === "test") {
    const answer = await ask(
      deps.socket,
      "POST",
      `${APPLE_KEY}/test`,
      undefined,
      APPLE_TEST_MS,
    )
    const test =
      typeof answer === "string"
        ? null
        : appleKeyTestSchema.safeParse(answer.value)
    if (!test?.success) {
      print(typeof answer === "string" ? answer : UNKNOWN_ANSWER)
      return 1
    }
    const { sent, problem, state } = test.data
    if (problem !== null) print(`The alert did not go out: ${problem}`)
    else if (state.keyId === null) print(NO_APPLE_KEY)
    else if (sent === 0) print("No phone gets alerts from this machine yet.")
    else print(`Sent to ${sent === 1 ? "1 phone" : `${sent} phones`}.`)
    return problem === null && sent > 0 ? 0 : 1
  }
  let body: unknown
  if (word === "add") {
    const key = (await (deps.read ?? readKey)()).trim()
    const put = appleKeyPutSchema.safeParse({ key, keyId, teamId })
    if (!put.success) {
      // Not the error: it can quote the input.
      print(
        `Each id has 10 capital letters and digits, and the .p8 file comes on stdin.\n${APPLE_KEY_USAGE}`,
      )
      return 2
    }
    body = put.data
  }
  const method = word === "add" ? "PUT" : word === "remove" ? "DELETE" : "GET"
  const answer = await ask(deps.socket, method, APPLE_KEY, body)
  const state =
    typeof answer === "string"
      ? null
      : appleKeyStateSchema.safeParse(answer.value)
  if (!state?.success) {
    print(typeof answer === "string" ? answer : UNKNOWN_ANSWER)
    return 1
  }
  const { keyId: id, fault } = state.data
  if (id === null) print(NO_APPLE_KEY)
  else if (fault === null) print(`The push key ${id} is on this machine.`)
  else print(`Apple refused the push key ${id}: ${fault}.`)
  return fault === null ? 0 : 1
}
