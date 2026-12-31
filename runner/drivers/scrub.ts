// Secrets leave each text of a command or an agent error before it goes into
// a thread, which the owner can share: the output of a command, live
// (`live-output.ts`) and final (`hideSecrets`), the stderr tail of an ACP
// agent, and the failure of Claude Code. The agent keeps its own text.
import { controls, plainText, sequences } from "@jrnxf/tiller/chat/protocol"

/**
 * A name of an environment key that holds a secret, as `GEMINI_API_KEY`.
 * `PASS` also takes PASSWORD and PASSWD. `PAT` must stand as a word of the
 * name, as `GITHUB_PAT`, so that `PATH` stays.
 */
const secretWord =
  /KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|COOKIE|DSN|(^|_)PAT($|_)/i

// The parts of a name that hold a secret word and name no secret, as in
// `GIT_AUTHOR_NAME`. `AUTHORIZATION` is not one of them.
const plainWords = /AUTHORS?(?![A-Z])|KEYBOARD|AUTH_(?:METHOD|URL)(?![A-Z\d])/gi
const urlName = /AUTH_URL(?![A-Z\d])/i

function isSecretName(name: string): boolean {
  return secretWord.test(name.replaceAll(plainWords, ""))
}

// The user part of a URL, as `postgres://user:password@host` or a git
// remote with a token in it. The scheme takes 32 characters at most and
// stands behind the match, so a long run of characters is read one time.
const urlUser = /(?<=[a-z][a-z0-9+.-]{0,31}:\/\/)([^\s:/@]*)(:[^\s@/]*)?@/gi

// User names that name no one, as in `ssh://git@github.com`, stay.
const plainUsers = new Set(["git", "anonymous"])

const isUrl = (value: string) => /^[a-z][a-z\d+.-]*:\/\//i.test(value)

/**
 * Whether a value says that it is no secret: a number, a boolean, one word of
 * letters, a path, or a URL with no user, password and query. In doubt it is
 * one, as a word of mixed letters or a path with a random part in it.
 */
function looksPlain(value: string): boolean {
  if (/^[-+]?\d+(?:\.\d+)?$/.test(value)) return true
  if (/^(?:[a-z]+|[A-Z][a-z]*|[A-Z]+)$/.test(value)) return value.length <= 24
  const path = /^(?:\.{0,2}|~|[a-z]:)[\\/]/i.test(value)
  if (!path && !isUrl(value)) return false
  if (/[@?#=\n]/.test(value)) return false
  return !value
    .split(/[\\/:.]/)
    .some((part) => part.length >= 16 && /[a-z]/i.test(part) && /\d/.test(part))
}

/** A URL with no user and no query, or a value that is no URL. */
function barePath(value: string): string {
  if (!isUrl(value)) return value
  return value.replace(/\/\/[^/?#]*@/, "//").split(/[?#]/)[0] ?? ""
}

/**
 * The parts of a URL that can be a secret: its password, a user with no
 * password, and each value of its query.
 */
function urlSecrets(url: string): string[] {
  const user = /^[^/]*\/\/([^/?#]*)@/.exec(url)?.[1] ?? ""
  const colon = user.indexOf(":")
  const values = url
    .split(/[?&#]/)
    .slice(1)
    .map((pair) => {
      const value = pair.slice(pair.indexOf("=") + 1)
      // A common word stands in other text too. With its name it does not.
      return value.length < 8 || looksPlain(value) ? pair : value
    })
  const name = colon < 0 && !looksPlain(user) ? [user] : []
  return [...name, ...(colon < 0 ? [] : [user.slice(colon + 1)]), ...values]
}

/**
 * The secrets that an agent can repeat: each value of a runner key whose name
 * names a secret, and each value of its own env that has such a name or does
 * not look plain. The longest is first, so a value inside another does not
 * leave a part of the other.
 */
export function secretsOf(
  env: Readonly<Record<string, string | undefined>>,
  own: Readonly<Record<string, string>> = {},
): string[] {
  const values = new Set<string>()
  const add = (value: string, whole: boolean) => {
    if (whole) values.add(value)
    if (isUrl(value)) for (const part of urlSecrets(value)) values.add(part)
  }
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (isSecretName(name)) add(value, true)
    // The name of a URL is no reason to hide it, but a key in its path is. Its
    // user and its query count on their own.
    else if (urlName.test(name)) add(value, !looksPlain(barePath(value)))
  }
  for (const [name, value] of Object.entries(own)) {
    if (isSecretName(name) || !looksPlain(value)) add(value, true)
  }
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

/** Where a pattern matches in a text. */
function matchSpans(text: string, pattern: RegExp): Span[] {
  const spans: Span[] = []
  // A replace is faster than `matchAll` for many short matches.
  text.replaceAll(pattern, (match: string, start: number) => {
    spans.push({ start, end: start + match.length })
    return ""
  })
  return spans
}

/** A secret, ready for a search that reads each character once. */
type Pattern = {
  chars: Uint16Array
  /** For each character: how many up to it are also the start of the secret. */
  repeats: Int32Array
  /** The secret is read from its end. */
  back: boolean
}

function patternOf(secret: string, back = false): Pattern {
  const chars = new Uint16Array(secret.length)
  for (let at = 0; at < secret.length; at++) {
    chars[at] = secret.charCodeAt(back ? secret.length - 1 - at : at)
  }
  const repeats = new Int32Array(secret.length)
  let length = 0
  for (let at = 1; at < chars.length; at++) {
    while (length > 0 && chars[length] !== chars[at]) {
      length = repeats[length - 1] ?? 0
    }
    if (chars[length] === chars[at]) length += 1
    repeats[at] = length
  }
  return { chars, repeats, back }
}

// A secret that repeats more of its own start than this makes `indexOf` slow:
// it reads a long run of one character again from each place.
const REPEAT_CHARS = 64

/** As `indexOf` for each place, in one pass over the text. */
function repeatedSpans(text: string, { chars, repeats }: Pattern): Span[] {
  const spans: Span[] = []
  let length = 0
  for (let at = 0; at < text.length; at++) {
    const char = text.charCodeAt(at)
    while (length > 0 && chars[length] !== char) {
      length = repeats[length - 1] ?? 0
    }
    if (chars[length] === char) length += 1
    if (length < chars.length) continue
    const start = at + 1 - length
    const before = spans.at(-1)
    if (before !== undefined && start < before.end) before.end = at + 1
    else spans.push({ start, end: at + 1 })
    length = repeats[length - 1] ?? 0
  }
  return spans
}

/**
 * Where complete secrets stand in a text, in order. Secrets that overlap
 * give one span: `ab-cd-ab` stands two times in `ab-cd-ab-cd-ab`, and a
 * replace of only the first one leaves the end of the second.
 */
export function secretSpans(text: string, secrets: readonly string[]): Span[] {
  const found: Span[] = []
  for (const secret of secrets) {
    if (secret.length > REPEAT_CHARS) {
      const pattern = patternOf(secret)
      if (pattern.repeats.some((length) => length > REPEAT_CHARS)) {
        for (const span of repeatedSpans(text, pattern)) found.push(span)
        continue
      }
    }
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
  return merged(found)
}

/** The spans in order, with one span for those that overlap. */
function merged(found: readonly Span[]): Span[] {
  const spans: Span[] = []
  for (const { start, end } of found.toSorted((a, b) => a.start - b.start)) {
    const before = spans.at(-1)
    if (before !== undefined && start < before.end) {
      before.end = Math.max(before.end, end)
    } else {
      spans.push({ start, end })
    }
  }
  return spans
}

/**
 * Where the URLs of a text name a user. A password goes and its user name
 * stays. A user part with no password can be a token, as
 * `https://<token>@host`, so all of it goes.
 */
function urlSpans(text: string): Span[] {
  const spans: Span[] = []
  if (!text.includes("://")) return spans
  for (const match of text.matchAll(urlUser)) {
    const [whole, user = "", password] = match
    if (password === undefined && plainUsers.has(user)) continue
    const start = match.index + (password === undefined ? 0 : user.length + 1)
    const end = match.index + whole.length - 1
    if (start < end) spans.push({ start, end })
  }
  return spans
}

function hideSpans(text: string, spans: readonly Span[]): string {
  let clean = ""
  let from = 0
  for (const { start, end } of spans) {
    clean += `${text.slice(from, start)}[redacted]`
    from = end
  }
  return clean + text.slice(from)
}

/** As `scrubSecrets`, for the values of `secretsOf`. */
export function scrubValues(text: string, secrets: readonly string[]): string {
  const clean = hideSpans(text, secretSpans(text, secrets))
  return hideSpans(clean, urlSpans(clean))
}

// The base64 lines of a key that `looksPlain` takes for a word or a path: only
// capitals, or a slash at the start and a capital after it.
const keyLine = /^(?:[A-Z]{12,}|(?=.*[A-Z])\/[A-Za-z\d+/]{11,}={0,2})$/

/**
 * The lines of a secret that count on their own. In a key block, each line
 * between its header and its footer is a part of the key, also one that reads
 * as a word or a path. The header, the footer and any other line say what the
 * secret is when they have a space or look plain, so those do not count.
 */
function secretLines(secret: string): string[] {
  let inKey = false
  return secret.split("\n").flatMap((one) => {
    const line = one.trim()
    const begin = line.lastIndexOf("-----BEGIN ")
    const end = line.lastIndexOf("-----END ")
    if (begin >= 0 || end >= 0) inKey = begin > end
    else if (inKey) return [line]
    return keyLine.test(line) || (!/\s/.test(line) && !looksPlain(line))
      ? [line]
      : []
  })
}

/**
 * The secrets, and each one as an output can write it. The plain text has a
 * key with Windows line ends without its carriage returns, and a JSON text
 * has a quote, a backslash and a line break as an escape. The longest is
 * first.
 *
 * A variable often holds a key block on one line, with `\n` for each line break,
 * also as a part of a JSON text. A command that reads the key prints the line
 * breaks, so that form counts too. A value with no key block keeps its form: the
 * lines of a config or a greeting are names that other text holds.
 *
 * A progress line can write over one line of a key, so the lines of
 * `secretLines` count too.
 */
export function secretForms(secrets: readonly string[]): string[] {
  const values = secrets.flatMap((one) =>
    one.includes("-----BEGIN ") && one.includes("\\n")
      ? [one, one.replaceAll(/(?:\\r)?\\n/g, "\n")]
      : [one],
  )
  const plain = values.map(plainText)
  const lines = values.filter((one) => one.includes("\n")).flatMap(secretLines)
  const all = [
    ...values,
    ...[...plain, ...lines].filter((one) => one.length >= 8),
  ]
  const json = all.map((one) => JSON.stringify(one).slice(1, -1))
  return [...new Set([...all, ...json])].toSorted((a, b) => b.length - a.length)
}

/**
 * The shortest part of a secret that counts at a cut, as in the redact of the
 * thread token.
 */
export const PIECE_CHARS = 6

/**
 * How many characters at the end of a text are the start of a secret, but not
 * all of it. For a pattern from the end: how many at the start of the text are
 * the end of the secret. This is the match of Knuth, Morris and Pratt, so a
 * secret that repeats one character stays linear.
 */
function pieceChars(text: string, { chars, repeats, back }: Pattern): number {
  const max = chars.length - 1
  let length = 0
  for (let at = Math.min(text.length, max); at > 0; at--) {
    const char = text.charCodeAt(back ? at - 1 : text.length - at)
    while (length > 0 && (length === max || chars[length] !== char)) {
      length = repeats[length - 1] ?? 0
    }
    if (chars[length] === char) length += 1
  }
  return length
}

/** Where a secret starts that the text ends in the middle of, or its length. */
export function pieceAt(
  text: string,
  secrets: readonly string[],
  shortest: number,
): number {
  let piece = 0
  for (const secret of secrets) {
    piece = Math.max(piece, pieceChars(text, patternOf(secret)))
  }
  return text.length - (piece < shortest ? 0 : piece)
}

// Where an agent cut an output before it gave it to tiller. The marks are
// those in the programs of Claude Code 2.1.353, Codex 0.172.0 and OpenCode
// 1.18.32. Most are a note in brackets, which `cutWord` tells from other
// brackets. The rest have dots at both ends, or stand at the start or the end.
const cutMark = new RegExp(
  [
    /[[(](?:… ?)?[^[\]()\n…]{0,4096}(?: ?…)?[\])]/,
    /…(?:\d+ (?:chars|tokens)|output) truncated…/,
    /\.\.\. ?(?:\d+ (?:bytes|lines|chars)|(?:command )?output) (?:truncated|omitted)(?: for persistence|; full content saved to [^\n]{0,4096}?)? ?\.\.\.(?:\n\n(?:Full output saved to: [^\n]*|The tool call succeeded but the output was truncated\.[^\n]*\n[^\n]*))?/,
    /^\.\.\.\n\n/,
    /\n\.\.\.\n(?=<\/persisted-output>)/,
  ]
    .map((one) => one.source)
    .join("|"),
  "g",
)
const cutWord = /truncated|omitted|elided|cut here|^\s*\.\.\.\s*$/i

/** Each cut of an agent, with the dots and the line ends around its mark. */
function agentCuts(text: string): Span[] {
  const cuts: Span[] = []
  const around = /[\s.…]/
  let endCut = false
  for (const span of matchSpans(text, cutMark)) {
    const mark = text.slice(span.start, span.end)
    if (!cutWord.test(mark)) continue
    let { start, end } = span
    const before = cuts.at(-1)?.end ?? 0
    while (start > before && around.test(text.charAt(start - 1))) start -= 1
    while (end < text.length && around.test(text.charAt(end))) end += 1
    cuts.push({ start, end })
    endCut ||= mark.endsWith(" characters truncated]")
  }
  // Claude Code takes only the first 30,000 characters of a failed command,
  // and nothing says so at the end.
  if (endCut) cuts.push({ start: text.length, end: text.length })
  return cuts
}

/**
 * The parts of secrets that stand at each cut of an agent. `cut` says that the
 * start of the text is a cut too.
 */
function cutSpans(
  text: string,
  secrets: readonly string[],
  cut: boolean,
): Span[] {
  const marks = agentCuts(text)
  if (cut) marks.unshift({ start: 0, end: 0 })
  if (marks.length === 0) return []
  // The secrets that hold each run of `PIECE_CHARS`. Most cuts are not in a
  // secret, so most of them end at this look.
  type Holder = { start: Pattern; end: Pattern }
  const holders = new Map<string, Set<Holder>>()
  for (const secret of secrets) {
    const holder = { start: patternOf(secret), end: patternOf(secret, true) }
    for (let at = 0; at + PIECE_CHARS <= secret.length; at++) {
      const run = secret.slice(at, at + PIECE_CHARS)
      const same = holders.get(run)
      if (same === undefined) holders.set(run, new Set([holder]))
      else same.add(holder)
    }
  }
  const spans: Span[] = []
  let from = 0
  for (const [at, { start, end }] of marks.entries()) {
    const before = text.slice(from, start)
    for (const holder of holders.get(before.slice(-PIECE_CHARS)) ?? []) {
      const piece = pieceChars(before, holder.start)
      if (piece >= PIECE_CHARS) spans.push({ start: start - piece, end: start })
    }
    const after = text.slice(end, marks[at + 1]?.start)
    for (const holder of holders.get(after.slice(0, PIECE_CHARS)) ?? []) {
      const piece = pieceChars(after, holder.end)
      if (piece >= PIECE_CHARS) spans.push({ start: end, end: end + piece })
    }
    from = end
  }
  return spans
}

const terminalCodes = new RegExp(
  `(?:${sequences.source}|${controls.source})+`,
  "g",
)

/**
 * A text with some gaps taken out, and the way back to the whole text. Each
 * list of spans is in order with no overlap, as `merged` gives it, so one walk
 * over the gaps is enough.
 */
function without(text: string, gaps: readonly Span[]) {
  let plain = ""
  let from = 0
  // The length of the plain text in front of each gap.
  const lengths = gaps.map(({ start, end }) => {
    plain += text.slice(from, start)
    from = end
    return plain.length
  })
  plain += text.slice(from)
  return {
    plain,
    /** Spans of the plain text, in the text. */
    back(spans: readonly Span[]): Span[] {
      let next = 0
      const place = (at: number) => {
        while (next < gaps.length && (lengths[next] ?? 0) <= at) next += 1
        return at + (gaps[next - 1]?.end ?? 0) - (lengths[next - 1] ?? 0)
      }
      return spans.map(({ start, end }) => ({
        start: place(start),
        end: place(end - 1) + 1,
      }))
    },
    /** Spans of the text that take all of a gap or nothing of it. */
    whole(spans: readonly Span[]): Span[] {
      let next = 0
      // The gap around a place, or null when the place cuts no gap.
      const around = (at: number) => {
        while (next < gaps.length && (gaps[next]?.end ?? 0) <= at) next += 1
        const gap = gaps[next]
        return gap !== undefined && gap.start < at ? gap : null
      }
      return spans.map(({ start, end }) => ({
        start: around(start)?.start ?? start,
        end: around(end)?.end ?? end,
      }))
    },
  }
}

/** The part of each line that a progress line wrote over, as `plainText`. */
function overwritten(text: string): Span[] {
  const spans: Span[] = []
  let start = 0
  for (const line of text.split("\n")) {
    let end = line.length
    while (line[end - 1] === "\r") end -= 1
    const last = line.slice(0, end).lastIndexOf("\r") + 1
    if (last > 0) spans.push({ start, end: start + last })
    start += line.length + 1
  }
  return spans
}

/**
 * Where a secret of more lines stands in the text that a terminal ends with. A
 * progress line can stand between two lines of the secret, under the later one.
 */
function lastStateSpans(text: string, secrets: readonly string[]): Span[] {
  const lines = secrets.filter((secret) => secret.includes("\n"))
  if (lines.length === 0 || !text.includes("\r")) return []
  const last = plainText(text)
  if (!lines.some((secret) => last.includes(secret))) return []
  const codes = without(text, matchSpans(text, sequences))
  const states = without(codes.plain, overwritten(codes.plain))
  const plain = without(states.plain, matchSpans(states.plain, controls))
  return codes.back(states.back(plain.back(secretSpans(plain.plain, lines))))
}

// The JSON escape of a control character becomes that character. Zeros take
// its place in front of it, so each place in the text stays. A zero is a
// control character too. The end of a title is `ESC \`, and JSON writes that
// backslash two times.
const controlEscape = /\\u00(0[0-8b-f]|1[\da-f]|7f|[89][\da-f])(\\\\)?/gi
const decoded = (text: string) =>
  text.includes("\\u00")
    ? text.replaceAll(controlEscape, (_, code: string, slashes?: string) => {
        const control = String.fromCharCode(Number.parseInt(code, 16))
        if (slashes === undefined) return `\0\0\0\0\0${control}`
        return control === "\u001b"
          ? "\0\0\0\0\0\0\u001b\\"
          : `\0\0\0\0\0${control}${slashes}`
      })
    : text

/**
 * What `find` finds in the text as it is, and in the text with no terminal
 * codes. Both look at the same text, so what one finds never hides a part of
 * what the other must find. A carriage return is a code here, so each state of
 * a progress line counts.
 */
function findSpans(text: string, find: (text: string) => Span[]): Span[] {
  const gaps = matchSpans(text, terminalCodes)
  if (gaps.length === 0) return find(text)
  const { plain, back, whole } = without(text, gaps)
  // The text as it is counts too: a code can take the first letter of a
  // secret. Half of a code would take the characters after it, so it goes too.
  return [...whole(merged(find(text))), ...back(merged(find(plain)))]
}

/**
 * The final output of a command with no secret in it. `secrets` comes from
 * `secretForms`. `cut` says that the start of the output is gone, so it can
 * start inside a secret of more lines.
 *
 * Only the secrets change, and the codes inside one go with it.
 */
export function hideSecrets(
  text: string,
  secrets: readonly string[],
  cut = false,
): string {
  const shown = decoded(text)
  const spans = findSpans(shown, (one) => [
    ...secretSpans(one, secrets),
    ...cutSpans(one, secrets, cut),
  ])
  const last = lastStateSpans(shown, secrets)
  const clean = hideSpans(text, merged([...spans, ...last]))
  if (!clean.includes("@")) return clean
  return hideSpans(clean, merged(findSpans(decoded(clean), urlSpans)))
}
