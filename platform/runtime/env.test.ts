import { describe, expect, test } from "bun:test"

import { buildChildEnv, MissingCredentialError } from "./env"

const planToken = "plan-token-value-for-tests"
const apiKey = "api-key-value-for-tests"
const configDir = "/home/user/data/claude-config"

// A process env as the service could see it: the allowlisted names, the
// credentials, and the variables that must not pass.
const source = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/user",
  LANG: "en_US.UTF-8",
  TZ: "Etc/UTC",
  HTTPS_PROXY: "http://192.0.2.10:3128",
  CLAUDE_CODE_OAUTH_TOKEN: planToken,
  ANTHROPIC_API_KEY: apiKey,
  CLAUDE_CONFIG_DIR: "/home/user/.claude",
  CLAUDE_CODE_USE_BEDROCK: "1",
  ANTHROPIC_BASE_URL: "https://example.com",
  ANTHROPIC_AUTH_TOKEN: "another-secret",
  anthropic_model: "lowercase-is-also-blocked",
  DATABASE_URL: "postgres://user:secret@192.0.2.1/tiller",
  SMTP_PASSWORD: "mail-secret",
  VAPID_PRIVATE_KEY: "push-secret",
  WEBHOOK_SECRET_DAILY_DIGEST: "hook-secret",
}

const credentials = { planToken, apiKey }

function claudeNames(env: Record<string, string>): string[] {
  return Object.keys(env)
    .filter((name) => /^(claude|anthropic)/i.test(name))
    .toSorted()
}

describe("buildChildEnv", () => {
  test("the API pool gets only the API key and the config dir", () => {
    const env = buildChildEnv({ pool: "api", credentials, configDir, source })
    expect(claudeNames(env)).toEqual(["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"])
    expect(env.ANTHROPIC_API_KEY).toBe(apiKey)
  })

  test("only allowlisted names pass from the source", () => {
    const env = buildChildEnv({ pool: "plan", credentials, configDir, source })
    expect(env).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/home/user",
      LANG: "en_US.UTF-8",
      TZ: "Etc/UTC",
      HTTPS_PROXY: "http://192.0.2.10:3128",
      CLAUDE_CODE_OAUTH_TOKEN: planToken,
      CLAUDE_CONFIG_DIR: configDir,
    })
  })

  test("the credential comes from the config, not from the source", () => {
    const env = buildChildEnv({
      pool: "api",
      credentials: { apiKey: "from-config" },
      configDir,
      source,
    })
    expect(env.ANTHROPIC_API_KEY).toBe("from-config")
  })

  test.each([
    ["plan", "CLAUDE_CODE_OAUTH_TOKEN", { apiKey }, planToken],
    ["api", "ANTHROPIC_API_KEY", { planToken }, apiKey],
  ] as const)(
    "a missing credential of the %s pool names the variable and holds no value",
    (pool, variable, credentials) => {
      let caught: unknown
      try {
        buildChildEnv({ pool, credentials, configDir, source })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(MissingCredentialError)
      const error = caught as MissingCredentialError
      expect(error.variable).toBe(variable)
      expect(error.message).toContain(variable)
      expect(error.message).toContain(`${pool} pool`)
      for (const secret of Object.values(source)) {
        expect(error.message).not.toContain(secret)
      }
    },
  )

  test("an empty credential counts as missing", () => {
    expect(() =>
      buildChildEnv({
        pool: "plan",
        credentials: { planToken: "" },
        configDir,
        source,
      }),
    ).toThrow(MissingCredentialError)
  })

  test("the config dir must be absolute", () => {
    expect(() =>
      buildChildEnv({
        pool: "plan",
        credentials,
        configDir: "data/claude-config",
        source,
      }),
    ).toThrow("absolute")
  })
})
