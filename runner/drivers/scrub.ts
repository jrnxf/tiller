// Secrets leave the error text of an agent before it goes into a thread
// line that the owner can share. The ACP driver scrubs the stderr tail of
// its agent, and the Claude driver scrubs the failure of Claude Code.

/**
 * A name of an environment key that holds a secret, as `GEMINI_API_KEY`.
 * `PASS` also takes PASSWORD and PASSWD. `PAT` must stand as a word of the
 * name, as `GITHUB_PAT`, so that `PATH` stays.
 */
const secretName =
  /KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|COOKIE|DSN|(^|_)PAT($|_)/i

// The user part of a URL, as `postgres://user:password@host` or a git
// remote with a token in it. The scheme takes 32 characters at most, so
// a long run of word characters stays linear.
const urlUser = /([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s:/@]*)(:[^\s@/]*)?@/gi

// User names that name no one, as in `ssh://git@github.com`, stay.
const plainUsers = new Set(["git", "anonymous"])

/**
 * The secrets that an agent can repeat: each value of its own env, and each
 * value of a runner key whose name names a secret. The longest is first, so
 * a value inside another does not leave a part of the other.
 */
export function secretsOf(
  env: Readonly<Record<string, string | undefined>>,
  own: Readonly<Record<string, string>> = {},
): string[] {
  const values = new Set<string>()
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && secretName.test(name)) values.add(value)
  }
  for (const value of Object.values(own)) values.add(value)
  // A short value matches common words, so only a value of 8 characters
  // or more is removed.
  return [...values]
    .filter((value) => value.length >= 8)
    .toSorted((a, b) => b.length - a.length)
}

/**
 * Removes secrets from the stderr tail of an agent before it goes into a
 * thread line that the owner can share. The agent gets the environment of
 * the runner, so its errors can repeat a key. The password of each URL goes
 * too, whatever the key, or the whole user part when it has no password.
 */
export function scrubSecrets(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
  own: Readonly<Record<string, string>> = {},
): string {
  return scrubValues(text, secretsOf(env, own))
}

/** As `scrubSecrets`, for the values of `secretsOf`. */
export function scrubValues(text: string, secrets: readonly string[]): string {
  let clean = text
  for (const secret of secrets) clean = clean.replaceAll(secret, "[redacted]")
  // A password goes and its user name stays. A user part with no password
  // can be a token, as `https://<token>@host`, so all of it goes.
  return clean.replaceAll(
    urlUser,
    (_, scheme: string, user: string, password?: string) =>
      password !== undefined
        ? `${scheme}${user}:[redacted]@`
        : plainUsers.has(user)
          ? `${scheme}${user}@`
          : `${scheme}[redacted]@`,
  )
}
