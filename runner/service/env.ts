// The environment of the runner of our service (no server spec 5.8).
//
// The app starts the plain runner over SSH, so it has what the owner's rc
// files export, such as a key or a proxy, and each driver passes that to its
// agent. The user manager of systemd has none of it. So the runner of the
// service reads the exports of the login shell itself. A value never goes into
// the unit, a run file, a log or a message: only a name does.
//
// A variable can reach the plain runner in another way, such as `SendEnv` of
// ssh, or a `.bashrc` that the login shell does not read. The service would
// lose it, so the plain runner looks first (`lostNames`).
import { readFileSync } from "node:fs"

type Env = Readonly<Record<string, string | undefined>>

/**
 * The environment of this process without what its own modules added. Each
 * runner has that part, and it is not of the owner: the Agent SDK sets
 * `NoDefaultCurrentDirectoryInExePath` when it loads. Only Linux tells the
 * environment that a process started with.
 */
export function ownerEnv(): Record<string, string | undefined> {
  let start: string
  try {
    start = readFileSync("/proc/self/environ", "utf8")
  } catch {
    return { ...process.env }
  }
  const names = new Set(start.split("\0").map((row) => row.split("=", 1)[0]))
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => names.has(name)),
  )
}

/** Names that say something about one session, and nothing in the next one. */
const SESSION = new Set([
  "_",
  "COLORTERM",
  "COLUMNS",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "INVOCATION_ID",
  "JOURNAL_STREAM",
  "LINES",
  "MAIL",
  "MANAGERPID",
  "MANAGERPIDFDID",
  "MOTD_SHOWN",
  "OLDPWD",
  "PWD",
  "SHLVL",
  "STY",
  "SYSTEMD_EXEC_PID",
  "TERM",
  "TMUX",
  "TMUX_PANE",
  "TTY",
  "WAYLAND_DISPLAY",
  "WINDOWID",
  "XDG_RUNTIME_DIR",
  "XDG_SEAT",
  "XDG_VTNR",
])
const SESSION_PREFIX = /^(?:SSH_|XDG_SESSION_|TERM_|MEMORY_PRESSURE_)/

function ofSession(name: string): boolean {
  return SESSION.has(name) || SESSION_PREFIX.test(name)
}

/**
 * The ssh client of most systems sends its language with `SendEnv`. It is the
 * one of the owner's own machine, so the service can do without it.
 */
function ofLocale(name: string): boolean {
  return name === "LANG" || name === "LANGUAGE" || name.startsWith("LC_")
}

/**
 * Adds the exports of the login shell to `env`, the environment of the
 * service. What systemd or tiller set there stays.
 */
export function addShellEnv(
  env: Record<string, string | undefined>,
  shell: Env,
) {
  for (const [name, value] of Object.entries(shell)) {
    if (env[name] === undefined && !ofSession(name)) env[name] = value
  }
}

/**
 * The names of `own`, the variables of the plain runner, that the runner of
 * the service would not have. `service` has the names that it would have.
 */
export function lostNames(
  own: readonly string[],
  service: ReadonlySet<string>,
): string[] {
  return own
    .filter((name) => !service.has(name) && !ofSession(name) && !ofLocale(name))
    .toSorted()
}
