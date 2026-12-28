// The state of the runner of this Mac, as the window shows it (desktop
// shell spec 5.5): from the connection of the runner source, the reason of
// the last 503 of the bridge, and whether `/v1/info` answered once. Each
// screen that shows the state reads it here, so the sidebar and the thread
// view never disagree.
import type { SourceState } from "./sources"
import type { ThreadListSnapshot } from "./store"

/** How long a dropped stream waits before it shows "Reconnecting…". */
export const RECONNECTING_AFTER_MS = 5000

/**
 * - `ok`: the runner answers, or the window has not asked yet.
 * - `starting`: the runner starts, and it never answered: skeleton rows.
 * - `restarting`: it answered once and went away. The rows stay, muted.
 *   `reconnecting` turns true 5s after the drop.
 * - `stopping`, `updating`: the rows stay, muted, with a line.
 * - `not-running`, `removed`: a banner with one button.
 * - `version`: the app or the runner must update. The rows stay, muted.
 */
export type RunnerView =
  | { state: "ok" }
  | { state: "starting" }
  | { state: "restarting"; reconnecting: boolean }
  | { state: "stopping" }
  | { state: "updating" }
  | { state: "not-running" }
  | { state: "removed" }
  | { state: "version"; update: "app" | "runner" }

/** The view of a runner that answers, or of a window with no runner. */
export const RUNNER_OK: RunnerView = { state: "ok" }

/** The runner source of a snapshot (or of its sources), if it has one. */
export function runnerSourceOf(
  snapshot: Pick<ThreadListSnapshot, "sources">,
): SourceState | undefined {
  return snapshot.sources.find((state) => state.config.kind === "runner")
}

/** The view of one runner source at a time, in ms. */
export function runnerViewOf(source: SourceState, now: number): RunnerView {
  if (source.config.kind !== "runner") return RUNNER_OK
  if (source.connection === "refused") {
    return source.update === null
      ? RUNNER_OK
      : {
          state: "version",
          update: source.update === "app" ? "app" : "runner",
        }
  }
  if (source.connection === "open" || source.downSince === null)
    return RUNNER_OK
  switch (source.reason) {
    case "stopping":
    case "updating":
    case "not-running":
    case "removed":
      return { state: source.reason }
    case "starting":
    case null:
      // Starting holds only until the first answer: after it, a `starting`
      // is a restart, and the rows stay.
      return source.answered
        ? {
            state: "restarting",
            reconnecting: now - source.downSince >= RECONNECTING_AFTER_MS,
          }
        : { state: "starting" }
  }
}

/** The view of the runner of a snapshot. `ok` when the list has no runner. */
export function runnerViewIn(
  snapshot: ThreadListSnapshot,
  now: number = snapshot.now,
): RunnerView {
  const source = runnerSourceOf(snapshot)
  return source === undefined ? RUNNER_OK : runnerViewOf(source, now)
}

/** The runner rows keep their last state, with a muted mark. */
export function mutesRunnerRows(view: RunnerView): boolean {
  return view.state !== "ok" && view.state !== "starting"
}

/**
 * The time at which the view of a runner changes with no new event: the start of
 * "Reconnecting…". Null when no timer is needed.
 */
export function nextRunnerChange(
  snapshot: ThreadListSnapshot,
  now: number,
): number | null {
  const changes = snapshot.sources.flatMap((source) => {
    if (source.downSince === null) return []
    const view = runnerViewOf(source, now)
    if (view.state !== "restarting" || view.reconnecting) return []
    return [source.downSince + RECONNECTING_AFTER_MS]
  })
  return changes.length === 0 ? null : Math.min(...changes)
}
