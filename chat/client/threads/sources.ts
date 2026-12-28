// The source list (desktop shell spec 5.22): the sources that the app reads,
// each with its base URL, its kind, its info from `GET /v1/info` and its
// connection state. The shell has the runner of this Mac, and a hub once
// one is paired. The browser build has the hub at its own origin (hub copy
// spec 5.1).
import { BRIDGE_PATH, type RunnerReason, type SourceInfo } from "../../protocol"

/**
 * - `runner`: the runner of this Mac, through the bridge.
 * - `hub`: the copy of the threads of each runner on a hub (hub copy spec
 *   5.1). The shell reads it through the main process at `app://app/hub`,
 *   and the browser at its own origin with the cookie.
 */
export type SourceKind = "runner" | "hub"

export type SourceConfig = {
  /** A name that is unique in the list, such as `runner` or `hub`. */
  key: string
  kind: SourceKind
  /** The base URL of the paths, such as `app://app/runner`. */
  baseUrl: string
  /**
   * The id of the runner of a machine that the owner added. The app takes no
   * other id from its answers, and refuses the source when they give one.
   */
  runner?: string
  /**
   * The source serves `PUT /v1/threads/:thread/seen` (protocol 5.16). The
   * app keeps its local seen mark as well, and takes the larger.
   */
  seenPath?: boolean
  /**
   * The most thread streams of the source at once, the open thread
   * included. Else `TAIL_CAP` of `tails.ts`.
   */
  tailCap?: number
}

/**
 * - `connecting`: the stream has not reached `live` yet.
 * - `open`: the list is read, and its stream is live.
 * - `retrying`: a read failed, and the app tries again.
 * - `refused`: the source refused the version of the app, or answered a
 *   4xx that a new try does not change (such as 401 or 404). The app stops
 *   and shows `problem`. A 401 with the code `signin_required` also sets
 *   `signinRequired`, and the other sources go on: the shell keeps the
 *   runner threads.
 */
export type SourceConnection = "connecting" | "open" | "retrying" | "refused"

export type SourceState = {
  config: SourceConfig
  /** Null until `GET /v1/info` answers. */
  info: SourceInfo | null
  connection: SourceConnection
  /** The source gave its whole list once: the rows can leave their skeleton. */
  loaded: boolean
  /**
   * The rows and the info are of the saved copy of the device: the source
   * has not given its list since the page opened.
   */
  saved: boolean
  /** The words of the last failure, or null. */
  problem: string | null
  /**
   * Why the runner does not answer: the reason of the last 503 of the
   * bridge (spec 5.5). Null once the source answers again.
   */
  reason: RunnerReason | null
  /** `GET /v1/info` answered once: a `starting` is then a restart. */
  answered: boolean
  /**
   * When the source stopped answering, in ms: the first failure after the
   * last answer. Null while it answers.
   */
  downSince: number | null
  /** The side that must update so the app reads the source, or null. */
  update: "app" | "source" | null
  /**
   * The source answered 401 with the code `signin_required`: this device
   * holds no valid credential for it, as after a removal from the hub
   * (sign-in spec 5.11). Another 401 does not set it. The connection is
   * `refused`, and each screen that reads the source says "This device was
   * removed from the hub. Pair again."
   */
  signinRequired: boolean
  /**
   * How often the automations of the source can have changed: one more at
   * each frame of a change, and at each new stream, because a change while the
   * stream was down reaches no reader. When it moves, a screen reads them again,
   * unless its reads are as new as `automationVersion`.
   */
  automationChanges: number
  /** The version of the automations at the last of these, or null. */
  automationVersion: string | null
}

export function initialSourceState(config: SourceConfig): SourceState {
  return {
    config,
    info: null,
    connection: "connecting",
    loaded: false,
    saved: false,
    problem: null,
    reason: null,
    answered: false,
    downSince: null,
    update: null,
    signinRequired: false,
    automationChanges: 0,
    automationVersion: null,
  }
}

/**
 * The sources of the shell: the runner through the bridge of the app
 * origin, then the hub at `hub`, its base URL, once one is paired.
 */
export function shellSources(origin: string, hub?: string): SourceConfig[] {
  const runner: SourceConfig = {
    key: "runner",
    kind: "runner",
    baseUrl: `${origin}${BRIDGE_PATH}`,
    seenPath: true,
  }
  if (hub === undefined) return [runner]
  return [runner, { key: "hub", kind: "hub", baseUrl: hub, seenPath: true }]
}

/**
 * The sources of the browser build: the hub at the same origin, whose list
 * holds the copies. The page sends its cookie only to its own origin.
 * `hub.tailCap` caps the thread streams of the hub.
 */
export function browserSources(
  origin: string,
  hub: { tailCap?: number } = {},
): SourceConfig[] {
  return [
    {
      key: "hub",
      kind: "hub",
      baseUrl: origin,
      seenPath: true,
      ...hub,
    },
  ]
}

/** A source of the hub refused this device: it must pair again. */
export function hubRefusedDevice(sources: readonly SourceState[]): boolean {
  return sources.some(
    (source) =>
      source.config.kind !== "runner" &&
      source.connection === "refused" &&
      source.signinRequired,
  )
}
