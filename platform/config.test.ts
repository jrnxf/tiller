import { describe, expect, test } from "bun:test"

import { ConfigError, loadConfig } from "./config"

const base = {
  DATABASE_URL: "postgres://user:pw-secret@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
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
  test("reads the push group from its variables", () => {
    const config = loadConfig({ ...base, ...push })
    expect(config.push).toEqual({
      publicKey: "public-key",
      privateKey: "private-key-secret",
      subject: "mailto:owner@example.com",
    })
  })

  // Bug: the owner sets the three relay values and the puller gets no queue,
  // the wrong token or no delay between two pulls.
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

  test("treats empty values as absent", () => {
    const config = loadConfig({
      ...base,
      DATA_DIR: "",
      SANDBOX_MIN_FREE_DISK_GB: "",
      VAPID_PUBLIC_KEY: "",
    })
    expect(config.dataDir).toBe("./data")
    expect(config.minFreeDiskGb).toBe(4)
    expect(config.push).toBeUndefined()
  })

  test("names each missing required variable", () => {
    const error = failure({})
    expect(error.variables).toEqual(["DATABASE_URL", "PUBLIC_ORIGIN"])
  })

  test.each([
    ["LISTEN_PORT", "70000"],
    ["SANDBOX_MIN_FREE_DISK_GB", "2.5"],
    ["PUBLIC_ORIGIN", "tiller.example.com"],
    ["DATABASE_URL", "not a url"],
    // Bug: a delay of 0 makes the puller use up the API rate limit.
    ["RELAY_POLL_SECONDS", "0"],
    ["RELAY_POLL_SECONDS", "3601"],
    ["RELAY_POLL_SECONDS", "2.5"],
    // Bug: a token that a caller can guess, or that no header can hold.
    ["RUNS_API_TOKEN", "0123456789abcdef"],
    ["RUNS_API_TOKEN", "a long token with spaces in the value"],
    // Bug: a host name or a range on the list trusts no peer, or the wrong one.
    ["TRUSTED_PEERS", "proxy.example.com"],
    ["TRUSTED_PEERS", "10.0.1.0/24"],
  ])("rejects %s=%s by name", (name, value) => {
    const error = failure({ ...base, [name]: value })
    expect(error.variables).toEqual([name])
    expect(error.message).toContain(name)
  })

  test("a half-set push group names the missing variables", () => {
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

  // Bug: a host that set the account id for the build log of an older
  // version, with no relay, does not start after the update.
  test("the Cloudflare account id alone turns no group on", () => {
    const config = loadConfig({
      ...base,
      CLOUDFLARE_ACCOUNT_ID: "example",
      CLOUDFLARE_BUILDS_READ_TOKEN: "builds-token-secret",
    })
    expect(config.relay).toBeUndefined()
    expect(
      failure({
        ...base,
        CLOUDFLARE_RELAY_QUEUE_ID: "example-queue",
        CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: "queue-token-secret",
      }).variables,
    ).toEqual(["CLOUDFLARE_ACCOUNT_ID"])
  })

  test("a secret value never appears in an error message", () => {
    const secrets = [
      "pw-secret-db",
      "private-key-secret",
      "runs-token-secret",
      "queue-token-secret",
    ]
    const errors = [
      failure({
        DATABASE_URL: `not a url ${secrets[0]}`,
        PUBLIC_ORIGIN: "https://tiller.example.com",
        VAPID_PRIVATE_KEY: secrets[1],
        RUNS_API_TOKEN: secrets[2],
        LISTEN_PORT: secrets[0],
        CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: secrets[3],
        RELAY_POLL_SECONDS: secrets[3],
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
})
