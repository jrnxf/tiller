// Why Codex could not read a config file, as a text for the thread. The
// message of Codex can quote a value of the file, and a value can be a secret.
// So each text here holds only parts that Codex does not take from a value.
// Measured on Codex CLI 0.172.0.
import { CODEX_EXITED, CodexEnded, CodexFailed } from "./rpc"

const LAYERS = "^failed to read configuration layers: "
/**
 * The file, the line, the column and the reason. The first position counts: a
 * value in the reason can hold a text that looks like a second one.
 */
const PLACE = String.raw`(/.+?):(\d+):(\d+): (.+)$`
/** A file that is not TOML. */
const SYNTAX = new RegExp(`${LAYERS}${PLACE}`)
/** The two forms of a fault in the file of a folder, as a thread opens. */
const LOAD = "^failed to load configuration: "
const LOAD_VALUE = new RegExp(`${LOAD}${PLACE}`)
/** Codex prints the line of the file too, and marks the place with `^`. */
const LOAD_SYNTAX = new RegExp(
  String.raw`${LOAD}Error parsing project config file (/.+?): TOML parse error at line (\d+), column (\d+)\n(?:[^]*\n *\| +\^+\n(.+)\n?$)?`,
)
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

const faultOf = (whose: "your" | "this folder's", path: string, why = "") =>
  new Error(`Codex could not read ${whose} config, ${path}.${why}`)

/** The place of a fault, with the reason when it can hold no value. */
function placeOf(line = "", column = "", reason = "") {
  const why = reason === "" || QUOTES.test(reason) ? "" : `: ${reason}`
  return ` Line ${line}, column ${column}${why}.`
}

/**
 * The error for the owner when Codex could not open a thread because of the
 * config of its folder. Codex reads that file only then, for a folder that
 * the runner trusts and the owner's config does not name. Each other error
 * stays as it is.
 */
export function openFault(error: unknown): unknown {
  if (!(error instanceof CodexFailed)) return error
  const [, path, line, column, reason] =
    LOAD_SYNTAX.exec(error.detail) ?? LOAD_VALUE.exec(error.detail) ?? []
  return path === undefined
    ? error
    : faultOf("this folder's", path, placeOf(line, column, reason))
}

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
  const [, broken, line, column, reason] = SYNTAX.exec(detail) ?? []
  if (broken !== undefined) {
    return faultOf(whose, broken, placeOf(line, column, reason))
  }
  const [, closed, why = "It is not a file"] = CLOSED.exec(detail) ?? []
  if (closed !== undefined) return faultOf(whose, closed, ` ${why}.`)
  const key = KEY.exec(detail)?.[1]
  return faultOf(whose, file, key && ` The value of \`${key}\` is not valid.`)
}
