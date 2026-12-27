import { allowsOrigin } from "@jrnxf/tiller/chat/protocol"
import { createHash, createPrivateKey } from "node:crypto"
import { isIP } from "node:net"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { z } from "zod"

import { agentIdPattern } from "./define/ids"
import { sandboxDefaults } from "./sandbox/defaults"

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

const share = z
  .string()
  .regex(/^\d*\.?\d+$/, "must be a number")
  .transform(Number)
  .pipe(z.number().gt(0).max(1))

const amount = z
  .string()
  .regex(/^\d*\.?\d+$/, "must be a positive number")
  .transform(Number)
  .pipe(z.number().positive())

// An env file holds one line for each value, and a PEM file has many lines. So
// the value is the base64 of the whole file. The key signs RS256, so it must be
// an RSA key. The error of the parser stays here, away from every log.
const rsaPrivateKey = z.string().transform((value, ctx) => {
  try {
    const key = createPrivateKey(Buffer.from(value, "base64"))
    if (key.asymmetricKeyType === "rsa") return key
  } catch {
    // The issue below covers a value that does not parse.
  }
  ctx.issues.push({
    code: "custom",
    message: "must be the base64 of a PEM file with an RSA private key",
    input: value,
  })
  return z.NEVER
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
  // Spec 5.15 leaves the default to the plan phase: 4 is a conservative start
  // under the 1 GiB for each agent process on a 16 GiB host.
  LIVE_RUN_LIMIT: integer.pipe(z.number().int().min(1).max(9)).default(4),
  // The safety stop for the whole account (the owner and the agents).
  PLAN_CEILING: share.default(0.9),
  // The dollar cap of all plan-pool agents for each 7-day window. It stands
  // for the share of the plan that the owner gives the agents. No data says
  // how many dollars make 1% of the plan, so there is no default.
  AGENT_PLAN_USD_PER_WEEK: amount.optional(),
  // The cap of all API-pool agents for each calendar month in UTC.
  API_CREDIT_MONTHLY_USD: amount.default(100),
  // The sandboxes of the runs of agents with a workspace (M4 6.6, 6.9).
  SANDBOX_MEMORY_TOTAL_MB: integer
    .pipe(z.number().int().min(1))
    .default(sandboxDefaults.memoryTotalMb),
  // The maximum keeps the end of the keep time a valid date.
  SANDBOX_KEEP_DAYS: integer
    .pipe(z.number().int().min(1).max(3650))
    .default(sandboxDefaults.keepDays),
  SANDBOX_MIN_FREE_DISK_GB: integer
    .pipe(z.number().int().min(0))
    .default(sandboxDefaults.minFreeDiskGb),
  // The label value of the Podman objects of this service. The default comes
  // from the database, so two services on one Podman account with their own
  // databases need no setting.
  SANDBOX_INSTANCE: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9_.-]{0,62}$/,
      "must be 1 to 63 lower case letters, digits, '.', '_' or '-'",
    )
    .optional(),
  CLAUDE_CODE_OAUTH_TOKEN: text.optional(),
  ANTHROPIC_API_KEY: text.optional(),
  SMTP_HOST: text.optional(),
  SMTP_PORT: port.optional(),
  SMTP_USER: text.optional(),
  SMTP_PASSWORD: text.optional(),
  MAIL_FROM: text.optional(),
  MAIL_TO: text.optional(),
  VAPID_PUBLIC_KEY: text.optional(),
  VAPID_PRIVATE_KEY: text.optional(),
  VAPID_SUBJECT: text.optional(),
  CLOUDFLARE_ACCOUNT_ID: text.optional(),
  CLOUDFLARE_RELAY_QUEUE_ID: text.optional(),
  CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: text.optional(),
  RELAY_POLL_SECONDS: integer
    .pipe(z.number().int().min(1).max(3600))
    .default(10),
  GITHUB_APP_ID: integer.pipe(z.number().int().positive()).optional(),
  GITHUB_APP_PRIVATE_KEY: rsaPrivateKey.optional(),
  // The owner's GitHub login. Only its add of the ready label lets the
  // dispatcher claim a ticket (ticket loop spec 5.2).
  GITHUB_OWNER_LOGIN: z
    .string()
    .regex(
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/,
      "must be a GitHub login",
    )
    .optional(),
  // The owner's name and email, for the author of each commit of `pr.open`
  // (M4 6.7). With neither, GitHub writes the bot user of the App.
  GITHUB_OWNER_NAME: text.optional(),
  GITHUB_OWNER_EMAIL: z.email().optional(),
  CLOUDFLARE_BUILDS_READ_TOKEN: text.optional(),
  // The bearer token of the external status app (ticket loop spec 8). It
  // reads and answers ticket lists and cards, and no other route takes it.
  // With none, no route takes it.
  TICKETS_API_TOKEN: bearerToken.optional(),
  // The bearer token of the command line (`tiller runs`, `tiller reminders`,
  // `tiller tickets propose`). The run, reminder, outcome and finding routes
  // and `POST /api/ticket-lists` take it, and no other route: no owner
  // control. Required on the host too: since the sign-in, loopback no longer
  // proves the owner. A peer that is not trusted reaches those routes only
  // with it. With none, no route takes it.
  RUNS_API_TOKEN: bearerToken.optional(),
  // The addresses that may call every route, each with its proof (sign-in
  // spec 5.1), such as the reverse proxy. Loopback and LISTEN_HOST are
  // always trusted. Any other address may call only the run routes, with
  // RUNS_API_TOKEN. With none set, every address is trusted.
  TRUSTED_PEERS: addressList.optional(),
  // agentsFolder reads it, for the commands that need no other variable.
  TILLER_AGENTS: text.optional(),
})

/**
 * The folder of the agents: TILLER_AGENTS, else `tiller/agents` in
 * XDG_CONFIG_HOME, else `~/.config/tiller/agents`. An empty value counts as
 * unset, and so does a relative XDG_CONFIG_HOME, as its specification says.
 *
 * It reads the environment and not a Config: `tiller check` and `tiller test`
 * run with no database and no other variable.
 */
export function agentsFolder(env: Env): string {
  if (env.TILLER_AGENTS) return resolve(env.TILLER_AGENTS)
  const xdg = env.XDG_CONFIG_HOME ?? ""
  const config = isAbsolute(xdg) ? xdg : join(homedir(), ".config")
  return join(config, "tiller/agents")
}

const mailVariables = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "MAIL_FROM",
  "MAIL_TO",
] as const

const pushVariables = [
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
] as const

// The relay and the build log share one Cloudflare account id.
const relayVariables = [
  "CLOUDFLARE_RELAY_QUEUE_ID",
  "CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN",
] as const

export const githubAppVariables = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
] as const

export const cloudflareBuildsVariables = [
  "CLOUDFLARE_BUILDS_READ_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
] as const

// A group is on when any key of `set` is present. Then each key of `set` and
// `needs` must be present. A shared key goes in `needs` only, so a group that
// is off does not ask for it.
const variableGroups: {
  set: readonly string[]
  needs: readonly string[]
}[] = [
  { set: mailVariables, needs: [] },
  { set: pushVariables, needs: [] },
  { set: relayVariables, needs: ["CLOUDFLARE_ACCOUNT_ID"] },
  { set: githubAppVariables, needs: [] },
  // The dispatcher reads GitHub with the App.
  { set: ["GITHUB_OWNER_LOGIN"], needs: githubAppVariables },
  // `pr.open` makes the commit with the App.
  {
    set: ["GITHUB_OWNER_NAME", "GITHUB_OWNER_EMAIL"],
    needs: githubAppVariables,
  },
  { set: ["CLOUDFLARE_BUILDS_READ_TOKEN"], needs: ["CLOUDFLARE_ACCOUNT_ID"] },
]

// One secret per agent id: WEBHOOK_SECRET_DAILY_DIGEST belongs to the agent
// `daily-digest`. Agent ids are kebab-case, so `_` maps back to `-`.
const webhookPrefix = "WEBHOOK_SECRET_"

/**
 * The default instance of the sandboxes: a hash of the host, the port and the
 * name of the database. The user and the password stay out, so a new password
 * keeps the instance.
 */
export function databaseInstance(databaseUrl: string): string {
  const url = new URL(databaseUrl)
  const place = [
    url.hostname,
    url.port,
    url.pathname,
    // A Unix socket of libpq: postgres:///tiller?host=/run/postgresql
    url.searchParams.get("host") ?? "",
  ].join("\n")
  const hash = createHash("sha256").update(place).digest("hex")
  return `db-${hash.slice(0, 12)}`
}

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

  const webhookSecrets: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(webhookPrefix) || value === undefined) continue
    const id = name
      .slice(webhookPrefix.length)
      .toLowerCase()
      .replaceAll("_", "-")
    if (agentIdPattern.test(id)) webhookSecrets[id] = value
    else {
      problems.push({
        variable: name,
        problem: "the part after WEBHOOK_SECRET_ is not a valid agent id",
      })
    }
  }

  if (!parsed.success || problems.length > 0) throw new ConfigError(problems)
  const values = parsed.data

  const mail =
    values.SMTP_HOST !== undefined &&
    values.SMTP_PORT !== undefined &&
    values.SMTP_USER !== undefined &&
    values.SMTP_PASSWORD !== undefined &&
    values.MAIL_FROM !== undefined &&
    values.MAIL_TO !== undefined
      ? {
          host: values.SMTP_HOST,
          port: values.SMTP_PORT,
          user: values.SMTP_USER,
          password: values.SMTP_PASSWORD,
          from: values.MAIL_FROM,
          to: values.MAIL_TO,
        }
      : undefined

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

  const githubApp =
    values.GITHUB_APP_ID !== undefined &&
    values.GITHUB_APP_PRIVATE_KEY !== undefined
      ? {
          appId: values.GITHUB_APP_ID,
          privateKey: values.GITHUB_APP_PRIVATE_KEY,
        }
      : undefined

  const commitAuthor =
    values.GITHUB_OWNER_NAME !== undefined &&
    values.GITHUB_OWNER_EMAIL !== undefined
      ? { name: values.GITHUB_OWNER_NAME, email: values.GITHUB_OWNER_EMAIL }
      : undefined

  const cloudflareBuilds =
    values.CLOUDFLARE_BUILDS_READ_TOKEN !== undefined &&
    values.CLOUDFLARE_ACCOUNT_ID !== undefined
      ? {
          token: values.CLOUDFLARE_BUILDS_READ_TOKEN,
          accountId: values.CLOUDFLARE_ACCOUNT_ID,
        }
      : undefined

  return {
    databaseUrl: values.DATABASE_URL,
    dataDir: values.DATA_DIR,
    publicOrigin: values.PUBLIC_ORIGIN,
    listenHost: values.LISTEN_HOST,
    listenPort: values.LISTEN_PORT,
    liveRunLimit: values.LIVE_RUN_LIMIT,
    planCeiling: values.PLAN_CEILING,
    agentPlanUsdPerWeek: values.AGENT_PLAN_USD_PER_WEEK,
    apiCreditMonthlyUsd: values.API_CREDIT_MONTHLY_USD,
    sandbox: {
      memoryTotalMb: values.SANDBOX_MEMORY_TOTAL_MB,
      keepDays: values.SANDBOX_KEEP_DAYS,
      minFreeDiskGb: values.SANDBOX_MIN_FREE_DISK_GB,
      instance:
        values.SANDBOX_INSTANCE ?? databaseInstance(values.DATABASE_URL),
    },
    planToken: values.CLAUDE_CODE_OAUTH_TOKEN,
    apiKey: values.ANTHROPIC_API_KEY,
    mail,
    push,
    relay,
    githubApp,
    githubOwnerLogin: values.GITHUB_OWNER_LOGIN,
    commitAuthor,
    cloudflareBuilds,
    ticketsApiToken: values.TICKETS_API_TOKEN,
    runsApiToken: values.RUNS_API_TOKEN,
    trustedPeers: values.TRUSTED_PEERS,
    webhookSecrets,
  }
}

export type Config = ReturnType<typeof loadConfig>
