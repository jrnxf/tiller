// The paths of the screens that left the app with the agents in code
// (docs/specs/remove-agents-in-code). An old push message, a bookmark or a
// link in a mail can still open one.
const removed = [
  /^\/agents(\/[^/]+)?$/,
  /^\/overview$/,
  /^\/runs(\/[^/]+)?$/,
  // The phone approval of a run.
  /^\/approve\/[^/]+$/,
  /^\/tickets$/,
  /^\/known-issues$/,
  /^\/schedule$/,
  // The run profile. `/repositories` and the settings of a repository open
  // the settings dialog.
  /^\/repositories\/[^/]+\/[^/]+$/,
]

/** True for the path of a removed screen, with no query and no hash. */
export function removedPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "")
  return removed.some((pattern) => pattern.test(path))
}
