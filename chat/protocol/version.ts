// The version of the chat protocol (thread protocol spec 5.10). A change
// that only adds an event type or an optional field keeps the version (spec
// rule 7). A change that breaks that rule takes the next number.
import { z } from "zod"

export const PROTOCOL_VERSION = 2

/**
 * The versions that a source speaks, from `min` to `max`: in `GET /v1/info`
 * and in the `hello` frame of the line (hub copy spec 5.4).
 */
export const versionRangeSchema = z
  .looseObject({
    min: z.number().int().positive(),
    max: z.number().int().positive(),
  })
  .refine((versions) => versions.min <= versions.max, {
    message: "versions.min must not be above versions.max",
  })

/**
 * The answer of `GET /v1/info`: what a source is, and which versions of
 * the protocol it speaks, from `versions.min` to `versions.max`.
 */
export const sourceInfoSchema = z.looseObject({
  kind: z.enum(["runner", "hub"]),
  id: z.string(),
  name: z.string(),
  versions: versionRangeSchema,
  /**
   * The GitHub sign-in of a runner (tools for threads spec 5.9). Any text
   * passes, so a value of a newer runner breaks no reader: read it with
   * `githubSignInOf`. A hub, and a runner with no watch, leave it out.
   */
  github: z.string().optional(),
  /**
   * The runner refuses a request whose `RUNNER_ID_HEADER` names another
   * runner. An older one leaves it out, and reads such a request as its own.
   */
  checksRunnerId: z.boolean().optional(),
})

export type SourceInfo = z.infer<typeof sourceInfoSchema>

/**
 * The answer of `GET /v1/pair/versions` at the door of a runner. It needs no
 * credential, so it says nothing else of the machine.
 */
export const pairVersionsSchema = sourceInfoSchema.pick({ versions: true })
export type PairVersions = z.infer<typeof pairVersionsSchema>

/**
 * The values of `github` of `GET /v1/info` that this reader knows.
 * `missing`: the runner finds no `gh` in the `PATH` of the owner's shell.
 */
export const GITHUB_SIGN_INS = ["signed_in", "signed_out", "missing"] as const
export type GithubSignIn = (typeof GITHUB_SIGN_INS)[number]

/**
 * The GitHub sign-in of a source, or `unknown` when the source leaves it
 * out or gives a value that this reader does not know.
 */
export function githubSignInOf(info: SourceInfo): GithubSignIn | "unknown" {
  return GITHUB_SIGN_INS.find((value) => value === info.github) ?? "unknown"
}

// --- The version of a request -----------------------------------------------

/**
 * The header that carries the protocol version of an app on each request
 * (spec 5.10). A request with no header counts as version 1.
 */
export const PROTOCOL_VERSION_HEADER = "Protocol-Version"

/**
 * The header that names the runner that a request is for, by the `id` of
 * `GET /v1/info`. Another runner answers 410 `machine_replaced` and does
 * nothing else, so a request for a machine never acts on the one that took
 * its place (no server spec 5.7). A request with no header is for any runner.
 */
export const RUNNER_ID_HEADER = "Runner-Id"

/** The versions that a source speaks, from `min` to `max`. */
export type VersionRange = { min: number; max: number }

/**
 * The highest version that both sides speak, or null when they share none
 * (hub copy spec 5.4). The hub names it in `welcome`, or closes the line
 * with `LINE_CLOSE.versionRunner` on null.
 */
export function pickVersion(a: VersionRange, b: VersionRange): number | null {
  const highest = Math.min(a.max, b.max)
  return highest >= Math.max(a.min, b.min) ? highest : null
}

/**
 * The protocol version of a request, or why the source refuses it.
 *
 * - `app`: the app is older than the source speaks. The words say "update
 *   the app".
 * - `server`: the app is newer than the source speaks. The words say
 *   "update the server".
 * - `header`: the header is not a whole number above 0.
 */
export type RequestVersion =
  | { ok: true; version: number }
  | { ok: false; update: "app" | "server" | "header"; message: string }

/**
 * Reads the `Protocol-Version` header of a request and checks it against
 * the versions of the source. Takes the headers of the request, or the
 * value of the header (null when it is missing).
 */
export function readRequestVersion(
  headers: Headers | string | null,
  range: VersionRange = { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
): RequestVersion {
  const value =
    headers instanceof Headers ? headers.get(PROTOCOL_VERSION_HEADER) : headers
  if (value === null) return within(1, range)
  if (!/^[1-9]\d*$/.test(value)) {
    return {
      ok: false,
      update: "header",
      message: `${PROTOCOL_VERSION_HEADER} must be a whole number above 0.`,
    }
  }
  return within(Number(value), range)
}

function within(version: number, range: VersionRange): RequestVersion {
  const speaks = `This source speaks protocol versions ${range.min} to ${range.max}`
  if (version < range.min) {
    return {
      ok: false,
      update: "app",
      message: `${speaks}, and the app speaks ${version}: update the app.`,
    }
  }
  if (version > range.max) {
    return {
      ok: false,
      update: "server",
      message: `${speaks}, and the app speaks ${version}: update the server.`,
    }
  }
  return { ok: true, version }
}
