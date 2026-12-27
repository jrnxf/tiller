// The address of the service that the client commands (`tiller runs`,
// `tiller tickets`) call. It imports no npm package: a machine that is not the
// service host runs these commands from a copy of the source with no
// node_modules (platform/runs/no-packages.test.ts).

/**
 * The origin of the service, from the environment: TILLER_URL, else the
 * service of LISTEN_HOST and LISTEN_PORT. A wildcard listen address is not an
 * address to call, so it becomes loopback. A `--url` flag of the command
 * comes before this value. Returns an error line for a bad LISTEN_PORT.
 */
export function serviceUrl(
  env: Record<string, string | undefined>,
): { url: string } | { error: string } {
  const url = env.TILLER_URL ?? ""
  if (url !== "") return { url }
  const listenHost = env.LISTEN_HOST || "127.0.0.1"
  const port = Number(env.LISTEN_PORT || 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return { error: `LISTEN_PORT is not a port: ${env.LISTEN_PORT}` }
  }
  const wildcard = ["0.0.0.0", "::", "[::]"].includes(listenHost)
  const name = wildcard ? "127.0.0.1" : listenHost
  const host = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name
  return { url: `http://${host}:${port}` }
}

/** The line when the host has no runs token (sign-in spec 5.13). */
export const missingRunsToken =
  "Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in."

/**
 * A token of the service, from the environment. On the host, the command runs
 * with the env file of the service, which bun reads with --env-file as
 * systemd reads it for the service (docs/host.md). So the command and the
 * service read the same value. An empty value counts as not set, as in the
 * config of the service. Undefined when the token is not set.
 */
export function hostToken(
  env: Record<string, string | undefined>,
  name: "RUNS_API_TOKEN" | "TICKETS_API_TOKEN",
): string | undefined {
  const value = env[name] ?? ""
  return value === "" ? undefined : value
}
