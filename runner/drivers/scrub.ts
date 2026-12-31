// Secrets leave each text of a command or an agent error before it goes into
// a thread, which the owner can share: the output of a command, live
// (`live-output.ts`) and final (`hideSecrets`), the stderr tail of an ACP
// agent, and the failure of Claude Code. The agent keeps its own text.
import { plainText } from "@jrnxf/tiller/chat/protocol"

/**
 * A name of an environment key that holds a secret, as `GEMINI_API_KEY`.
 * `PASS` also takes PASSWORD and PASSWD. `PAT` must stand as a word of the
 * name, as `GITHUB_PAT`, so that `PATH` stays.
 */
const secretName =
  /KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|COOKIE|DSN|(^|_)PAT($|_)/i

// The user part of a URL, as `postgres://user:password@host` or a git
// remote with a token in it. The scheme takes 32 characters at most and
// stands behind the match, so a long run of characters is read one time.
const urlUser = /(?<=[a-z][a-z0-9+.-]{0,31}:\/\/)([^\s:/@]*)(:[^\s@/]*)?@/gi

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
  return clean.replaceAll(urlUser, (_, user: string, password?: string) =>
    password !== undefined
      ? `${user}:[redacted]@`
      : plainUsers.has(user)
        ? `${user}@`
        : "[redacted]@",
  )
}

/**
 * The secrets, and each one as an output can write it. The plain text has a
 * key with Windows line ends without its carriage returns, and a JSON text
 * has a quote, a backslash and a line break as an escape. The longest is
 * first.
 */
export function secretForms(secrets: readonly string[]): string[] {
  const plain = secrets.map(plainText).filter((one) => one.length >= 8)
  const all = [...secrets, ...plain]
  const json = all.map((one) => JSON.stringify(one).slice(1, -1))
  return [...new Set([...all, ...json])].toSorted((a, b) => b.length - a.length)
}

/**
 * The shortest part of a secret that counts at a cut, as in the redact of the
 * thread token.
 */
export const PIECE_CHARS = 6

/** Where a secret starts that the text ends in the middle of, or its length. */
export function pieceAt(
  text: string,
  secrets: readonly string[],
  shortest: number,
): number {
  let piece = text.length
  if (text.length < shortest) return piece
  // The search for the end of the text keeps a long secret fast.
  const tail = text.slice(-shortest)
  for (const secret of secrets) {
    let at = secret.length - shortest
    while (at > 0) {
      at = secret.lastIndexOf(tail, at - 1)
      if (at < 0) break
      const length = at + shortest
      if (!text.endsWith(secret.slice(0, length))) continue
      piece = Math.min(piece, text.length - length)
      break
    }
  }
  return piece
}

/** Where a secret ends that the text starts in the middle of, or 0. */
function pieceEnd(text: string, secrets: readonly string[]): number {
  let piece = 0
  if (text.length < PIECE_CHARS) return piece
  const head = text.slice(0, PIECE_CHARS)
  for (const secret of secrets) {
    let at = secret.indexOf(head, 1)
    while (at > 0 && !text.startsWith(secret.slice(at))) {
      at = secret.indexOf(head, at + 1)
    }
    if (at > 0) piece = Math.max(piece, secret.length - at)
  }
  return piece
}

// Where an agent cut an output before it gave it to tiller. OpenCode 1.18.32
// keeps the end, with its mark in front. Claude Code 2.1.332 keeps the start,
// or the start and the end with its mark between them.
const agentCut =
  /^\.\.\.(?:output truncated\.\.\.\n\nFull output saved to: [^\n]*)?\n\n|\n\[… [^\]\n]* omitted …\]\n|\n\.\.\.\n(?=<\/persisted-output>)/g

/** Removes the part of a secret that stands at each cut of an agent. */
function hideCutPieces(text: string, secrets: readonly string[]): string {
  let clean = ""
  let from = 0
  for (const { index, 0: mark } of text.matchAll(agentCut)) {
    const before = text.slice(from, index)
    const start = pieceAt(before, secrets, PIECE_CHARS)
    clean += before.slice(0, start)
    if (start < before.length) clean += "[redacted]"
    clean += mark
    from = index + mark.length
    const rest = pieceEnd(text.slice(from), secrets)
    if (rest > 0) clean += "[redacted]"
    from += rest
  }
  return clean + text.slice(from)
}

// A character of the terminal codes that `plainText` takes out, or the JSON
// escape of one.
// oxlint-disable-next-line no-control-regex -- these are the characters to find
const codes = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|\\u001b/i

/**
 * The final output of a command with no secret in it. `secrets` comes from
 * `secretForms`. `cut` says that the start of the output is gone, so it can
 * start inside a secret of more lines.
 *
 * An output with no secret stays as it is. Terminal codes can split a secret,
 * and then the reader still sees all of it. Such an output becomes its plain
 * text, as a command shows live.
 */
export function hideSecrets(
  text: string,
  secrets: readonly string[],
  cut = false,
): string {
  const start = cut ? pieceEnd(text, secrets) : 0
  const whole = start > 0 ? `[redacted]${text.slice(start)}` : text
  // First the text as it came: a code can take the first letter of a secret.
  const raw = hideCutPieces(scrubValues(whole, secrets), secrets)
  if (!codes.test(raw)) return raw
  const decoded = raw.replaceAll(/\\u001b/gi, "\u001b")
  const plain = plainText(decoded)
  const hidden = scrubValues(plain, secrets)
  if (hidden !== plain) return hidden
  // A progress line keeps only its last state in the plain text. A split
  // secret in a state before it is still in the output.
  const states = plainText(decoded.replaceAll("\r", ""))
  return scrubValues(states, secrets) === states ? raw : hidden
}
