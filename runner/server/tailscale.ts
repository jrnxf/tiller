// Tailscale as the HTTPS front of the door (no server spec 5.3), for the Phone
// part of Settings and for `tiller-runner phone on`. It reads what Tailscale
// does now. When the owner asks for it, it also makes the one rule of
// Tailscale Serve that sends the requests of a device to the door, and removes
// that rule.
//
// Tailscale can serve other things of the owner on the same machine. So a rule
// that is not of the door stays as it is:
//
// - A new rule goes on an HTTPS port with no rule, where no server answers. The
//   one exception is a rule of the door itself, which still names a port that
//   the door had before.
// - The runner removes a rule only after a new read that shows that it still
//   leads to the door, and only its path `/`.
// - The exit code of the command proves nothing. Only a new read does.
//
// The two reads are `tailscale status --json` and `tailscale serve status
// --json`. Tailscale says that the format can change, so each field that is
// absent or has another type gives a plain state, never an error. The names
// are those of `ipnstate.Status` and `ipn.ServeConfig` in its source.
import { z } from "zod"

import { outputOf, type Output } from "../system/output"
import { findOwnerTool, trustedFile } from "../system/tools"

import type { DoorServe, DoorTailscale } from "@jrnxf/tiller/chat/protocol"

/** The command of the Mac app, for an owner who did not install it on the PATH. */
const MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"

/** Both reads ask a local daemon. */
const READ_MS = 5_000

/**
 * The limit of a change. When Serve is off in the network, the command prints
 * a link and then waits for the owner with no end, so the link ends it too.
 */
const SERVE_MS = 10_000

/** The status holds no peers. A config of the owner is small. */
const MAX_JSON = 4 * 1024 * 1024

/** What a change of the config says: some lines. */
const MAX_WORDS = 16_384

/** The HTTPS ports to try: the default one, then some that are often free. */
const PORTS = [443, ...Array.from({ length: 20 }, (_, index) => 8443 + index)]

const statusSchema = z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string() }).nullish(),
  CertDomains: z.array(z.string()).nullish(),
})

const serveSchema = z.object({
  TCP: z
    .record(z.string(), z.object({ HTTPS: z.boolean().nullish() }))
    .nullish(),
  Web: z
    .record(
      z.string(),
      z.object({
        Handlers: z
          .record(z.string(), z.object({ Proxy: z.string().nullish() }))
          .nullish(),
      }),
    )
    .nullish(),
})
const serveConfigSchema = serveSchema.extend({
  /** The configs of `tailscale serve` commands that run in a terminal. */
  Foreground: z.record(z.string(), serveSchema).nullish(),
})

/** The file to run, and what the owner types for it. */
export type TailscaleCommand = { file: string; typed: string }

function findTailscale(): TailscaleCommand | null {
  const file = findOwnerTool("tailscale")
  if (file !== null) return { file, typed: "tailscale" }
  const app = process.platform === "darwin" ? trustedFile(MAC_APP) : null
  return app === null ? null : { file: app, typed: MAC_APP }
}

function run(
  file: string,
  args: readonly string[],
  limits: { limitMs: number; max: number; stderr?: boolean; until?: RegExp },
): Promise<Output | null> {
  return outputOf(file, args, {
    ...limits,
    // The program of the Mac app then acts as the command, not the app.
    env: { ...process.env, TAILSCALE_BE_CLI: "1" },
  }).catch(() => null)
}

/** The JSON that a read prints, which can be `null`, or undefined. */
async function read(file: string, args: readonly string[]): Promise<unknown> {
  const said = await run(file, args, { limitMs: READ_MS, max: MAX_JSON })
  if (said === null || said.code !== 0) return undefined
  try {
    return JSON.parse(said.text)
  } catch {
    return undefined
  }
}

/** True for a proxy target that is the door: this port of this machine. */
function isDoor(target: string | null | undefined, port: number): boolean {
  if (target === null || target === undefined || !URL.canParse(target)) {
    return false
  }
  const url = new URL(target)
  return (
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    url.port === String(port) &&
    url.pathname === "/"
  )
}

const plain = (state: DoorTailscale["state"]): DoorTailscale => ({
  state,
  origin: null,
  command: null,
})

/** The settings of the door that this reads. */
export type TailscaleDoor = {
  port: number
  /** The public origin, which the paired devices open. */
  origin: string | null
  /** The ports that the door had before. */
  oldPorts: readonly number[]
}

export type FindTailscale = () => TailscaleCommand | null

/** A rule that sends the requests for `/` at one HTTPS port to the door. */
type Rule = {
  https: number
  origin: string
  /** A `tailscale serve` that runs in a terminal holds it. */
  foreground: boolean
  /** Another name of this machine has rules at the same HTTPS port. */
  shared: boolean
}

type Look = {
  view: DoorTailscale
  /** The rule of the door, in `serving`. */
  rule: Rule | null
  /**
   * The command, and the HTTPS port for the rule, in `ready`. `stale`: the port
   * has a rule of the door, which names a port that the door had before.
   */
  next: { command: TailscaleCommand; https: number; stale: boolean } | null
}

const nothing = (state: DoorTailscale["state"]): Look => ({
  view: plain(state),
  rule: null,
  next: null,
})

/** The command for the terminal of the owner. No shell of the runner reads it. */
const typedCommand = (
  { typed }: TailscaleCommand,
  args: readonly string[],
  root: boolean,
) => [...(root ? ["sudo"] : []), typed, ...args].join(" ")

const onArgs = (https: number, port: number) => [
  "serve",
  "--bg",
  ...(https === 443 ? [] : [`--https=${https}`]),
  String(port),
]

/** With no `--set-path`, the command removes each path of the HTTPS port. */
const offArgs = (https: number) => [
  "serve",
  `--https=${https}`,
  "--set-path=/",
  "off",
]

async function look(
  { port, origin, oldPorts }: TailscaleDoor,
  command: TailscaleCommand | null,
  /** The HTTPS ports where a server answers that Tailscale does not know. */
  taken: readonly number[] = [],
): Promise<Look> {
  if (command === null) return nothing("missing")
  const status = statusSchema.safeParse(
    await read(command.file, ["status", "--json", "--peers=false"]),
  )
  if (!status.success) return nothing("failed")
  const { BackendState, Self, CertDomains } = status.data
  if (BackendState === "NeedsLogin" || BackendState === "NeedsMachineAuth") {
    return nothing("signed_out")
  }
  if (BackendState !== "Running") return nothing("stopped")
  const name = Self?.DNSName.replace(/\.$/, "") ?? ""
  if (name === "") return nothing("failed")
  if (!CertDomains?.includes(name)) return nothing("no_certificates")

  const served = await read(command.file, ["serve", "status", "--json"])
  // `null`: nothing was ever served.
  const config = serveConfigSchema.safeParse(served === null ? {} : served)
  // With no config, a command could replace what the owner serves already.
  if (!config.success) return nothing("failed")
  const foreground = Object.values(config.data.Foreground ?? {})
  const parts = [config.data, ...foreground]
  const originOf = (https: number) => new URL(`https://${name}:${https}`).origin
  /** The rules that send their requests to `target`. */
  const rulesTo = (target: number): Rule[] =>
    parts.flatMap(({ TCP, Web }, index) =>
      Object.entries(Web ?? {}).flatMap(([host, web]) => {
        const https = host.slice(host.lastIndexOf(":") + 1)
        return host === `${name}:${https}` &&
          TCP?.[https]?.HTTPS === true &&
          isDoor(web.Handlers?.["/"]?.Proxy, target)
          ? [
              {
                https: Number(https),
                origin: originOf(Number(https)),
                foreground: index > 0,
                shared: Object.keys(Web ?? {}).some(
                  (other) => other !== host && other.endsWith(`:${https}`),
                ),
              },
            ]
          : []
      }),
    )
  const serving = rulesTo(port)
  const rule = serving.find((each) => each.origin === origin) ?? serving[0]
  if (rule !== undefined) {
    return {
      view: { state: "serving", origin: rule.origin, command: null },
      rule,
      next: null,
    }
  }
  // After a change of the local port, the rule of the stored origin still
  // points at the old one. The command replaces that rule, so the paired
  // devices keep their address. A `serve` in a terminal cannot be replaced.
  const stale = oldPorts
    .flatMap(rulesTo)
    .find((each) => !each.foreground && each.origin === origin)
  // The port of the stored address comes first, so that address works again.
  const stored = PORTS.filter((https) => originOf(https) === origin)
  const free =
    stale?.https ??
    [...stored, ...PORTS].find(
      (https) =>
        !taken.includes(https) &&
        parts.every(({ TCP }) => TCP?.[String(https)] === undefined),
    )
  if (free === undefined) return nothing("no_port")
  // On Linux only root changes the config, unless the owner gave it away.
  const root = process.platform === "linux"
  return {
    view: {
      state: "ready",
      origin: originOf(free),
      command: typedCommand(command, onArgs(free, port), root),
    },
    rule: null,
    next: { command, https: free, stale: stale !== undefined },
  }
}

/** What Tailscale does for the door. */
export async function readTailscale(
  door: TailscaleDoor,
  find: FindTailscale = findTailscale,
): Promise<DoorTailscale> {
  return (await look(door, find())).view
}

type Problem = NonNullable<DoorServe["problem"]>

/** A problem in words, with no link and no command unless `more` has one. */
export const because = (
  message: string,
  more: Partial<Problem> = {},
): Problem => ({
  message,
  link: null,
  command: null,
  ...more,
})

/** Why Tailscale can serve nothing now. */
function stateProblem(state: DoorTailscale["state"]): Problem | null {
  switch (state) {
    case "missing":
      return because("This machine has no Tailscale.")
    case "failed":
      return because(
        "Tailscale is installed, and its command gave no usable answer.",
      )
    case "signed_out":
      return because("Tailscale is signed out on this machine. Sign in first.")
    case "stopped":
      return because(
        "Tailscale is not connected on this machine. Connect it first.",
      )
    case "no_certificates":
      return because(
        "Your Tailscale network has no HTTPS certificates. Turn them on in the DNS page of its admin console.",
        { link: "https://login.tailscale.com/admin/dns" },
      )
    case "no_port":
      return because(
        "Tailscale serves something else at each HTTPS port that tiller tries. Remove one of those rules first.",
      )
    case "ready":
    case "serving":
      return null
  }
}

/**
 * The page that turns Serve on in a network, as the command prints it. The
 * space after it shows that the whole link is there.
 */
const ENABLE_LINK = /(https:\/\/login\.tailscale\.com\/[\w./?=&%-]+)\s/

/** Why the config is as it was, from the words of the command. */
function refusal(
  said: Output | null,
  command: TailscaleCommand,
  args: readonly string[],
): Problem {
  if (said === null) return because("The Tailscale command did not start.")
  if (/access denied/i.test(said.text)) {
    return because(
      "Tailscale lets only an administrator change this. Run the command in a terminal, then try again.",
      { command: typedCommand(command, args, true) },
    )
  }
  const link = said.text.match(ENABLE_LINK)?.[1]
  if (link !== undefined) {
    return because(
      "Tailscale Serve is off in your network. Turn it on in Tailscale, then try again.",
      { link },
    )
  }
  if (said.late) {
    return because(
      `Tailscale did not finish in ${SERVE_MS / 1000}s. Try again.`,
    )
  }
  const line = said.text
    .split("\n")
    .map((each) => each.replace(/^error: /i, "").trim())
    // After an update, the first line can say that the daemon is older.
    .find((each) => each !== "" && !each.startsWith("Warning: "))
  return because(
    line === undefined
      ? "Tailscale did not change its rule, and gave no reason."
      : `Tailscale did not change its rule: ${line.slice(0, 200)}`,
  )
}

const change = (command: TailscaleCommand, args: readonly string[]) =>
  run(command.file, args, {
    limitMs: SERVE_MS,
    max: MAX_WORDS,
    stderr: true,
    until: ENABLE_LINK,
  })

/**
 * Makes the rule that sends the requests of a device to the door. With no
 * problem, a read after the command showed the rule.
 */
export async function startServing(
  door: TailscaleDoor,
  /** Whether a server answers at an address. */
  answers: (origin: string) => Promise<boolean>,
  find: FindTailscale = findTailscale,
): Promise<{ tailscale: DoorTailscale; problem: Problem | null }> {
  const command = find()
  /** The address of a free port, once nothing answered there. */
  let quiet: string | null = null
  const taken: number[] = []
  for (;;) {
    const { view, next } = await look(door, command, taken)
    if (next === null) {
      return { tailscale: view, problem: stateProblem(view.state) }
    }
    const { origin } = view
    // The owner can have a server of their own under the name of Tailscale. A
    // rule would take its port, and Tailscale does not know of it.
    if (!next.stale && origin !== null && origin !== quiet) {
      if (!(await answers(origin))) {
        // The answer can take some seconds, and another service can take the
        // port meanwhile. So the change comes right after a new read.
        quiet = origin
        continue
      }
      if (origin === door.origin) {
        return {
          tailscale: view,
          problem: because(
            `Another server answers at ${origin} already, so Tailscale did not take its place.`,
          ),
        }
      }
      taken.push(next.https)
      continue
    }
    const args = onArgs(next.https, door.port)
    const said = await change(next.command, args)
    const after = (await look(door, command, taken)).view
    return {
      tailscale: after,
      problem:
        after.state === "serving"
          ? null
          : (stateProblem(after.state) ?? refusal(said, next.command, args)),
    }
  }
}

/** More rules than an owner makes for one door. */
const MAX_RULES = 8

/**
 * Removes each rule that leads to the door, and no other one. `removed` has
 * the addresses that a read after the command no longer showed.
 */
export async function stopServing(
  door: TailscaleDoor,
  find: FindTailscale = findTailscale,
): Promise<{
  tailscale: DoorTailscale
  problem: Problem | null
  removed: string[]
}> {
  const command = find()
  const removed: string[] = []
  let { view, rule } = await look(door, command)
  for (let turn = 0; turn < MAX_RULES; turn += 1) {
    if (command === null || rule === null) break
    const { https, origin, foreground, shared } = rule
    const stays = (problem: Problem) => ({ tailscale: view, problem, removed })
    if (foreground) {
      return stays(
        because(
          "A `tailscale serve` that runs in a terminal holds this rule. Stop it there.",
        ),
      )
    }
    // The command takes the whole port away with the last path of a name, also
    // from the other names (`RemoveWebHandler` in the source of Tailscale).
    if (shared) {
      return stays(
        because(
          `Tailscale serves something else at port ${https} too, and the change would stop it. Remove the rule by hand.`,
        ),
      )
    }
    const args = offArgs(https)
    const said = await change(command, args)
    ;({ view, rule } = await look(door, command))
    if (view.state !== "ready" && view.state !== "serving") break
    if (rule?.origin === origin) return stays(refusal(said, command, args))
    removed.push(origin)
  }
  return {
    tailscale: view,
    // With no Tailscale, no rule is left to remove.
    problem: view.state === "missing" ? null : stateProblem(view.state),
    removed,
  }
}
