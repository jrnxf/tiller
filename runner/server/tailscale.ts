// What Tailscale says of this machine (no server spec 5.3), for the Phone
// part of Settings. It only reads: the owner runs the command that serves the
// door, as that command changes a setting of Tailscale and not of the runner.
//
// The two reads are `tailscale status --json` and `tailscale serve status
// --json`. Tailscale says that the format can change, so each field that is
// absent or has another type gives a plain state, never an error. The names
// are those of `ipnstate.Status` and `ipn.ServeConfig` in its source.
import { execFile } from "node:child_process"
import { z } from "zod"

import { findOwnerTool, trustedFile } from "../system/tools"

import type { DoorTailscale } from "@jrnxf/tiller/chat/protocol"

/** The command of the Mac app, for an owner who did not install it on the PATH. */
const MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"

/** Both reads ask a local daemon. */
const READ_MS = 5_000

/** The status holds no peers. A config of the owner is small. */
const MAX_BYTES = 4 * 1024 * 1024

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

/**
 * The JSON that the command prints, which can be `null`, or undefined when it
 * failed. No shell reads the arguments.
 */
function read(file: string, args: readonly string[]): Promise<unknown> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        timeout: READ_MS,
        killSignal: "SIGKILL",
        maxBuffer: MAX_BYTES,
        // The program of the Mac app then acts as the command, not the app.
        env: { ...process.env, TAILSCALE_BE_CLI: "1" },
      },
      (error, stdout) => {
        if (error !== null) return resolve(undefined)
        try {
          resolve(JSON.parse(stdout))
        } catch {
          resolve(undefined)
        }
      },
    )
  })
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

/** What Tailscale does for the door. */
export async function readTailscale(
  { port, origin, oldPorts }: TailscaleDoor,
  find: () => TailscaleCommand | null = findTailscale,
): Promise<DoorTailscale> {
  const command = find()
  if (command === null) return plain("missing")
  const status = statusSchema.safeParse(
    await read(command.file, ["status", "--json", "--peers=false"]),
  )
  if (!status.success) return plain("failed")
  const { BackendState, Self, CertDomains } = status.data
  if (BackendState === "NeedsLogin" || BackendState === "NeedsMachineAuth") {
    return plain("signed_out")
  }
  if (BackendState !== "Running") return plain("stopped")
  const name = Self?.DNSName.replace(/\.$/, "") ?? ""
  if (name === "") return plain("failed")
  if (!CertDomains?.includes(name)) return plain("no_certificates")

  const served = await read(command.file, ["serve", "status", "--json"])
  // `null`: nothing was ever served.
  const config = serveConfigSchema.safeParse(served === null ? {} : served)
  // With no config, a command could replace what the owner serves already.
  if (!config.success) return plain("failed")
  const parts = [config.data, ...Object.values(config.data.Foreground ?? {})]
  const originOf = (https: number) => new URL(`https://${name}:${https}`).origin
  /** The HTTPS ports whose rule sends its requests to `target`. */
  const portsTo = (from: typeof parts, target: number) =>
    from.flatMap(({ TCP, Web }) =>
      Object.entries(Web ?? {}).flatMap(([host, web]) => {
        const https = host.slice(host.lastIndexOf(":") + 1)
        return host === `${name}:${https}` &&
          TCP?.[https]?.HTTPS === true &&
          isDoor(web.Handlers?.["/"]?.Proxy, target)
          ? [Number(https)]
          : []
      }),
    )
  const serving = portsTo(parts, port)[0]
  if (serving !== undefined) {
    return { state: "serving", origin: originOf(serving), command: null }
  }
  // After a change of the local port, the rule of the stored origin still
  // points at the old one. The command replaces that rule, so the paired
  // devices keep their address. A `serve` in a terminal cannot be replaced.
  const stale = oldPorts
    .flatMap((old) => portsTo([config.data], old))
    .find((https) => originOf(https) === origin)
  const free =
    stale ??
    PORTS.find((https) =>
      parts.every(({ TCP }) => TCP?.[String(https)] === undefined),
    )
  if (free === undefined) return plain("failed")
  const flag = free === 443 ? "" : ` --https=${free}`
  // On Linux only root changes the config, unless the owner gave it away.
  const sudo = process.platform === "linux" ? "sudo " : ""
  return {
    state: "ready",
    origin: originOf(free),
    command: `${sudo}${command.typed} serve --bg${flag} ${port}`,
  }
}
