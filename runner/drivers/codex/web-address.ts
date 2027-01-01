// Which MCP server at a web address a lasting answer of its tool can hold for
// (more drivers spec, issue 07). Another program can answer behind an address
// with no word from Codex. So the answer trusts the certificate: only the
// owner of the name can have one. That holds for `https` on another machine.
// On this machine, the agent can take the address over, or read the key of
// the certificate. Each thing that this file cannot tell counts as a no.
import { createSocket } from "node:dgram"
import { lookup } from "node:dns/promises"
import { accessSync, constants, realpathSync, statSync } from "node:fs"
import { BlockList, isIP } from "node:net"
import { hostname, networkInterfaces } from "node:os"
import { isAbsolute, join } from "node:path"

import { at } from "./owner-limits"
import { readRegular } from "./read-regular"

/**
 * The variables that send a call through a proxy or name other root
 * certificates. Codex reads each one (measured on Codex CLI 0.172.0), and a
 * proxy can hold the key of such a root.
 */
const REROUTES =
  /^(?:(?:https|all)_proxy|(?:nix_)?ssl_cert_(?:file|dir)|codex_ca_certificate)$/i

/** The same names in the text of a file of variables. */
const REROUTES_TEXT = /(?:https|all)_proxy|ssl_cert_(?:file|dir)/i

/**
 * The variables that name a file of root certificates in place of the one of
 * the system. The Nix build of Codex reads the second one too.
 */
const ROOTS_FILES = new Set(["SSL_CERT_FILE", "NIX_SSL_CERT_FILE"])

/** A line of `.env` that gives such a variable a plain path. */
const ROOTS_LINE =
  /^[ \t]*(?:export[ \t]+)?(?:NIX_)?SSL_CERT_FILE=(["']?)(\/[\w./+@-]*)\1[ \t]*\r?$/gm

/** The places of the root certificates of a system. */
export const SYSTEM_ROOTS = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/ssl/ca-bundle.pem",
  "/etc/ssl/certs/ca-bundle.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/cert.pem",
]

const realOf = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/**
 * True when `path` leads to the root certificates of the system, or to a file
 * of the Nix store: the profile script of Nix names one of these for each
 * user. The agent runs as the user of the runner, so that user must not own
 * the file and must not be able to write it.
 */
function isSystemRoots(path: string): boolean {
  const real = isAbsolute(path) ? realOf(path) : null
  if (real === null) return false
  const isKnown =
    real.startsWith("/nix/store/") ||
    SYSTEM_ROOTS.some((one) => realOf(one) === real)
  if (!isKnown) return false
  try {
    const file = statSync(real)
    if (!file.isFile() || file.uid === process.getuid?.()) return false
    accessSync(real, constants.W_OK)
    return false
  } catch (error) {
    const { code = "" } = error as NodeJS.ErrnoException
    return ["EACCES", "EROFS"].includes(code)
  }
}

/**
 * True when Codex calls a web address with no proxy, and with the root
 * certificates of the system only, for its environment `env`. Codex adds the
 * variables of `.env` in `home`, its folder, to its own. It reads a file of
 * certificates again for each new connection, and a link can move, so the
 * answer holds for now only. No value leaves this function.
 */
export function callsPlainly(env: NodeJS.ProcessEnv, home: string): boolean {
  for (const [name, value] of Object.entries(env)) {
    if (!value || !REROUTES.test(name)) continue
    if (!ROOTS_FILES.has(name) || !isSystemRoots(value)) return false
  }
  try {
    // Codex does not read a file that is not a regular one. A writer can still
    // put one in its place before Codex starts.
    const text = readRegular(join(home, ".env"))
    if (text === null) return false
    const rest = text.replace(ROOTS_LINE, (line, _, path: string) =>
      isSystemRoots(path) ? "" : line,
    )
    return !REROUTES_TEXT.test(rest)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
  }
}

/** What a folder can set for a server of the owner: it says nothing of whom. */
const MODE_KEYS = new Set([
  "default_tools_approval_mode",
  "disabled_tools",
  "enabled",
  "enabled_tools",
  "tools",
])

/**
 * The `https` address of each server that a lasting answer can hold for, by
 * the name of the server. `owner` and `folder` are the `mcp_servers` tables
 * that Codex loads. A server of the owner whose address, account or headers
 * the folder changes is not the one that the owner knows by that name. Nor is
 * a server of the folder with a name of `plugins`, the servers of the plugins
 * of the owner (`pluginServers`). With null, no name of the folder is sure. A
 * program that gives the headers can change at each call who calls, and one
 * of another environment calls from another machine.
 */
export function httpsServers(
  owner: unknown,
  folder: unknown,
  plugins: ReadonlySet<string> | null,
): Map<string, string> {
  const names = new Set(
    [owner, folder].flatMap((one) => Object.keys(one ?? {})),
  )
  return new Map(
    [...names].flatMap((name): [string, string][] => {
      const [mine, theirs] = [at(owner, name), at(folder, name)]
      const isChanged =
        mine === undefined
          ? (plugins?.has(name) ?? true)
          : Object.keys(theirs ?? {}).some((key) => !MODE_KEYS.has(key))
      const server = mine ?? theirs
      const url = at(server, "url")
      const held =
        !isChanged &&
        typeof url === "string" &&
        hostOf(url) !== null &&
        (at(server, "http_headers_helper") ?? null) === null &&
        (at(server, "environment_id") ?? "local") === "local"
      return held ? [[name, url]] : []
    }),
  )
}

/** The host of an `https` address, with no brackets and no last dot, or null. */
function hostOf(address: string): string | null {
  if (!URL.canParse(address)) return null
  // It turns each spelling of an address (`0x7f.1`, `2130706433`) into one.
  const url = new URL(address)
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "")
  return url.protocol === "https:" && host !== "" ? host : null
}

/** Where an IPv6 address holds an IPv4 one: each can lead to that address. */
const IPV4_IN_IPV6 = ["::", "::ffff:", "::ffff:0:", "64:ff9b::"]

/** The addresses that the network interfaces name at this time. */
function ownAddresses(listed: typeof networkInterfaces): BlockList {
  const own = new BlockList()
  const add = (address: string, bits: number) => {
    own.addSubnet(address, bits, "ipv4")
    for (const prefix of IPV4_IN_IPV6) {
      own.addSubnet(prefix + address, 96 + bits, "ipv6")
    }
  }
  add("127.0.0.0", 8)
  // Linux takes `0.0.0.0` and `::` for this machine. `::1` is in there too.
  add("0.0.0.0", 8)
  for (const { address, family } of Object.values(listed()).flatMap(
    (of) => of ?? [],
  )) {
    if (family === "IPv4") add(address, 32)
    else own.addAddress(address.replace(/%.*$/, ""), "ipv6")
  }
  return own
}

/** The address, and the IPv4 one that an address of `IPV4_IN_IPV6` holds. */
function formsOf(address: string): string[] {
  if (isIP(address) !== 6) return [address]
  const [high = 0, low = 0] = new URL(`http://[${address}]`).hostname
    .slice(1, -1)
    .split(":")
    .slice(-2)
    .map((group) => Number.parseInt(group || "0", 16))
  const inside = [high >> 8, high & 255, low >> 8, low & 255].join(".")
  const holds = new BlockList()
  for (const prefix of IPV4_IN_IPV6) {
    holds.addSubnet(`${prefix}0.0.0.0`, 96, "ipv6")
  }
  return holds.check(address, "ipv6") ? [address, inside] : [address]
}

/**
 * True when the system says that `address` is not of this machine: a socket
 * can take each address of its own, on a free port. The list of the
 * interfaces is not enough. Bun leaves out an interface with no carrier, such
 * as the bridge of containers when none runs, and a `local` route gives this
 * machine addresses that no interface has. Any other error tells nothing.
 */
async function isForeign(address: string): Promise<boolean> {
  const socket = createSocket(isIP(address) === 6 ? "udp6" : "udp4")
  const bound = Promise.withResolvers<boolean>()
  socket.once("error", (error: NodeJS.ErrnoException) => {
    bound.resolve(error.code === "EADDRNOTAVAIL")
  })
  socket.bind({ address, port: 0 }, () => bound.resolve(false))
  try {
    return await bound.promise
  } finally {
    socket.close()
  }
}

/** The names of this machine, which a name service may not know. */
function ownNames(): string[] {
  const name = hostname().toLowerCase().replace(/\.$/, "")
  const [short = name] = name.split(".")
  return [name, short, `${short}.local`]
}

/** The addresses of a host, as the system that Codex asks gives them. */
const resolved = async (host: string) =>
  (await lookup(host, { all: true })).map(({ address }) => address)

/**
 * True when the `https` address is on another machine. It asks for the
 * addresses of the name each time: the owner of a name can move it to this
 * machine, and its certificate then says nothing.
 */
export async function isElsewhere(
  address: string,
  resolve: (host: string) => Promise<string[]> = resolved,
  listed: typeof networkInterfaces = networkInterfaces,
): Promise<boolean> {
  const host = hostOf(address)
  if (host === null || /(?:^|\.)localhost$/.test(host)) return false
  if (ownNames().includes(host)) return false
  try {
    const found = isIP(host) === 0 ? await resolve(host) : [host]
    const own = ownAddresses(listed)
    const isListed = (one: string) =>
      own.check(one, isIP(one) === 4 ? "ipv4" : "ipv6")
    if (found.length === 0 || found.some((one) => isIP(one) === 0)) return false
    if (found.some(isListed)) return false
    const foreign = await Promise.all(found.flatMap(formsOf).map(isForeign))
    return foreign.every(Boolean)
  } catch {
    return false
  }
}
