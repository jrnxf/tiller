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

/** A part of a text, from `start` up to `end`. */
type Span = { start: number; end: number }

/**
 * Where complete secrets stand in a text, in order. Secrets that overlap
 * give one span: `ab-cd-ab` stands two times in `ab-cd-ab-cd-ab`, and a
 * replace of only the first one leaves the end of the second.
 */
export function secretSpans(text: string, secrets: readonly string[]): Span[] {
  const found: Span[] = []
  for (const secret of secrets) {
    for (let start = text.indexOf(secret); start >= 0;) {
      // The last one that starts inside this one. The ones between add
      // nothing, so a long run of one character stays linear.
      let last = start
      for (let more = true; more;) {
        const next = text.lastIndexOf(secret, last + secret.length - 1)
        more = next > last
        last = next
      }
      const end = last + secret.length
      found.push({ start, end })
      start = text.indexOf(secret, end)
    }
  }
  const spans: Span[] = []
  for (const span of found.toSorted((a, b) => a.start - b.start)) {
    const before = spans.at(-1)
    if (before !== undefined && span.start < before.end) {
      before.end = Math.max(before.end, span.end)
    } else {
      spans.push(span)
    }
  }
  return spans
}

/** As `scrubSecrets`, for the values of `secretsOf`. */
export function scrubValues(text: string, secrets: readonly string[]): string {
  let clean = ""
  let from = 0
  for (const { start, end } of secretSpans(text, secrets)) {
    clean += `${text.slice(from, start)}[redacted]`
    from = end
  }
  clean += text.slice(from)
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
