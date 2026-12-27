import { describe, expect, test } from "bun:test"
import { generateKeyPairSync, sign, verify } from "node:crypto"

import { ConfigError, loadConfig } from "./config"

const base = {
  DATABASE_URL: "postgres://user:pw-secret@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
}

const mail = {
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "mailer",
  SMTP_PASSWORD: "smtp-secret-value",
  MAIL_FROM: "agents@example.com",
  MAIL_TO: "owner@example.com",
}

const push = {
  VAPID_PUBLIC_KEY: "public-key",
  VAPID_PRIVATE_KEY: "private-key-secret",
  VAPID_SUBJECT: "mailto:owner@example.com",
}

const relay = {
  CLOUDFLARE_ACCOUNT_ID: "example-account",
  CLOUDFLARE_RELAY_QUEUE_ID: "example-queue",
  CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: "queue-token-secret",
}

// A new pair for each test run, in the PKCS#1 form that GitHub gives.
const appKeys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
})

const base64 = (value: string) => Buffer.from(value).toString("base64")

const githubApp = {
  GITHUB_APP_ID: "123456",
  GITHUB_APP_PRIVATE_KEY: base64(appKeys.privateKey),
}

const cloudflareBuilds = {
  CLOUDFLARE_BUILDS_READ_TOKEN: "builds-token-secret",
  CLOUDFLARE_ACCOUNT_ID: "example-account",
}

function failure(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env)
  } catch (error) {
    if (error instanceof ConfigError) return error
    throw error
  }
  throw new Error("expected loadConfig to throw")
}

describe("loadConfig", () => {
  test("reads the mail and push groups from their variables", () => {
    const config = loadConfig({ ...base, ...mail, ...push })
    expect(config.mail).toEqual({
      host: "smtp.example.com",
      port: 587,
      user: "mailer",
      password: "smtp-secret-value",
      from: "agents@example.com",
      to: "owner@example.com",
    })
    expect(config.push).toEqual({
      publicKey: "public-key",
      privateKey: "private-key-secret",
      subject: "mailto:owner@example.com",
    })
  })

  // Bug: the owner sets the three relay values and the puller gets no queue,
  // the wrong token or no delay between two pulls, so no webhook starts a run.
  test("reads the relay group, with 10 seconds between two empty pulls", () => {
    expect(loadConfig({ ...base, ...relay }).relay).toEqual({
      accountId: "example-account",
      queueId: "example-queue",
      queueToken: "queue-token-secret",
      pollSeconds: 10,
    })
    for (const seconds of [1, 3600]) {
      const config = loadConfig({
        ...base,
        ...relay,
        RELAY_POLL_SECONDS: String(seconds),
      })
      expect(config.relay?.pollSeconds).toBe(seconds)
    }
    expect(loadConfig(base).relay).toBeUndefined()
  })

  // Bug: the service starts, but it decodes the key wrong, so GitHub refuses
  // each app token and no read tool works.
  test("reads a GitHub App key that signs what its public half verifies", () => {
    const app = loadConfig({ ...base, ...githubApp }).githubApp
    if (app === undefined) throw new Error("expected the GitHub App group")
    expect(app.appId).toBe(123456)
    const data = Buffer.from("app token")
    const signature = sign("RSA-SHA256", data, app.privateKey)
    expect(verify("RSA-SHA256", data, appKeys.publicKey, signature)).toBe(true)
    expect(loadConfig(base).githubApp).toBeUndefined()
  })

  // Bug: the service starts with a key that cannot sign RS256, and the owner
  // learns it only when a check fails and the run cannot read it.
  test.each([
    ["a PEM file that is not in base64", appKeys.privateKey],
    ["a cut value", base64(appKeys.privateKey).slice(0, 400)],
    ["the public key", base64(appKeys.publicKey)],
    [
      "a key that is not RSA",
      base64(
        generateKeyPairSync("ec", {
          namedCurve: "prime256v1",
          publicKeyEncoding: { type: "spki", format: "pem" },
          privateKeyEncoding: { type: "pkcs8", format: "pem" },
        }).privateKey,
      ),
    ],
  ])("rejects %s as the GitHub App key, without the value", (_, value) => {
    const error = failure({
      ...base,
      ...githubApp,
      GITHUB_APP_PRIVATE_KEY: value,
    })
    expect(error.variables).toEqual(["GITHUB_APP_PRIVATE_KEY"])
    // No line of the value, and so no part of the key, is in the message.
    for (const line of value.split("\n").filter((line) => line !== "")) {
      expect(error.message).not.toContain(line.slice(0, 40))
    }
  })

  // Bug: the build log tool gets no token, or the account id as its token.
  test("reads the Cloudflare Builds group", () => {
    expect(
      loadConfig({ ...base, ...cloudflareBuilds }).cloudflareBuilds,
    ).toEqual({ token: "builds-token-secret", accountId: "example-account" })
    expect(loadConfig(base).cloudflareBuilds).toBeUndefined()
  })

  test("treats empty values as absent", () => {
    const config = loadConfig({
      ...base,
      DATA_DIR: "",
      LIVE_RUN_LIMIT: "",
      ANTHROPIC_API_KEY: "",
      SMTP_HOST: "",
    })
    expect(config.dataDir).toBe("./data")
    expect(config.liveRunLimit).toBe(4)
    expect(config.apiKey).toBeUndefined()
    expect(config.mail).toBeUndefined()
  })

  test("reads one webhook secret per agent id", () => {
    const config = loadConfig({
      ...base,
      WEBHOOK_SECRET_DAILY_DIGEST: "s1",
      WEBHOOK_SECRET_PR_WATCHER: "s2",
      WEBHOOK_SECRET_EMPTY: "",
    })
    expect(config.webhookSecrets).toEqual({
      "daily-digest": "s1",
      "pr-watcher": "s2",
    })
  })

  test("names each missing required variable", () => {
    const error = failure({})
    expect(error.variables).toEqual(["DATABASE_URL", "PUBLIC_ORIGIN"])
  })

  test.each([
    ["LIVE_RUN_LIMIT", "10"],
    ["LIVE_RUN_LIMIT", "2.5"],
    ["PLAN_CEILING", "1.5"],
    ["AGENT_PLAN_USD_PER_WEEK", "0"],
    ["PUBLIC_ORIGIN", "tiller.example.com"],
    ["DATABASE_URL", "not a url"],
    // Bug: a delay of 0 makes the puller use up the API rate limit.
    ["RELAY_POLL_SECONDS", "0"],
    ["RELAY_POLL_SECONDS", "3601"],
    ["RELAY_POLL_SECONDS", "2.5"],
    // Bug: a token that a caller can guess, or that no header can hold.
    ["TICKETS_API_TOKEN", "0123456789abcdef"],
    ["TICKETS_API_TOKEN", "a long token with spaces in the value"],
    ["RUNS_API_TOKEN", "0123456789abcdef"],
    // Bug: a host name or a range on the list trusts no peer, or the wrong one.
    ["TRUSTED_PEERS", "proxy.example.com"],
    ["TRUSTED_PEERS", "10.0.1.0/24"],
  ])("rejects %s=%s by name", (name, value) => {
    const error = failure({ ...base, [name]: value })
    expect(error.variables).toEqual([name])
    expect(error.message).toContain(name)
  })

  test("a half-set mail or push group names the missing variables", () => {
    expect(
      failure({ ...base, SMTP_HOST: "smtp.example.com", SMTP_PORT: "587" })
        .variables,
    ).toEqual(["SMTP_USER", "SMTP_PASSWORD", "MAIL_FROM", "MAIL_TO"])
    expect(failure({ ...base, VAPID_PUBLIC_KEY: "k" }).variables).toEqual([
      "VAPID_PRIVATE_KEY",
      "VAPID_SUBJECT",
    ])
  })

  // Bug: one relay value is missing, the service starts with no puller and
  // says nothing, and the webhooks wait in the queue.
  test("a half-set relay group names the missing variables", () => {
    expect(
      failure({ ...base, CLOUDFLARE_RELAY_QUEUE_ID: "example-queue" })
        .variables,
    ).toEqual(["CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN", "CLOUDFLARE_ACCOUNT_ID"])
  })

  // The account id is shared, so alone it turns on neither the relay nor the
  // build log, and a missing one is named once for both.
  test("the shared Cloudflare account id is asked for only by a group that is set", () => {
    const config = loadConfig({ ...base, CLOUDFLARE_ACCOUNT_ID: "example" })
    expect(config.relay).toBeUndefined()
    expect(config.cloudflareBuilds).toBeUndefined()
    expect(
      failure({
        ...base,
        CLOUDFLARE_RELAY_QUEUE_ID: "example-queue",
        CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: "queue-token-secret",
        CLOUDFLARE_BUILDS_READ_TOKEN: "builds-token-secret",
      }).variables,
    ).toEqual(["CLOUDFLARE_ACCOUNT_ID"])
  })

  // Bug: the client id of the App goes in as its id, and the start says
  // nothing.
  test("a GitHub App id that is not a whole number fails by name", () => {
    const error = failure({
      ...base,
      ...githubApp,
      GITHUB_APP_ID: "Iv1.example",
    })
    expect(error.variables).toEqual(["GITHUB_APP_ID"])
    expect(error.message).not.toContain("Iv1.example")
  })

  // Bug: a placeholder id of 0 passes the start, and each read tool fails in
  // the middle of a run.
  test("a GitHub App id of 0 fails by name", () => {
    expect(
      failure({ ...base, ...githubApp, GITHUB_APP_ID: "0" }).variables,
    ).toEqual(["GITHUB_APP_ID"])
  })

  // Bug: one of the two App values is missing, the service starts, and each
  // read tool fails in the middle of a run.
  test("a half-set GitHub App group names the missing variable", () => {
    expect(failure({ ...base, GITHUB_APP_ID: "123456" }).variables).toEqual([
      "GITHUB_APP_PRIVATE_KEY",
    ])
    expect(
      failure({
        ...base,
        GITHUB_APP_PRIVATE_KEY: githubApp.GITHUB_APP_PRIVATE_KEY,
      }).variables,
    ).toEqual(["GITHUB_APP_ID"])
  })

  // Bug: one of the two values is missing, the service starts, and the build
  // log tool fails in the middle of a run.
  test("a half-set Cloudflare Builds group names the missing variable", () => {
    expect(
      failure({ ...base, CLOUDFLARE_BUILDS_READ_TOKEN: "builds-token-secret" })
        .variables,
    ).toEqual(["CLOUDFLARE_ACCOUNT_ID"])
  })

  test("a secret value never appears in an error message", () => {
    const secrets = [
      "pw-secret-db",
      "smtp-secret-value",
      "private-key-secret",
      "token-secret",
      "hook-secret",
      "queue-token-secret",
      "builds-token-secret",
      "app-key-secret",
    ]
    const errors = [
      failure({
        DATABASE_URL: `not a url ${secrets[0]}`,
        PUBLIC_ORIGIN: "https://tiller.example.com",
        SMTP_PASSWORD: secrets[1],
        VAPID_PRIVATE_KEY: secrets[2],
        CLAUDE_CODE_OAUTH_TOKEN: secrets[3],
        WEBHOOK_SECRET_DAILY_DIGEST: secrets[4],
        LIVE_RUN_LIMIT: secrets[3],
        LISTEN_PORT: secrets[0],
        CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: secrets[5],
        RELAY_POLL_SECONDS: secrets[5],
        CLOUDFLARE_BUILDS_READ_TOKEN: secrets[6],
        GITHUB_APP_ID: secrets[7],
        GITHUB_APP_PRIVATE_KEY: secrets[7],
      }),
    ]
    for (const error of errors) {
      for (const secret of secrets) {
        expect(error.message).not.toContain(secret)
        expect(JSON.stringify(error.variables)).not.toContain(secret)
      }
    }
    expect(errors[0]?.variables).toContain("DATABASE_URL")
  })

  test("accepts an origin in any case or with the default port", () => {
    expect(
      loadConfig({ ...base, PUBLIC_ORIGIN: "https://Example.com" })
        .publicOrigin,
    ).toBe("https://example.com")
    expect(
      loadConfig({ ...base, PUBLIC_ORIGIN: "https://example.com:443/" })
        .publicOrigin,
    ).toBe("https://example.com")
    expect(
      loadConfig({ ...base, PUBLIC_ORIGIN: "http://127.0.0.1:3000" })
        .publicOrigin,
    ).toBe("http://127.0.0.1:3000")
  })

  // A browser drops the Secure `__Host-` cookie of the sign-in on such an
  // origin, so no device could sign in.
  test("refuses an http origin on a host that is not loopback", () => {
    const error = failure({ ...base, PUBLIC_ORIGIN: "http://example.com:8080" })
    expect(error.variables).toEqual(["PUBLIC_ORIGIN"])
    expect(error.message).toContain("https")
  })

  test("rejects an origin with a path or credentials", () => {
    const cases: [string, string][] = [
      ["https://example.com/app", "path"],
      ["https://user:pw-secret@example.com", "credentials"],
    ]
    for (const [value, word] of cases) {
      const error = failure({ ...base, PUBLIC_ORIGIN: value })
      expect(error.variables).toEqual(["PUBLIC_ORIGIN"])
      expect(error.message).toContain(word)
      expect(error.message).not.toContain("pw-secret")
    }
  })

  test("a webhook secret name that is no agent id is a config error", () => {
    for (const name of ["WEBHOOK_SECRET_DAILY__DIGEST"]) {
      const error = failure({ ...base, [name]: "hook-secret" })
      expect(error.variables).toEqual([name])
      expect(error.message).not.toContain("hook-secret")
    }
  })
})
