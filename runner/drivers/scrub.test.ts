import { expect, test } from "bun:test"

import { hideSecrets, scrubSecrets, secretForms, secretsOf } from "./scrub"

// Bug risk: the stderr tail of an agent goes into a failure line that the
// owner can share, and the agent gets the keys of the runner.
test("the stderr tail of an ACP agent shows no key of the runner or the agent", () => {
  const tail = [
    "401: bad key sk-test-runner-0123456789",
    "using token agent-own-secret-value",
    "HOME is /home/user, PATH=/usr/bin:/bin",
    "mail login smtp-pass-0123456789 and pat-github-0123456789",
    "remote https://ghp_tokenvalue1234567@github.com/o/r.git",
    "db postgres://app:hunter2hunter2@db.example.com/main",
    "proxy -https://u:dashpass99@proxy.example.com",
    "remote ssh://git@github.com/o/r.git",
  ].join("\n")
  const clean = scrubSecrets(
    tail,
    {
      OPENAI_API_KEY: "sk-test-runner-0123456789",
      HOME: "/home/user",
      PATH: "/usr/bin:/bin",
      GH_TOKEN: "short",
      SMTP_PASS: "smtp-pass-0123456789",
      GITHUB_PAT: "pat-github-0123456789",
    },
    { AGENT_CONFIG: "agent-own-secret-value" },
  )
  expect(clean).not.toContain("sk-test-runner")
  expect(clean).not.toContain("agent-own-secret")
  expect(clean).not.toContain("smtp-pass")
  expect(clean).not.toContain("pat-github")
  expect(clean).not.toContain("ghp_tokenvalue")
  expect(clean).not.toContain("hunter2")
  expect(clean).toContain("postgres://app:[redacted]@db.example.com")
  expect(clean).not.toContain("dashpass99")
  expect(clean).toContain("ssh://git@github.com")
  expect(clean).toContain("/home/user")
  expect(clean).toContain("/usr/bin:/bin")
})

// Bug: the name of an author and the word "production" became [redacted] in
// the stored output of each command, where no one can get them back.
test("only a value that can be a secret counts as one", () => {
  // A key in the path of a URL.
  const hook = "https://hooks.example.com/services/T00/B00/aB3dE6gH9jK2mN5pQ8rS"
  const hexKey = "https://a.example.com/k/0123456789abcdef0123456789abcdef"
  const env: [string, string, string[]][] = [
    ["GIT_AUTHOR_NAME", "Robin Example", []],
    ["KEYBOARD_LAYOUT", "us-international", []],
    ["AUTH_METHOD", "private_key_jwt", []],
    ["AUTH_URL", "https://login.example.com/oauth", []],
    [
      "AUTH_URL",
      "https://app:demo-pw-4471@example.com/?id=demo-id-9182&t=ab12cd",
      ["demo-pw-4471", "demo-id-9182", "t=ab12cd"],
    ],
    ["AUTH_URL", hook, [hook]],
    ["AUTH_URL", hexKey, [hexKey]],
    ["AUTH_URL", `${hexKey}?v=2`, [`${hexKey}?v=2`]],
    ["AUTHORIZATION", "Bearer demo-4471", ["Bearer demo-4471"]],
    ["AUTHOR_TOKEN", "demo-id-4471", ["demo-id-4471"]],
  ]
  for (const [name, value, secrets] of env) {
    expect(secretsOf({ [name]: value }), name).toEqual(secrets)
  }
  const own: [string, string, boolean][] = [
    ["NODE_ENV", "production", false],
    ["PORT_RANGE", "40001234", false],
    ["LOG_DIR", "/home/user/logs", false],
    ["BASE_URL", "https://api.example.com/v1", false],
    ["BASE_URL", "https://api.example.com/v1?id=demo-id-4471", true],
    ["HOOK", "https://example.com/T00/aB3dE6gH9jK2mN5pQ8", true],
    ["HOOK", hook, true],
    ["HOOK", hexKey, true],
    ["ODD", "q8Zr2LmWx7TvPk", true],
    ["ODD", "AbCdEfGhIjKlMn", true],
    ["API_KEY", "production", true],
  ]
  for (const [name, value, hidden] of own) {
    expect(secretsOf({}, { [name]: value }).includes(value), value).toBe(hidden)
  }
})

// Bug: a line of a key that holds only letters read as a common word, and one
// that starts with a slash read as a path. Each stayed in view when a progress
// line changed another line of the key.
test("a line of a key that looks like a word or a path does not show", () => {
  const first = "ab12CD34ef56GH78"
  const block = (body: string) =>
    `-----BEGIN KEY-----\n${body}\n-----END KEY-----`
  const shown = (key: string) => {
    const output = `${key.replace(first, `${first}\r50% done`)}\nREADY`
    return hideSecrets(output, secretForms([key]))
  }
  for (const line of ["kdrvvvpkqwma", "Snoyuddwwbimk", "/hBY2biq"]) {
    const clean = shown(block(`${first}\n${line}`))
    expect(clean).not.toContain(line)
    // The lines that name the key stay.
    expect(clean).toContain("-----BEGIN KEY-----")
  }
  // A key with no header has only its form to tell it from a common word.
  for (const line of ["QWMZKRTVPLXC", "/+RNt0gNopewG1"]) {
    expect(shown(`${first}\n${line}`)).not.toContain(line)
  }
  // A word outside the key block names no part of the key.
  const file = `production\n${block(first)}\n/usr/local/bin`
  expect(hideSecrets("production\n/usr/local/bin", secretForms([file]))).toBe(
    "production\n/usr/local/bin",
  )
})

// Bug: a key that a variable holds on one line, with `\n` for each line break,
// showed all of its lines when a command printed it with real line breaks.
test("a key on one line does not show when a command prints its line breaks", () => {
  const lines = ["ab12CD34ef56GH78", "kdrvvvpkqwma"]
  const key = `-----BEGIN KEY-----\n${lines.join("\n")}\n-----END KEY-----\n`
  for (const held of [
    key.replaceAll("\n", "\\n"),
    key.replaceAll("\n", "\\r\\n"),
    JSON.stringify({ type: "service_account", private_key: key }),
  ]) {
    const clean = hideSecrets(`${key}READY`, secretForms([held]))
    for (const line of lines) expect(clean).not.toContain(line)
    expect(clean).toContain("READY")
  }
})

// Bug: the lines of each value with `\n` counted, so a config that names files
// hid those names in the output of every command.
test("the lines of a value with no key block stay in view", () => {
  const names = "README.md\npackage.json\nbuild-output\n\n\n\n\n\n"
  const config = JSON.stringify({ instructions: `Read first:\n${names}` })
  const greeting = `Hello\n${names}`.replaceAll("\n", "\\n")
  const blank = "\\n".repeat(5)
  const forms = secretForms([config, greeting, blank])
  expect(hideSecrets(names, forms)).toBe(names)
})
