// The egress proxy of a run (M4 6.8, decision 0002): one Envoy for each run,
// in a rootless Podman container of its own, from the pinned image below.
//
// Envoy listens on one Unix socket in a host folder of the run. The sandbox
// mounts that folder, and a relay in the sandbox gives the tools a proxy
// address on its loopback (podman.ts). Envoy takes `CONNECT` to port 443
// only: at `limited` to a listed host, at `full` to any host name but the
// model API (M4 6.15). It refuses an IP address at each level. It resolves
// the name itself and drops each address in
// a range of the address guard (platform/tools/address-guard.ts), so it never
// connects to a private, loopback or link-local address. It writes one JSON
// line for each request into an access log that the service reads.
//
// The container of Envoy uses the network of the host: it is the one part of
// a run that reaches the web. It has no capability, no new privileges and a
// read-only image, and it mounts only the folder of its run. It runs as root
// of the user namespace, which is the account of the service, so the socket
// and the log belong to that account.
//
// In each container the socket has a short path. The 108-byte limit of a
// Unix socket path counts the path that Envoy binds and the relay connects
// to, not the path of the folder on the host.

import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { blockedV4Ranges, blockedV6Ranges } from "../tools/address-guard"
import { isEgressHost, MODEL_API_HOST } from "./hosts"
import { runPodman } from "./podman-run"
import {
  checkInstance,
  EGRESS_SOCKET,
  hasInstance,
  INSTANCE_LABEL,
  SandboxError,
  type SandboxEgress,
} from "./types"

import type { EgressNetwork } from "./network"

/** Envoy 1.40.2, the image index of the release, pinned by its digest. */
export const ENVOY_IMAGE =
  "docker.io/envoyproxy/envoy@sha256:8de97e654644827d62afdbf7e1d3dc9fee01a8690d410dd1c63a30dc6b6cecbb"

/** The prefix of the name of the Envoy container of a run. */
export const EGRESS_PREFIX = "tiller-egress-"

// The folder of a run, as Envoy sees it.
const INSIDE = "/egress"
const CONFIG = "envoy.json"
const LOG = "access.log"
const SOCKET_DIR = "socket"

/**
 * The ranges that Envoy drops from each DNS answer: the ranges of the
 * address guard, and every IPv4-mapped and NAT64 address. The guard checks
 * those two forms as the IPv4 address that they carry. Envoy compares an
 * address with a range as it is, so it refuses both forms whole.
 */
const BLOCKED_RANGES = [
  ...blockedV4Ranges,
  ...blockedV6Ranges,
  "::ffff:0:0/96",
  "64:ff9b::/96",
]

// A run id becomes a folder name and a container name.
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/

/** An entry of an egress list as Envoy matches it (hosts.ts). */
function hostName(entry: string): string {
  if (!isEgressHost(entry)) {
    throw new Error(
      `The egress list holds ${JSON.stringify(entry)}, which is not a plain host name. The list takes host names only, not IP addresses, patterns or ports.`,
    )
  }
  if (entry.toLowerCase() === MODEL_API_HOST) {
    throw new Error(
      `The egress list holds ${MODEL_API_HOST}, the model API. Model requests pass the model proxy, which holds the spend cap of the run.`,
    )
  }
  return entry.toLowerCase()
}

// The CONNECT route that opens a tunnel.
const TUNNEL = {
  cluster: "egress",
  upgrade_configs: [{ upgrade_type: "CONNECT", connect_config: {} }],
}

/**
 * An authority that `full` allows: a host name with a dot, whose last label
 * starts with a letter, on port 443. So no IP address in any form
 * (`1.1.1.1`, `[::1]`, `0x7f000001`), no trailing dot and no other port.
 * Envoy refuses a regex whose RE2 program is over 100, so this pattern is
 * looser on label lengths and hyphens than hosts.ts. DNS refuses such a name.
 * RE2 has no lookahead, so the model API needs a route of its own before it.
 */
const FULL_AUTHORITY = "^(?:[a-zA-Z0-9-]+\\.)+[a-zA-Z][a-zA-Z0-9-]*:443$"

const authority = (regex: string) => ({
  name: ":authority",
  string_match: { safe_regex: { regex } },
})

/** The virtual host of the egress of a run, or undefined for none. */
function virtualHost(network: EgressNetwork): unknown {
  if (network.level === "none") return undefined
  if (network.level === "limited") {
    const domains = [...new Set(network.hosts.map(hostName))].map(
      (host) => `${host}:443`,
    )
    return {
      name: "allowed",
      domains,
      routes: [{ match: { connect_matcher: {} }, route: TUNNEL }],
    }
  }
  const modelApi = MODEL_API_HOST.replaceAll(".", "\\.")
  return {
    name: "allowed",
    domains: ["*"],
    routes: [
      {
        // The model API passes the model proxy, which holds the spend cap.
        match: {
          connect_matcher: {},
          headers: [authority(`(?i)^${modelApi}\\.?:443$`)],
        },
        direct_response: { status: 403 },
      },
      {
        match: {
          connect_matcher: {},
          headers: [authority(FULL_AUTHORITY)],
        },
        route: TUNNEL,
      },
    ],
  }
}

/**
 * The Envoy config of one run. Each request gets one access log line, with
 * the host, the response code and the reason Envoy gives for it.
 */
export function envoyConfig(network: EgressNetwork): unknown {
  const allowed = virtualHost(network)
  if (allowed === undefined) {
    throw new Error("A run with no network has no egress proxy.")
  }
  const dnsCache = {
    name: "egress",
    dns_lookup_family: "V4_PREFERRED",
    resolved_address_filter: {
      ranges: BLOCKED_RANGES.map((range) => {
        const [prefix, length] = range.split("/")
        return { address_prefix: prefix, prefix_len: Number(length) }
      }),
    },
  }
  return {
    // A bound for a sandbox that opens connections and leaves them open.
    overload_manager: {
      resource_monitors: [
        {
          name: "envoy.resource_monitors.global_downstream_max_connections",
          typed_config: {
            "@type":
              "type.googleapis.com/envoy.extensions.resource_monitors.downstream_connections.v3.DownstreamConnectionsConfig",
            max_active_downstream_connections: 256,
          },
        },
      ],
    },
    static_resources: {
      listeners: [
        {
          name: "egress",
          // The relay in the sandbox runs as another user.
          address: {
            pipe: {
              path: `${INSIDE}/${SOCKET_DIR}/${EGRESS_SOCKET}`,
              mode: 0o666,
            },
          },
          filter_chains: [
            {
              filters: [
                {
                  name: "envoy.filters.network.http_connection_manager",
                  typed_config: {
                    "@type":
                      "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
                    stat_prefix: "egress",
                    access_log: [
                      {
                        name: "envoy.access_loggers.file",
                        typed_config: {
                          "@type":
                            "type.googleapis.com/envoy.extensions.access_loggers.file.v3.FileAccessLog",
                          path: `${INSIDE}/${LOG}`,
                          log_format: {
                            json_format: {
                              time: "%START_TIME%",
                              method: "%REQ(:METHOD)%",
                              authority: "%REQ(:AUTHORITY)%",
                              code: "%RESPONSE_CODE%",
                              details: "%RESPONSE_CODE_DETAILS%",
                              upstream: "%UPSTREAM_HOST%",
                              sent: "%BYTES_SENT%",
                              received: "%BYTES_RECEIVED%",
                              ms: "%DURATION%",
                            },
                          },
                        },
                      },
                    ],
                    upgrade_configs: [{ upgrade_type: "CONNECT" }],
                    route_config: {
                      name: "egress",
                      virtual_hosts: [allowed],
                    },
                    http_filters: [
                      {
                        name: "envoy.filters.http.dynamic_forward_proxy",
                        typed_config: {
                          "@type":
                            "type.googleapis.com/envoy.extensions.filters.http.dynamic_forward_proxy.v3.FilterConfig",
                          dns_cache_config: dnsCache,
                        },
                      },
                      {
                        name: "envoy.filters.http.router",
                        typed_config: {
                          "@type":
                            "type.googleapis.com/envoy.extensions.filters.http.router.v3.Router",
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
      clusters: [
        {
          name: "egress",
          lb_policy: "CLUSTER_PROVIDED",
          cluster_type: {
            name: "envoy.clusters.dynamic_forward_proxy",
            typed_config: {
              "@type":
                "type.googleapis.com/envoy.extensions.clusters.dynamic_forward_proxy.v3.ClusterConfig",
              dns_cache_config: dnsCache,
            },
          },
        },
      ],
    },
  }
}

/** One request to the proxy, allowed or refused. */
export type EgressLogLine = {
  time: string
  method: string | null
  /** The `host:port` of the request. */
  authority: string | null
  /** 200 for an open tunnel. 0 when the client left before an answer. */
  code: number
  /** Why Envoy answered so, for example `route_not_found`. */
  details: string | null
  /** The address that Envoy connected to. */
  upstream: string | null
  sent: number
  received: number
  ms: number | null
}

export type EgressOptions = {
  /**
   * The host folder that holds a folder for each run: the config, the
   * access log and the socket. It must not be on a tmpfs that a reboot
   * clears while a sandbox mounts a folder in it.
   */
  dir: string
  /**
   * The service instance, for the label of each proxy. The list shows only
   * the proxies with this label (INSTANCE_LABEL).
   */
  instance: string
  /** The Podman binary. Default: `podman` on PATH. */
  binary?: string
  /**
   * Fixed answers for names, as `/etc/hosts` lines of the Envoy container.
   * The probes use it to give a listed name a blocked address.
   */
  addHosts?: Record<string, string>
}

export type Egress = {
  /**
   * Starts the proxy of a run at its network level, and returns the way out
   * for its sandbox. Level `none` stops a proxy of an earlier start, starts
   * nothing and returns undefined: that sandbox has no egress. A proxy that
   * runs with the same config goes on.
   */
  start(
    runId: string,
    network: EgressNetwork,
  ): Promise<SandboxEgress | undefined>
  /** Stops the proxy of a run and keeps its folder and log. */
  stop(runId: string): Promise<void>
  /** Stops the proxy and deletes its folder. Remove the sandbox first. */
  remove(runId: string): Promise<void>
  /** The access log of a run, one entry for each request, oldest first. */
  log(runId: string): Promise<EgressLogLine[]>
  /**
   * Each run that has a proxy container of this service instance or a folder
   * in `dir`, for the sweeper. With `timeLimitMs`, as for `Sandbox.list`.
   */
  list(options?: { timeLimitMs?: number }): Promise<string[]>
}

type Result = { exitCode: number; stdout: string; stderr: string }

// The name of the Envoy container of a run.
function proxyName(runId: string): string {
  return `${EGRESS_PREFIX}${runId}`
}

export function createEgress(options: EgressOptions): Egress {
  const binary = options.binary ?? "podman"
  const instanceLabel = `${INSTANCE_LABEL}=${checkInstance(options.instance)}`

  async function podman(
    args: string[],
    options?: { timeLimitMs?: number },
  ): Promise<Result> {
    const result = await runPodman(binary, args, options)
    return { ...result, stdout: new TextDecoder().decode(result.stdout) }
  }

  async function ok(runId: string, args: string[]): Promise<Result> {
    const result = await podman(args)
    if (result.exitCode !== 0) {
      throw new Error(
        `podman ${args[0]} of the egress proxy of run ${runId} failed (${result.exitCode}): ${result.stderr.trim()}`,
      )
    }
    return result
  }

  function folder(runId: string): string {
    if (!RUN_ID.test(runId)) {
      throw new Error(`The run id ${JSON.stringify(runId)} is not valid.`)
    }
    return join(options.dir, runId)
  }

  async function running(runId: string): Promise<boolean> {
    const result = await podman([
      "container",
      "inspect",
      "--format",
      "{{.State.Running}}",
      proxyName(runId),
    ])
    return result.exitCode === 0 && result.stdout.trim() === "true"
  }

  async function removeContainer(runId: string): Promise<void> {
    await ok(runId, ["rm", "--force", "--ignore", "--time=0", proxyName(runId)])
  }

  /** Waits for the socket, or for the container to end. */
  async function ready(runId: string, socket: string): Promise<void> {
    const deadline = Date.now() + 15_000
    for (;;) {
      // Bun.file().exists() is false for a socket.
      if ((await stat(socket).catch(() => undefined))?.isSocket()) return
      if (!(await running(runId))) break
      if (Date.now() > deadline) break
      await Bun.sleep(50)
    }
    const logs = await podman(["logs", "--tail=20", proxyName(runId)])
    await removeContainer(runId)
    throw new Error(
      `The egress proxy of run ${runId} did not start: ${(logs.stdout + logs.stderr).trim()}`,
    )
  }

  return {
    async start(runId, network) {
      const dir = folder(runId)
      if (network.level === "none") {
        // A proxy of an earlier start must not stay the way out.
        await removeContainer(runId)
        await rm(join(dir, SOCKET_DIR, EGRESS_SOCKET), { force: true })
        return undefined
      }
      const config = `${JSON.stringify(envoyConfig(network), null, 2)}\n`
      const socketDir = join(dir, SOCKET_DIR)
      const socket = join(socketDir, EGRESS_SOCKET)

      const configPath = join(dir, CONFIG)
      const before = await readFile(configPath, "utf8").catch(() => undefined)
      if (before === config && (await running(runId))) return { socketDir }

      const found = await podman(["image", "exists", ENVOY_IMAGE])
      if (found.exitCode === 1) {
        throw new SandboxError(
          "no_image",
          `The egress proxy image ${ENVOY_IMAGE} is not on this machine. Pull it with: podman pull ${ENVOY_IMAGE}`,
        )
      }
      await removeContainer(runId)
      // The folder of the run is the account's alone. The relay of the
      // sandbox runs as another user, so it must pass the socket folder.
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await mkdir(socketDir, { recursive: true, mode: 0o755 })
      await rm(socket, { force: true })
      await writeFile(configPath, config, { mode: 0o600 })

      await ok(runId, [
        "run",
        "--detach",
        `--name=${proxyName(runId)}`,
        "--label",
        instanceLabel,
        "--network=host",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=0:0",
        "--read-only",
        "--http-proxy=false",
        "--pull=never",
        "--memory=256m",
        "--memory-swap=256m",
        "--pids-limit=64",
        ...Object.entries(options.addHosts ?? {}).map(
          ([host, address]) => `--add-host=${host}:${address}`,
        ),
        `--volume=${dir}:${INSIDE}`,
        "--entrypoint=envoy",
        ENVOY_IMAGE,
        // Envoy takes no `--flag=value` form.
        "--config-path",
        `${INSIDE}/${CONFIG}`,
        "--concurrency",
        "1",
        "--disable-hot-restart",
        // The service reads the log while the run goes on.
        "--file-flush-interval-msec",
        "100",
        "--log-level",
        "warn",
      ])
      await ready(runId, socket)
      return { socketDir }
    },

    async stop(runId) {
      folder(runId)
      await removeContainer(runId)
    },

    async remove(runId) {
      const dir = folder(runId)
      await removeContainer(runId)
      await rm(dir, { recursive: true, force: true })
    },

    async log(runId) {
      const text = await readFile(join(folder(runId), LOG), "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return ""
          throw error
        },
      )
      // The part after the last newline is empty, or a line that Envoy
      // still writes. A forced stop of Envoy can cut a line, and the next
      // start appends to it, so a line that does not parse is skipped.
      return text
        .split("\n")
        .slice(0, -1)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as EgressLogLine]
          } catch {
            return []
          }
        })
    },

    async list(limit) {
      const result = await podman(
        ["ps", "--all", `--filter=label=${instanceLabel}`, "--format=json"],
        limit,
      )
      if (result.exitCode !== 0) {
        throw new Error(
          `The list of the egress proxies failed (${result.exitCode}): ${result.stderr.trim()}`,
        )
      }
      const listed = JSON.parse(result.stdout || "[]") as {
        Names: string[]
        Labels: Record<string, string> | null
      }[]
      const containers = listed
        .filter((item) => hasInstance(item.Labels, options.instance))
        .map((item) => item.Names[0] ?? "")
        .filter((line) => line.startsWith(EGRESS_PREFIX))
        .map((line) => line.slice(EGRESS_PREFIX.length))
      const entries = await readdir(options.dir, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return []
          throw error
        },
      )
      const folders = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
      return [...new Set([...containers, ...folders])].filter((runId) =>
        RUN_ID.test(runId),
      )
    },
  }
}
