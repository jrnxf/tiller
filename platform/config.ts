import { allowsOrigin } from "@jrnxf/tiller/chat/protocol"
import { isIP } from "node:net"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { z } from "zod"

export type Env = Record<string, string | undefined>

// The message names variables and never holds a value, so a log line or a
// crash report cannot leak a secret.
export class ConfigError extends Error {
  readonly variables: string[]

  constructor(problems: { variable: string; problem: string }[]) {
    super(
      `Invalid configuration:\n${problems
        .map(({ variable, problem }) => `- ${variable}: ${problem}`)
        .join("\n")}`,
    )
    this.name = "ConfigError"
    this.variables = problems.map(({ variable }) => variable)
  }
}

const text = z.string().min(1)
const integer = z
  .string()
  .regex(/^\d+$/, "must be a whole number")
  .transform(Number)

const port = integer.pipe(z.number().int().min(1).max(65535))

// Only the origin counts: scheme, host and optional port. The URL parser
// lowercases the host and drops a default port, so we store its origin.
const origin = z.url().transform((value, ctx) => {
  const url = new URL(value)
  const problem =
    url.username !== "" || url.password !== ""
      ? "must not hold credentials (user or password)"
      : url.pathname !== "/" && url.pathname !== ""
        ? "must not hold a path, such as /app"
        : url.search !== ""
          ? "must not hold a query"
          : url.hash !== ""
            ? "must not hold a hash"
            : url.origin === "null"
              ? "must be an http or https origin"
              : !allowsOrigin(url)
                ? "must use https, unless its host is 127.0.0.1, [::1] or localhost"
                : null
  if (problem) {
    ctx.issues.push({ code: "custom", message: problem, input: value })
    return z.NEVER
  }
  return url.origin
})

// The characters of a bearer token (RFC 6750). 32 hex characters hold 128
// bits.
const bearerToken = z
  .string()
  .regex(
    /^(?=.{32})[A-Za-z0-9._~+/-]+=*$/,
    "must be at least 32 characters that a bearer token can hold",
  )

// IP addresses, split by commas. An IPv6 address has no brackets.
const addressList = z.string().transform((value, ctx) => {
  const addresses = value
    .split(",")
    .map((address) => address.trim().toLowerCase())
    .filter((address) => address !== "")
  const bad = addresses.filter((address) => isIP(address) === 0)
  if (addresses.length === 0 || bad.length > 0) {
    ctx.issues.push({
      code: "custom",
      message: "must be IP addresses, split by commas",
      input: value,
    })
    return z.NEVER
  }
  return addresses
})

const schema = z.object({
  DATABASE_URL: z.url(),
  DATA_DIR: text.default("./data"),
  PUBLIC_ORIGIN: origin,
  LISTEN_HOST: text.default("127.0.0.1"),
  LISTEN_PORT: port.default(3000),
  // The free disk that a put into the file store of the hub keeps
  // (platform/hub/files.ts). The name is from the sandboxes that are gone: a
  // new name would drop the value that a host has set.
  SANDBOX_MIN_FREE_DISK_GB: integer.pipe(z.number().int().min(0)).default(4),
  VAPID_PUBLIC_KEY: text.optional(),
  VAPID_PRIVATE_KEY: text.optional(),
  VAPID_SUBJECT: text.optional(),
  CLOUDFLARE_ACCOUNT_ID: text.optional(),
  CLOUDFLARE_RELAY_QUEUE_ID: text.optional(),
  CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: text.optional(),
  RELAY_POLL_SECONDS: integer
    .pipe(z.number().int().min(1).max(3600))
    .default(10),
  // The bearer token of the command line (`tiller reminders`). The reminder
  // routes, the readings of the host and the count of the push devices take
  // it, and no other route: no owner control. Required on the host too: since
  // the sign-in, loopback no longer proves the owner. A peer that is not
  // trusted reaches those routes only with it. With none, no route takes it.
  RUNS_API_TOKEN: bearerToken.optional(),
  // The addresses that may call every route, each with its proof (sign-in
  // spec 5.1), such as the reverse proxy. Loopback and LISTEN_HOST are
  // always trusted. Any other address may call only the routes of
  // RUNS_API_TOKEN, with it. With none set, every address is trusted.
  TRUSTED_PEERS: addressList.optional(),
})

/**
 * The folder where older versions read the agents in code: TILLER_AGENTS, else
 * `tiller/agents` in XDG_CONFIG_HOME, else `~/.config/tiller/agents`. This
 * version only says at the start that it does not read it (platform/main.ts).
 * An empty value counts as unset, and so does a relative XDG_CONFIG_HOME, as
 * its specification says.
 */
export function agentsFolder(env: Env): string {
  if (env.TILLER_AGENTS) return resolve(env.TILLER_AGENTS)
  const xdg = env.XDG_CONFIG_HOME ?? ""
  const config = isAbsolute(xdg) ? xdg : join(homedir(), ".config")
  return join(config, "tiller/agents")
}

const pushVariables = [
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
] as const

const relayVariables = [
  "CLOUDFLARE_RELAY_QUEUE_ID",
  "CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN",
] as const

// A group is on when any key of `set` is present. Then each key of `set` and
// `needs` must be present. A key of `needs` alone turns no group on. The
// account id is one: the env file of an older version can hold it for the
// build log, with no relay, and such a host must start.
const variableGroups: {
  set: readonly string[]
  needs: readonly string[]
}[] = [
  { set: pushVariables, needs: [] },
  { set: relayVariables, needs: ["CLOUDFLARE_ACCOUNT_ID"] },
]

export function loadConfig(source: Env) {
  // An empty value counts as unset, so `.env.example` can be copied as is.
  const env: Env = {}
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && value !== "") env[name] = value
  }

  const problems: { variable: string; problem: string }[] = []
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push({
        variable: String(issue.path[0] ?? "environment"),
        problem: issue.message,
      })
    }
  }

  const reported = new Set<string>()
  for (const { set, needs } of variableGroups) {
    if (!set.some((name) => env[name] !== undefined)) continue
    const group = [...set, ...needs]
    for (const variable of group) {
      if (env[variable] !== undefined || reported.has(variable)) continue
      reported.add(variable)
      problems.push({
        variable,
        problem: `required because the rest of its group is set (${group.join(", ")})`,
      })
    }
  }

  if (!parsed.success || problems.length > 0) throw new ConfigError(problems)
  const values = parsed.data

  const push =
    values.VAPID_PUBLIC_KEY !== undefined &&
    values.VAPID_PRIVATE_KEY !== undefined &&
    values.VAPID_SUBJECT !== undefined
      ? {
          publicKey: values.VAPID_PUBLIC_KEY,
          privateKey: values.VAPID_PRIVATE_KEY,
          subject: values.VAPID_SUBJECT,
        }
      : undefined

  const relay =
    values.CLOUDFLARE_ACCOUNT_ID !== undefined &&
    values.CLOUDFLARE_RELAY_QUEUE_ID !== undefined &&
    values.CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN !== undefined
      ? {
          accountId: values.CLOUDFLARE_ACCOUNT_ID,
          queueId: values.CLOUDFLARE_RELAY_QUEUE_ID,
          queueToken: values.CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN,
          pollSeconds: values.RELAY_POLL_SECONDS,
        }
      : undefined

  return {
    databaseUrl: values.DATABASE_URL,
    dataDir: values.DATA_DIR,
    publicOrigin: values.PUBLIC_ORIGIN,
    listenHost: values.LISTEN_HOST,
    listenPort: values.LISTEN_PORT,
    minFreeDiskGb: values.SANDBOX_MIN_FREE_DISK_GB,
    push,
    relay,
    runsApiToken: values.RUNS_API_TOKEN,
    trustedPeers: values.TRUSTED_PEERS,
  }
}

export type Config = ReturnType<typeof loadConfig>
