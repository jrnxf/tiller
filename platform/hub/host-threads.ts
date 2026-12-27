// What the thread list of the hub takes from the host, which runs its own
// run chains (hub copy spec 5.14). `hostThreads` of
// platform/http/routes/run-threads.ts makes it, and the service passes it to
// the routes of the list.

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

/**
 * A host thread as the list of the hub gives it. `snoozedUntil` is the end
 * of the snooze in ms, or null: the host keeps the snooze of a host thread,
 * not the local marks of a device (spec 5.17).
 */
export type HostSummary = ThreadSummary & { snoozedUntil: number | null }

/**
 * A run profile of the host that waits for the owner's approval (desktop
 * shell spec 5.10). It has the shape of `ApiProfileNeed`.
 */
export type HostProfileWait = {
  repository: string
  state: "valid" | "invalid" | "removed"
  changed: boolean
  /** When the wait started. ISO 8601. */
  since: string
}

/** One read of the host: its threads and its waiting run profiles. */
export type HostRead = {
  threads: HostSummary[]
  profiles: HostProfileWait[]
}

/**
 * The host threads and profile waits for the list streams of the hub. A
 * change of a host thread (a run that changes state, a snooze, a seen mark, a
 * settle, a title, a run profile wait) counts one change, and so does each
 * tick of `HOST_REFRESH_MS`. Each stream reads the list again after a change,
 * and all the streams of one change share one read.
 */
export type HostFeed = {
  /** The count of changes so far. A stream reads again when it moved. */
  readonly version: number
  /** The host summaries and profile waits now: one read for each change. */
  read(): Promise<HostRead>
  /**
   * Listens to each change until the returned function runs. The feed
   * follows its sources only while a listener listens.
   */
  onChange(listener: () => void): () => void
}
