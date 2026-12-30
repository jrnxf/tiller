import {
  RUNNER_DATA_FOLDER,
  RUNNER_SOCKET_FILE,
} from "@jrnxf/tiller/chat/protocol"
// The folders of the runner. On a Mac, the data folder and the socket name
// come from the chat protocol, which the shell reads too. On Linux they
// follow the XDG base directory spec (runner spec 5.18).
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

type Env = Readonly<Record<string, string | undefined>>

/**
 * An XDG base folder: the variable when it holds an absolute path, else the
 * default under the home folder. The spec says to ignore a relative path.
 */
function xdgFolder(
  env: Env,
  name: string,
  home: string,
  ...fallback: string[]
): string {
  const set = env[name]
  return set !== undefined && isAbsolute(set) ? set : join(home, ...fallback)
}

/** The data folder of runner spec 5.2: the store, the socket, the binary. */
export function defaultDataFolder(
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): string {
  if (platform !== "linux") return join(home, ...RUNNER_DATA_FOLDER)
  return join(
    xdgFolder(env, "XDG_DATA_HOME", home, ".local", "share"),
    "tiller",
    "runner",
  )
}

/** The log folder of issue 07, item 6. */
export function defaultLogFolder(
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): string {
  if (platform !== "linux") return join(home, "Library", "Logs", "tiller")
  return join(
    xdgFolder(env, "XDG_STATE_HOME", home, ".local", "state"),
    "tiller",
    "logs",
  )
}

/** The folder of per-user launch agents (`launchd.plist(5)`, "FILES"). */
export function defaultAgentsFolder(home = homedir()): string {
  return join(home, "Library", "LaunchAgents")
}

/** The name of the socket file in the data folder (issue 08, pick 1). */
export const SOCKET_FILE = RUNNER_SOCKET_FILE

/** The installed binary in its folder (issue 07, pick 2). */
export const BINARY_FILE = "tiller-runner"

/** The binary of the old name, which `install` removes (the tiller identifiers spec). */
export const OLD_BINARY_FILE = "agents-runner"

/**
 * The marker of an update that still has to restart the runner (issue 07,
 * item 5), in the binary folder.
 */
export const MARKER_FILE = "update-pending"
