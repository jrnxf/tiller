// Why Codex could not read a config file, as a text for the thread. The
// message of Codex can quote a value of the file, and a value can be a secret.
// So each text here holds only parts that Codex does not take from a value.
// Measured on Codex CLI 0.172.0.
import { CODEX_EXITED, CodexEnded, CodexFailed } from "./rpc"

const LAYERS = "^failed to read configuration layers: "
/** A file that is not TOML: the file, the line, the column and the reason. */
const SYNTAX = new RegExp(String.raw`${LAYERS}(/.+):(\d+):(\d+): (.+)$`)
/** A file that the system does not open. */
const CLOSED = new RegExp(
  String.raw`${LAYERS}Failed to read config file (/.+?): (?:([A-Z][A-Za-z ]+) \(os error \d+\)|path .+ is not a file)$`,
)
/**
 * The key of a value of a wrong kind, at the end, after the value itself. Only
 * its first two names: a key further down, such as one of `http_headers` or
 * `env`, is a text of the owner, which can be a secret too.
 */
const KEY = /\nin `([^`\n.]+(?:\.[^`\n.]+)?)[^`\n]*`\n?$/
/** More than one character in quotes, which can be a value. */
const QUOTES = /[`"'][^`"',]{2,}/

/**
 * The error for the owner when Codex could not read `whose` config. `file` is
 * the file that Codex reads, when its message names none. An error that says
 * nothing about the file stays as it is.
 */
export function configFault(
  error: unknown,
  whose: "your" | "this folder's",
  file: string,
): unknown {
  if (error instanceof CodexEnded && error.message === CODEX_EXITED) {
    return new Error(`Codex exited while it read ${whose} config, ${file}.`)
  }
  if (!(error instanceof CodexFailed)) return error
  const { detail } = error
  const fault = (path: string, why = "") =>
    new Error(`Codex could not read ${whose} config, ${path}.${why}`)
  const [, broken, line, column, reason = ""] = SYNTAX.exec(detail) ?? []
  if (broken !== undefined) {
    const why = QUOTES.test(reason) ? "" : `: ${reason}`
    return fault(broken, ` Line ${line}, column ${column}${why}.`)
  }
  const [, closed, why = "It is not a file"] = CLOSED.exec(detail) ?? []
  if (closed !== undefined) return fault(closed, ` ${why}.`)
  const key = KEY.exec(detail)?.[1]
  return fault(file, key && ` The value of \`${key}\` is not valid.`)
}
