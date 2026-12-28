// The scripts that the app runs over SSH on a machine that it adds (desktop
// shell spec 5.26): the probe, the install and start, the start alone, and
// the remove. Each is fixed text with values that a check let through, and
// goes to `sh -s` on stdin, so no value of the window reaches a shell line.
//
// The runner binary lives in `~/.tiller/runner/versions/<version>/` on the
// remote. The store stays in the data folder of runner spec 5.2, so every
// version shares one store, and a remove keeps the threads of the host.

import { z } from "zod"

/** The release that holds the runner binaries and SHA256SUMS. */
export const RELEASES = "https://github.com/jrnxf/tiller/releases/download"

/** The folder of the runner binaries on the remote, under its home. */
export const REMOTE_FOLDER = ".tiller/runner"

/** The command of a script on the remote: a POSIX sh that reads stdin. */
export const SCRIPT_COMMAND = ["sh", "-s"] as const

export type Probe = {
  /** `uname -s`: such as "Linux" or "Darwin". */
  os: string
  /** `uname -m`: such as "x86_64", "aarch64" or "arm64". */
  cpu: string
  libc: "glibc" | "musl" | null
  download: "curl" | "wget" | null
  sum: "sha256sum" | "shasum" | null
  /** The agents that the login shell of the remote finds. */
  agents: string[]
  /**
   * logind ends the processes of a session at logout
   * (`KillUserProcesses=yes`). A runner that starts outside a user scope
   * stays in the session scope of the ssh login, so it stops at logout
   * whether linger is on or off. With linger on, the start puts it in a user
   * scope (`start_runner`).
   */
  stopsAtLogout: boolean
}

export const PROBE_SCRIPT = `set -u
printf 'uname %s\\n' "$(uname -sm)"
if command -v ldd >/dev/null 2>&1; then
  printf 'libc %s\\n' "$(ldd --version 2>&1 | head -n 1)"
fi
for tool in curl wget sha256sum shasum; do
  if command -v "$tool" >/dev/null 2>&1; then printf 'tool %s\\n' "$tool"; fi
done
for agent in claude codex; do
  if "\${SHELL:-/bin/sh}" -lc "command -v $agent" </dev/null >/dev/null 2>&1; then
    printf 'agent %s\\n' "$agent"
  fi
done
if [ "$(uname -s)" = Linux ]; then
  printf 'kill %s\\n' "$(busctl get-property org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager KillUserProcesses 2>/dev/null)"
fi
`

/** The probe from the lines of PROBE_SCRIPT, or null when it has no uname. */
export function parseProbe(text: string): Probe | null {
  let os: string | null = null
  let cpu: string | null = null
  let libc: Probe["libc"] = null
  const tools = new Set<string>()
  const agents: string[] = []
  let kill = false
  for (const line of text.split("\n")) {
    const space = line.indexOf(" ")
    if (space < 0) continue
    const key = line.slice(0, space)
    const value = line.slice(space + 1).trim()
    if (key === "uname") {
      const [system, machine] = value.split(/\s+/)
      os = system ?? null
      cpu = machine ?? null
    } else if (key === "libc") {
      libc = /musl/i.test(value)
        ? "musl"
        : /glibc|gnu libc/i.test(value)
          ? "glibc"
          : null
    } else if (key === "tool") {
      tools.add(value)
    } else if (key === "agent") {
      agents.push(value)
    } else if (key === "kill") {
      kill = value === "b true"
    }
  }
  if (os === null || cpu === null) return null
  return {
    os,
    cpu,
    libc,
    download: tools.has("curl") ? "curl" : tools.has("wget") ? "wget" : null,
    sum: tools.has("sha256sum")
      ? "sha256sum"
      : tools.has("shasum")
        ? "shasum"
        : null,
    agents,
    stopsAtLogout: os === "Linux" && kill,
  }
}

/**
 * The release asset for a machine, or the reason it has none. An Intel Mac
 * cannot run the arm64 binary, and no x64 one ships (runner spec 5.18).
 */
export function assetOf(
  probe: Pick<Probe, "os" | "cpu" | "libc">,
): { asset: string } | { refused: string } {
  if (probe.os === "Linux") {
    if (probe.libc === "musl") {
      return { refused: "This host uses musl libc. The runner needs glibc." }
    }
    if (probe.cpu === "x86_64" || probe.cpu === "amd64") {
      return { asset: "tiller-runner-linux-x64" }
    }
    if (probe.cpu === "aarch64" || probe.cpu === "arm64") {
      return { asset: "tiller-runner-linux-arm64" }
    }
  }
  if (probe.os === "Darwin") {
    if (probe.cpu === "arm64") return { asset: "tiller-runner-darwin-arm64" }
    if (probe.cpu === "x86_64") {
      return {
        refused: "An Intel Mac cannot run the runner. It needs Apple silicon.",
      }
    }
  }
  return { refused: `No runner exists for ${probe.os} on ${probe.cpu}.` }
}

/** What the scripts need of a probe, beside the asset. */
export function missingTool(probe: Probe): string | null {
  if (probe.download === null) return "The host has no curl and no wget."
  if (probe.sum === null) return "The host has no sha256sum and no shasum."
  return null
}

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/
const ASSET = /^tiller-runner-[a-z0-9-]+$/

/** A quoted value for sh. The checks let only safe characters through. */
function quoted(value: string, pattern: RegExp): string {
  if (!pattern.test(value))
    throw new Error(`The value ${value} has a wrong shape.`)
  return `'${value}'`
}

function binaryOf(version: string): string {
  return `"$HOME/${REMOTE_FOLDER}/versions/"${quoted(version, VERSION)}"/tiller-runner"`
}

/**
 * The command that tells a runner about this Mac (`home.ts`). Its input holds
 * the private push key, so it is no script: `sh -s` would take the key as text
 * of the script, and some shells keep a here-document in a file. The login
 * shell of the host reads the words.
 */
export function homeCommand(version: string): string[] {
  return [binaryOf(version), "home", "--json"]
}

/**
 * A sh function that runs `"$1" start --json` and sets LINE and RC (runner
 * issue 39). The line goes through the file `$2`, not a pipe: the detached
 * runner holds no end of it open. On Linux with systemd-run and linger on, it runs it in a user
 * scope under the user manager, so logind does not end the runner at logout,
 * and prints `scope kept`. Each start gets its own unit name, as a second
 * start with one name fails with "already loaded". With no XDG_RUNTIME_DIR, it
 * takes the folder of the user under /run/user, which linger keeps. With
 * linger off, the user manager stops after the last session and takes each
 * scope with it, so the runner starts as before and the line is
 * `scope no-linger`. When the user manager does not answer, or systemd-run
 * fails before `start` runs (the inner shell writes a mark file first), the
 * runner starts as before and the line is `scope none <error>`. A `start` that
 * ran in the scope never runs twice.
 */
const START_RUNNER = `start_runner() {
  if [ "$(uname -s)" = Linux ] && command -v systemd-run >/dev/null 2>&1; then
    case "$(loginctl show-user "$(id -u)" --property=Linger --value 2>/dev/null)" in
      yes)
        if [ -z "\${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then
          XDG_RUNTIME_DIR="/run/user/$(id -u)"
          export XDG_RUNTIME_DIR
        fi
        if bus=$(systemctl --user show-environment 2>&1 >/dev/null) && mark=$(mktemp 2>/dev/null); then
          rm -f "$mark"
          systemd-run --user --scope --quiet --collect --unit="tiller-runner-$$-$(date +%s)" /bin/sh -c ': >"$1" && shift && exec "$1" start --json' sh "$mark" "$1" </dev/null >"$2"
          RC=$?
          LINE=$(cat "$2")
          if [ -e "$mark" ]; then
            rm -f "$mark"
            printf 'scope kept\\n'
            return
          fi
          bus="systemd-run did not start the runner (status $RC)."
        fi
        printf 'scope none %s\\n' "$(printf '%s\\n' "$bus" | grep . | tail -n 1)" ;;
      no) printf 'scope no-linger\\n' ;;
    esac
  fi
  "$1" start --json </dev/null >"$2"
  RC=$?
  LINE=$(cat "$2")
}`

/**
 * Removes the old runner versions after a start that answers `up` (issue
 * 23). It keeps the folder of this version, the newest other folder with
 * a runner binary (the version before, so a step back needs no download),
 * each folder whose binary a process still runs or that the start line
 * names, and each folder that an install may still write: one with a
 * download or a download error changed in the last 60 minutes, or one
 * with no binary that changed in that time. Each install writes in its
 * folder, so the time of a folder is the time of its last install. A
 * folder name that is no version, and anything outside `versions/`,
 * stays. With no process list the script removes nothing. The store is in
 * the data folder of runner spec 5.2, so no thread goes.
 */
const PRUNE = `# Whether a process runs the binary $1: its path in the arguments (the
# runner starts its server by its own executable path), or its executable
# on Linux.
runs() {
  case "$PS" in *"$1"*) return 0 ;; esac
  case "$EXES" in *"
$1
"*) return 0 ;; esac
  return 1
}
# Whether the path $1 changed in the last 60 minutes. A find that cannot
# tell counts as yes.
fresh() {
  [ -e "$1" ] || return 1
  recent=$(find "$1" -prune -mmin -60 2>/dev/null) || return 0
  [ -n "$recent" ]
}
# Whether an install may still write in the folder $1.
busy() {
  fresh "$1/tiller-runner.part" || fresh "$1/fetch.err" && return 0
  [ -x "$1/tiller-runner" ] && return 1
  fresh "$1"
}
prune() {
  PS=$(ps -eo args= 2>/dev/null) || return 0
  [ -n "$PS" ] || return 0
  EXES="
"
  for exe in /proc/[0-9]*/exe; do
    path=$(readlink "$exe" 2>/dev/null) && EXES="$EXES$path
"
  done
  before=""
  for name in $(ls -t "$HOME/${REMOTE_FOLDER}/versions" 2>/dev/null); do
    case "$name" in
      ''|*[!0-9A-Za-z.+-]*) continue ;;
      "$VERSION") continue ;;
    esac
    old="$HOME/${REMOTE_FOLDER}/versions/$name"
    [ -d "$old" ] && [ ! -L "$old" ] || continue
    if [ -z "$before" ] && [ -f "$old/tiller-runner" ] && [ -x "$old/tiller-runner" ]; then
      before=$name
      continue
    fi
    case "$START" in *"/versions/$name/tiller-runner"*) continue ;; esac
    busy "$old" && continue
    real="$(cd "$old" 2>/dev/null && pwd -P)/tiller-runner"
    if runs "$old/tiller-runner" || runs "$real"; then continue; fi
    rm -rf "$old" && printf 'pruned %s\\n' "$name"
  done
  return 0
}`

/**
 * Downloads the binary of `version` and SHA256SUMS, checks the line of the
 * asset, sets mode 700, puts it in place, then runs `start --json`. After a
 * start that answers `up`, it removes the old versions (PRUNE). A file
 * that passes the check is not downloaded again. Lines of the form
 * `step <name>` and `fail <kind> <text>` tell the app where it is, and a
 * line `pruned <version>` names each removed version. The last line is the
 * JSON line of `start`.
 */
export function installScript(options: {
  version: string
  asset: string
  download: "curl" | "wget"
  sum: "sha256sum" | "shasum"
}): string {
  const version = quoted(options.version, VERSION)
  const asset = quoted(options.asset, ASSET)
  const sum = options.sum === "sha256sum" ? "sha256sum -c" : "shasum -a 256 -c"
  const fetch =
    options.download === "curl"
      ? `CODE=$(curl -sSL --proto '=https' -o "$2" -w '%{http_code}' "$1" 2>"$DIR/fetch.err") || CODE=000
  [ "$CODE" = 200 ] && return 0
  [ "$CODE" = 404 ] && return 4
  return 1`
      : `wget -q -S $HTTPS_ONLY -O "$2" "$1" 2>"$DIR/fetch.err"
  rc=$?
  CODE=$(grep -o 'HTTP/[0-9.]* [0-9]*' "$DIR/fetch.err" | tail -n 1 | cut -d' ' -f2)
  [ -n "$CODE" ] || CODE=000
  [ "$rc" = 0 ] && return 0
  [ "$CODE" = 404 ] && return 4
  return 1`
  // Only a wget that knows the flag gets it: BusyBox wget does not.
  const httpsOnly =
    options.download === "wget"
      ? `HTTPS_ONLY=
if wget --help 2>&1 | grep -q -- --https-only; then HTTPS_ONLY=--https-only; fi
`
      : ""
  return `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
VERSION=${version}
ASSET=${asset}
BASE="${RELEASES}/v$VERSION"
DIR="$HOME/${REMOTE_FOLDER}/versions/$VERSION"
BIN="$DIR/tiller-runner"
umask 077
mkdir -p "$DIR" || { printf 'fail other The folder %s cannot be made.\\n' "$DIR"; exit 3; }
CODE=000
${httpsOnly}fetch() {
  ${fetch}
}
fetch_or_fail() {
  fetch "$1" "$2"
  case $? in
    0) ;;
    4) printf 'fail no-release No release v%s holds %s.\\n' "$VERSION" "$3"; exit 3 ;;
    *)
      # The last line of the tool, not a header line of \`wget -S\`.
      detail=$(grep -v '^  ' "$DIR/fetch.err" 2>/dev/null | tail -n 1)
      printf 'fail download The download of %s failed (HTTP %s).%s\\n' "$3" "$CODE" "\${detail:+ $detail}"
      exit 3 ;;
  esac
}
# Checks a file against the line of the asset in SHA256SUMS.
passes() {
  line=$(grep "  $ASSET\\$" "$DIR/SHA256SUMS" 2>/dev/null | head -n 1)
  [ -n "$line" ] || return 1
  printf '%s  %s\\n' "\${line%%  *}" "$1" > "$DIR/check.sum"
  (cd "$DIR" && ${sum} check.sum >/dev/null 2>&1)
}
printf 'step download\\n'
fetch_or_fail "$BASE/SHA256SUMS" "$DIR/SHA256SUMS" SHA256SUMS
if [ -x "$BIN" ] && passes tiller-runner; then
  :
else
  rm -f "$DIR/tiller-runner.part"
  fetch_or_fail "$BASE/$ASSET" "$DIR/tiller-runner.part" "$ASSET"
  if ! passes tiller-runner.part; then
    rm -f "$DIR/tiller-runner.part"
    printf 'fail checksum The download of %s does not match SHA256SUMS, so it was removed.\\n' "$ASSET"
    exit 3
  fi
  chmod 700 "$DIR/tiller-runner.part"
  mv -f "$DIR/tiller-runner.part" "$BIN"
fi
rm -f "$DIR/check.sum" "$DIR/fetch.err"
${PRUNE}
printf 'step start\\n'
${START_RUNNER}
# Two starts can run at once, so each one has a file of its own.
start_runner "$BIN" "$DIR/start.$$.out"
START=$LINE
rm -f "$DIR/start.$$.out"
case "$START" in *'"status":"up"'*) PRUNED=$(prune) && [ -n "$PRUNED" ] && printf '%s\\n' "$PRUNED" ;; esac
printf '%s\\n' "$START"
exit "$RC"
`
}

/**
 * The version of a runner binary in the versions folder of the host, or null
 * for any other path, such as a runner that the owner put in place.
 */
export function versionOf(binary: string): string | null {
  const marker = `/${REMOTE_FOLDER}/versions/`
  const at = binary.lastIndexOf(marker)
  if (at === -1) return null
  const [version, file, ...more] = binary.slice(at + marker.length).split("/")
  if (version === undefined || file !== "tiller-runner" || more.length > 0)
    return null
  return VERSION.test(version) ? version : null
}

/**
 * The start of a runner for its connection (`tunnel.ts`): the start script,
 * then a wait for the end of stdin. The wait keeps ssh open, and the end of
 * the app closes stdin.
 */
export const tunnelScript = (version: string) =>
  startScript(version, `[ "$RC" -eq 0 ] || exit "$RC"\nexec cat >/dev/null`)

/**
 * Runs `start --json` with the binary of `version`, as Reconnect does. `end`
 * runs after the start line.
 */
export function startScript(version: string, end = 'exit "$RC"'): string {
  const bin = binaryOf(version)
  return `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
if [ ! -x ${bin} ]; then
  printf 'fail missing The runner is not on the host.\\n'
  exit 3
fi
${START_RUNNER}
OUT="$(dirname ${bin})/start.$$.out"
start_runner ${bin} "$OUT"
rm -f "$OUT"
printf '%s\\n' "$LINE"
${end}
`
}

/**
 * Stops the runner with each version on the host. A runner runs one binary,
 * and `stop` acts only on a runner of its own binary: a version that gives
 * `other-binary` hands on to the next one. Any other result ends the loop.
 * A runner that no version started (`managed: "other"`), a result that
 * the loop does not know, or only `other-binary` results print `fail stop`
 * and exit 3, so the caller never goes on past a runner that may still run.
 */
const STOP_LOOP = `ROOT="$HOME/${REMOTE_FOLDER}"
stop_runner() {
  others=0
  for bin in "$ROOT"/versions/*/tiller-runner; do
    [ -x "$bin" ] || continue
    line=$("$bin" stop --json 2>/dev/null)
    case "$line" in
      *'"stopped":true'*) printf 'stopped\\n'; return 0 ;;
      *'"reason":"other-binary"'*) others=$((others + 1)) ;;
      *'"reason":"start-changed"'*)
        printf 'fail stop The start time of the runner differs from its run file, such as after a step of the clock, so the app leaves the host as it is.\\n'
        exit 3 ;;
      *'"managed":"other"'*)
        printf 'fail stop A runner that this app did not start serves the host, so the app leaves the host as it is. Stop it with the tool that started it.\\n'
        exit 3 ;;
      *'"ok":true'*) return 0 ;;
      *) printf 'fail stop %s\\n' "\${line:-The stop of $bin printed nothing.}"; exit 3 ;;
    esac
  done
  if [ "$others" -gt 0 ]; then
    printf 'fail stop No runner version on the host stops the runner that its run file names, so the app leaves the host as it is.\\n'
    exit 3
  fi
  return 0
}`

/**
 * Removes the service that a runner installed itself for an automation (no
 * server spec 5.8). It comes before the stop: a service that stays starts the
 * runner again at the next boot, with nobody who knows of it. An older version
 * does not know the command and prints its usage. A service of the owner
 * stays, and the stop then says so.
 */
const REMOVE_SERVICE = `remove_service() {
  for bin in "$ROOT"/versions/*/tiller-runner; do
    [ -x "$bin" ] || continue
    line=$("$bin" service remove --added --json 2>/dev/null </dev/null)
    case "$line" in
      *'"ok":true'*) return 0 ;;
      *'"error":"Usage:'*) ;;
      *) printf 'fail stop %s\\n' "\${line:-The remove of the service by $bin printed nothing.}"; exit 3 ;;
    esac
  done
  return 0
}`

/**
 * The runner forgets this Mac and the push key of it (no server spec 5.7).
 * Only a runner that runs can do it, so it comes before the stop. It names the
 * version that this Mac told of itself: an older one takes the word as a start.
 */
const leaveHome = (version: string | null) =>
  version === null
    ? ""
    : `line=$(printf '{"leave":true}' | ${binaryOf(version)} home --json 2>/dev/null)
case "$line" in *'"ok":true'*) printf 'left home\\n' ;; esac`

/**
 * Stops the runner, then removes the runner binaries. The data folder, with
 * the store, stays. `removed` comes only after a checked stop.
 */
export const removeScript = (homeVersion: string | null) => `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
${leaveHome(homeVersion)}
${STOP_LOOP}
${REMOVE_SERVICE}
remove_service
stop_runner
rm -rf "$ROOT"
printf 'removed\\n'
`

/** Stops the runner and leaves its binaries, before the app forgets it. */
export const stopScript = (homeVersion: string | null) => `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
${leaveHome(homeVersion)}
${STOP_LOOP}
${REMOVE_SERVICE}
remove_service
stop_runner
exit 0
`

/** The JSON line of `tiller-runner start --json` (runner spec 5.19). */
export const startLineSchema = z.discriminatedUnion("status", [
  z.object({
    ok: z.literal(true),
    action: z.literal("start"),
    status: z.literal("up"),
    managed: z.enum(["plain", "other"]),
    started: z.boolean(),
    // An older runner gives neither field.
    stale: z.boolean().default(false),
    binary: z.string().nullable().default(null),
    socket: z.string(),
    id: z.string(),
    build: z.string().nullable(),
    // An older runner gives neither field.
    version: z.string().nullable().default(null),
    order: z
      .union([z.literal(-1), z.literal(0), z.literal(1)])
      .nullable()
      .default(null),
    // What a reboot does to the automations. An older runner does not say.
    atReboot: z.enum(["starts", "stops"]).nullable().default(null),
    lostEnv: z.array(z.string()).default([]),
    // Whether the command of the runner knows `home --json`.
    takesHome: z.boolean().default(false),
  }),
  z.object({
    ok: z.literal(true),
    action: z.literal("start"),
    status: z.literal("down"),
    // `newer`: a newer runner served the store, so the runner of this app
    // does not start. `version` is the one of that newer runner.
    reason: z.enum(["start-limit", "exited", "timeout", "newer"]),
    version: z.string().optional(),
    error: z.string(),
  }),
])

export type StartLine = z.infer<typeof startLineSchema>

/**
 * What a script printed: the steps it reached, the fail line, and the JSON
 * line of `start`.
 */
export type ScriptOutput = {
  /** The runner forgot the home, with its push key (`leaveHome`). */
  leftHome: boolean
  fail: { kind: string; text: string } | null
  start: StartLine | null
  /** A JSON line of `start` with `ok: false`, or one with a wrong shape. */
  startError: string | null
  /**
   * Where the start ran on Linux with systemd-run: in a user scope with
   * linger on (`kept`), outside one with linger off (`no-linger`), outside
   * one as the user manager did not answer (`none`), or null with no
   * systemd-run or no linger answer.
   */
  scope: "kept" | "no-linger" | "none" | null
  /** The last line of the user manager probe, or the status of systemd-run. */
  scopeError: string | null
}

export function parseScript(stdout: string): ScriptOutput {
  let leftHome = false
  let fail: ScriptOutput["fail"] = null
  let start: StartLine | null = null
  let startError: string | null = null
  let scope: ScriptOutput["scope"] = null
  let scopeError: string | null = null
  for (const raw of stdout.split("\n")) {
    const line = raw.trim()
    if (line === "scope kept" || line === "scope no-linger") {
      scope = line === "scope kept" ? "kept" : "no-linger"
    } else if (line === "scope none" || line.startsWith("scope none ")) {
      scope = "none"
      scopeError = line.slice("scope none".length).trim() || null
    } else if (line === "left home") {
      leftHome = true
    } else if (line.startsWith("fail ")) {
      const rest = line.slice(5)
      const space = rest.indexOf(" ")
      fail =
        space < 0
          ? { kind: rest, text: "" }
          : { kind: rest.slice(0, space), text: rest.slice(space + 1) }
    } else if (line.startsWith("{")) {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        startError = `The runner printed a line that is not JSON: ${line}`
        continue
      }
      const parsed = startLineSchema.safeParse(value)
      if (parsed.success) {
        start = parsed.data
      } else {
        const error = z.object({ error: z.string() }).safeParse(value)
        startError = error.success
          ? error.data.error
          : `The runner printed a line of a wrong shape: ${line}`
      }
    }
  }
  return { leftHome, fail, start, startError, scope, scopeError }
}
