// The source list (desktop shell spec 5.22): the sources that the app reads,
// each with its base URL, its info from `GET /v1/info` and its connection
// state. Each source is the runner of one machine: the first is the machine
// of the page, and each other one a machine that the owner added.
import { BRIDGE_PATH, type RunnerReason, type SourceInfo } from "../../protocol"

export type SourceConfig = {
  /** A name that is unique in the list, such as `runner`. */
  key: string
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
   * holds no valid credential for it, as after the owner removed it there
   * (sign-in spec 5.11). Another 401 does not set it. The connection is
   * `refused`.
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

/** The source of the shell for this Mac: its runner, through the bridge. */
export function shellSource(origin: string): SourceConfig {
  return {
    key: "runner",
    baseUrl: `${origin}${BRIDGE_PATH}`,
    seenPath: true,
  }
}
