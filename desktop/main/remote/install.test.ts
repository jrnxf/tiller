// The install and remove scripts, run with sh in a temp home, with a fake
// curl that serves a release. The bugs: a swapped binary runs as the owner,
// a Raspberry Pi downloads the x64 binary, and a remove deletes the threads
// of the host.

import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  assetOf,
  installScript,
  parseProbe,
  parseScript,
  REMOTE_FOLDER,
  startScript,
  removeScript,
  stopScript,
} from "./install"

const VERSION = "0.1.0-pre.99"
const ASSET = "tiller-runner-linux-arm64"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

/** A fake runner: it notes each run, and prints the line of its command. */
const RUNNER = `#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/ran"
case "$1" in
  start) printf '%s\\n' '{"ok":true,"action":"start","status":"up","managed":"plain","started":true,"socket":"/s","id":"r1","build":"b"}' ;;
  stop) printf '%s\\n' '{"ok":true,"action":"stop","status":"down","stopped":true}' ;;
  service) printf '%s\\n' '{"ok":true,"action":"remove","os":"linux"}' ;;
  serve) while :; do sleep 1; done ;;
esac
`

/** A fake curl that serves the files of `release`, and 404 for others. */
const CURL = `#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -w|--proto) shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
file="$RELEASE/\${url##*/}"
case "$url" in "https://github.com/jrnxf/tiller/releases/download/v"*/*) ;; *) file=/nonexistent ;; esac
if [ -f "$file" ]; then cp "$file" "$out"; printf 200; else printf 404; fi
`

function setup(options: { sum: "good" | "bad" | "none" }) {
  const root = mkdtempSync(join(tmpdir(), "install-"))
  folders.push(root)
  const home = join(root, "home")
  const bin = join(root, "bin")
  const release = join(root, "release")
  for (const folder of [home, bin, release]) mkdirSync(folder)
  writeFileSync(join(bin, "curl"), CURL, { mode: 0o755 })
  if (options.sum !== "none") {
    writeFileSync(join(release, ASSET), RUNNER)
    const hash = createHash("sha256")
      .update(options.sum === "good" ? RUNNER : `${RUNNER}# swapped\n`)
      .digest("hex")
    writeFileSync(
      join(release, "SHA256SUMS"),
      `${"0".repeat(64)}  tiller-runner-linux-x64\n${hash}  ${ASSET}\n`,
    )
  }
  const sum = Bun.which("sha256sum") === null ? "shasum" : "sha256sum"
  const run = (script: string, env: Record<string, string> = {}) => {
    const result = Bun.spawnSync(["sh", "-s"], {
      stdin: new TextEncoder().encode(script),
      env: {
        HOME: home,
        RELEASE: release,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        ...env,
      },
    })
    return {
      status: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    }
  }
  const install = (version = VERSION) =>
    run(installScript({ version, asset: ASSET, download: "curl", sum }))
  const binary = join(home, REMOTE_FOLDER, "versions", VERSION, "tiller-runner")
  return { home, bin, run, install, binary }
}

test("a download that matches SHA256SUMS is kept with mode 700 and started, and the next install keeps it", () => {
  const { home, install, binary } = setup({ sum: "good" })
  const first = install()
  expect(first.status).toBe(0)
  expect(parseScript(first.stdout).start).toMatchObject({
    status: "up",
    id: "r1",
  })
  // The refusal of a runner older than the store parses, with its version.
  const newer = {
    ok: true,
    action: "start",
    status: "down",
    reason: "newer",
    version: "0.1.0-pre.100",
    error: "A newer runner (0.1.0-pre.100) already updated the store.",
  } as const
  expect(parseScript(JSON.stringify(newer)).start).toEqual(newer)
  expect(statSync(binary).mode & 0o777).toBe(0o700)
  // A file that passes the check is not downloaded again.
  const before = statSync(binary).mtimeMs
  expect(install().status).toBe(0)
  expect(statSync(binary).mtimeMs).toBe(before)
  expect(existsSync(join(home, "ran"))).toBe(true)
})

/**
 * A fake systemd on Linux: `uname` says Linux, `loginctl` gives the linger
 * of `$HOME/linger`, `systemctl --user` fails as with no user bus when
 * `$HOME/nobus` exists, and `systemd-run` runs the command as the real one
 * does, with the error of the real one for a unit name that is loaded, and
 * with that of systemd 232 for `--collect` when `$HOME/old` exists.
 */
function fakeSystemd(bin: string) {
  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 })
  writeFileSync(
    join(bin, "loginctl"),
    '#!/bin/sh\ncat "$HOME/linger" 2>/dev/null || echo no\n',
    { mode: 0o755 },
  )
  writeFileSync(
    join(bin, "systemctl"),
    `#!/bin/sh
if [ -e "$HOME/nobus" ]; then
  echo 'Failed to connect to user scope bus via local transport: $DBUS_SESSION_BUS_ADDRESS and $XDG_RUNTIME_DIR not defined (consider using --machine=<user>@.host --user to connect to bus of other user)' >&2
  exit 1
fi
echo PATH=/usr/bin
`,
    { mode: 0o755 },
  )
  writeFileSync(
    join(bin, "systemd-run"),
    `#!/bin/sh
if [ -e "$HOME/old" ]; then
  echo "systemd-run: unrecognized option '--collect'" >&2
  exit 1
fi
unit=""
while [ $# -gt 0 ]; do
  case "$1" in --unit=*) unit=\${1#--unit=} ;; --*) ;; *) break ;; esac
  shift
done
if grep -qxF "$unit" "$HOME/units" 2>/dev/null; then
  echo "Failed to start transient scope unit: Unit $unit.scope was already loaded or has a fragment file." >&2
  exit 1
fi
printf '%s\\n' "$unit" >> "$HOME/units"
exec "$@"
`,
    { mode: 0o755 },
  )
}

test("with linger on, each start runs in a user scope of its own name", () => {
  const { home, bin, run, install } = setup({ sum: "good" })
  fakeSystemd(bin)
  writeFileSync(join(home, "linger"), "yes\n")
  expect(parseScript(install().stdout)).toMatchObject({
    scope: "kept",
    start: { status: "up" },
  })
  const started = run(startScript(VERSION))
  expect(started.status).toBe(0)
  expect(parseScript(started.stdout)).toMatchObject({
    scope: "kept",
    start: { status: "up" },
  })
  const units = readFileSync(join(home, "units"), "utf8").trim().split("\n")
  expect(units).toHaveLength(2)
  expect(new Set(units).size).toBe(2)
})

test("with linger off, or a user manager that does not answer, the start runs outside a scope", () => {
  const { home, bin, run, install } = setup({ sum: "good" })
  fakeSystemd(bin)
  // With linger off, the user manager stops after the last session and
  // takes each scope in it, so a scope would end a runner that lives now.
  expect(parseScript(install().stdout)).toMatchObject({
    scope: "no-linger",
    start: { status: "up" },
  })
  writeFileSync(join(home, "linger"), "yes\n")
  writeFileSync(join(home, "nobus"), "")
  const output = parseScript(run(startScript(VERSION)).stdout)
  expect(output).toMatchObject({ scope: "none", start: { status: "up" } })
  expect(output.scopeError).toStartWith(
    "Failed to connect to user scope bus via local transport",
  )
  expect(existsSync(join(home, "units"))).toBe(false)
  // A systemd-run that fails before start runs leaves the runner to the
  // plain start, once.
  rmSync(join(home, "nobus"))
  writeFileSync(join(home, "old"), "")
  rmSync(join(home, "ran"))
  const old = run(startScript(VERSION))
  expect(old.status).toBe(0)
  expect(parseScript(old.stdout)).toMatchObject({
    scope: "none",
    scopeError: "systemd-run did not start the runner (status 1).",
    start: { status: "up" },
  })
  expect(old.stderr).toContain("unrecognized option '--collect'")
  expect(readFileSync(join(home, "ran"), "utf8")).toBe("start --json\n")
})

test("a start in a scope passes on the exit code and the stderr of start", () => {
  const { home, bin, run, install, binary } = setup({ sum: "good" })
  fakeSystemd(bin)
  writeFileSync(join(home, "linger"), "yes\n")
  expect(install().status).toBe(0)
  writeFileSync(
    binary,
    `#!/bin/sh\necho 'the store is locked' >&2\nprintf '%s\\n' '{"ok":false,"action":"start","error":"The runner did not start."}'\nexit 1\n`,
    { mode: 0o700 },
  )
  const failed = run(startScript(VERSION))
  expect(failed.status).toBe(1)
  expect(parseScript(failed.stdout)).toMatchObject({
    scope: "kept",
    startError: "The runner did not start.",
  })
  expect(failed.stderr).toContain("the store is locked")
})

// Bug: each install keeps every old runner version on the host (desktop
// shell issue 23), about 200MB each.
test("an install keeps the new runner version and the one before, and a folder whose runner still runs", async () => {
  const { home, install } = setup({ sum: "good" })
  const versions = join(home, REMOTE_FOLDER, "versions")
  const folders = () => readdirSync(versions).toSorted()
  // Each install is 100s after the one before: the time of a folder is the
  // time of its last install.
  const installed = (version: string, age: number) => {
    expect(install(version).status).toBe(0)
    const at = Date.now() / 1000 - age
    utimesSync(join(versions, version), at, at)
  }
  installed("0.1.0-pre.1", 300)
  installed("0.1.0-pre.2", 200)
  installed("0.1.0-pre.3", 100)
  expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.3"])

  // A runner of pre.2 still runs: its folder stays until it stops.
  const old = Bun.spawn(
    [join(versions, "0.1.0-pre.2", "tiller-runner"), "serve"],
    { env: { HOME: home }, stdout: "ignore", stderr: "ignore" },
  )
  try {
    // Waits for the process list to show it. The fake runner loops on
    // `sleep 1`, because an `exec sleep` would drop its path from the list.
    const path = join(versions, "0.1.0-pre.2", "tiller-runner")
    const deadline = performance.now() + 5000
    while (
      !Bun.spawnSync(["ps", "-eo", "args="]).stdout.toString().includes(path)
    ) {
      if (performance.now() > deadline) {
        throw new Error(`ps did not list ${path} within 5s`)
      }
      await Bun.sleep(10)
    }
    installed("0.1.0-pre.4", 50)
    expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.3", "0.1.0-pre.4"])
  } finally {
    old.kill()
    await old.exited
  }
  installed("0.1.0-pre.4", 0)
  expect(folders()).toEqual(["0.1.0-pre.3", "0.1.0-pre.4"])
})

// A failed install leaves a folder with no binary, and another app may
// still download into a folder for minutes. Neither may count as the
// version before, or the last version that works goes.
test("a failed or running install removes the last runner version that works", () => {
  const { home, install } = setup({ sum: "good" })
  const versions = join(home, REMOTE_FOLDER, "versions")
  const folders = () => readdirSync(versions).toSorted()
  const age = (path: string, seconds: number) => {
    const at = Date.now() / 1000 - seconds
    utimesSync(path, at, at)
  }
  expect(install("0.1.0-pre.1").status).toBe(0)
  age(join(versions, "0.1.0-pre.1"), 400)
  expect(install("0.1.0-pre.2").status).toBe(0)
  age(join(versions, "0.1.0-pre.2"), 300)
  // pre.3 failed: no binary. pre.4 still downloads.
  const failed = join(versions, "0.1.0-pre.3")
  const fetching = join(versions, "0.1.0-pre.4")
  mkdirSync(failed)
  writeFileSync(join(failed, "SHA256SUMS"), "")
  age(failed, 200)
  mkdirSync(fetching)
  writeFileSync(join(fetching, "tiller-runner.part"), "")
  age(fetching, 100)

  expect(install("0.1.0-pre.5").status).toBe(0)
  expect(folders()).toEqual([
    "0.1.0-pre.2",
    "0.1.0-pre.3",
    "0.1.0-pre.4",
    "0.1.0-pre.5",
  ])

  // An hour later both are stale, and go.
  age(join(fetching, "tiller-runner.part"), 2 * 3600)
  age(fetching, 2 * 3600)
  age(failed, 2 * 3600)
  expect(install("0.1.0-pre.5").status).toBe(0)
  expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.5"])
})

test("a download that does not match SHA256SUMS is removed and never runs", () => {
  const { home, install, binary } = setup({ sum: "bad" })
  const result = install()
  expect(result.status).toBe(3)
  expect(parseScript(result.stdout)).toMatchObject({
    fail: { kind: "checksum" },
    start: null,
  })
  expect(existsSync(binary)).toBe(false)
  expect(existsSync(`${binary}.part`)).toBe(false)
  expect(existsSync(join(home, "ran"))).toBe(false)
})

test("a release with no runner gives no-release", () => {
  const { install } = setup({ sum: "none" })
  expect(parseScript(install().stdout).fail?.kind).toBe("no-release")
})

test("each machine gets the asset of its system, or a clear refusal", () => {
  expect(assetOf({ os: "Linux", cpu: "x86_64", libc: "glibc" })).toEqual({
    asset: "tiller-runner-linux-x64",
  })
  // A Raspberry Pi or an ARM server.
  expect(assetOf({ os: "Linux", cpu: "aarch64", libc: "glibc" })).toEqual({
    asset: "tiller-runner-linux-arm64",
  })
  expect(assetOf({ os: "Darwin", cpu: "arm64", libc: null })).toEqual({
    asset: "tiller-runner-darwin-arm64",
  })
  for (const probe of [
    { os: "Darwin", cpu: "x86_64", libc: null },
    { os: "Linux", cpu: "x86_64", libc: "musl" as const },
    { os: "Linux", cpu: "armv7l", libc: "glibc" as const },
    { os: "FreeBSD", cpu: "amd64", libc: null },
  ]) {
    expect("refused" in assetOf(probe)).toBe(true)
  }
})

test("remove stops the runner and deletes the binaries, and the store of the host stays", () => {
  const { home, run, install } = setup({ sum: "good" })
  expect(install().status).toBe(0)
  // The data folder of runner spec 5.2, with the store of the threads.
  const store = join(home, ".local", "share", "tiller", "runner", "store.db")
  mkdirSync(join(store, ".."), { recursive: true })
  writeFileSync(store, "threads")
  const result = run(removeScript(null))
  expect(result.status).toBe(0)
  expect(result.stdout).toContain("stopped")
  expect(existsSync(join(home, REMOTE_FOLDER))).toBe(false)
  expect(existsSync(store)).toBe(true)
})

/** What a version from before the service prints for `service remove --added`. */
const NO_SUCH_COMMAND = {
  ok: false,
  error: "Usage: tiller-runner service install|remove|status [--json]",
}

/** A fake runner of `version` whose stop prints `stop`. */
function versionRunner(
  home: string,
  version: string,
  stop: object,
  service: object = NO_SUCH_COMMAND,
) {
  const folder = join(home, REMOTE_FOLDER, "versions", version)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, "tiller-runner"),
    `#!/bin/sh\nprintf '%s %s\\n' ${version} "$*" >> "$HOME/ran"\nif [ "$1" = service ]; then printf '%s\\n' '${JSON.stringify(service)}'; else printf '%s\\n' '${JSON.stringify(stop)}'; fi\n`,
    { mode: 0o755 },
  )
}

const OTHER_BINARY = {
  ok: false,
  action: "stop",
  reason: "other-binary",
  binary: "/old/tiller-runner",
  error: "The process with pid 7 runs another binary than this command.",
}

test("a remove from a newer app stops the runner of an older version, and a runner that no version stops keeps its binaries", () => {
  const { home, run } = setup({ sum: "none" })
  // The newer version tries first: the glob puts pre.10 before pre.9.
  versionRunner(home, "0.1.0-pre.10", OTHER_BINARY)
  versionRunner(home, "0.1.0-pre.9", {
    ok: true,
    action: "stop",
    status: "down",
    stopped: true,
  })
  const removed = run(removeScript(null))
  expect(removed.status).toBe(0)
  expect(removed.stdout).toBe("stopped\nremoved\n")
  expect(existsSync(join(home, REMOTE_FOLDER))).toBe(false)
  expect(readFileSync(join(home, "ran"), "utf8")).toBe(
    "0.1.0-pre.10 service remove --added --json\n0.1.0-pre.9 service remove --added --json\n0.1.0-pre.10 stop --json\n0.1.0-pre.9 stop --json\n",
  )

  versionRunner(home, "0.1.0-pre.10", OTHER_BINARY)
  versionRunner(home, "0.1.0-pre.9", OTHER_BINARY)
  for (const script of [removeScript(null), stopScript(null)]) {
    const failed = run(script)
    expect(failed.status).toBe(3)
    expect(failed.stdout).toStartWith("fail stop ")
    expect(failed.stdout).not.toContain("removed")
  }
  expect(existsSync(join(home, REMOTE_FOLDER, "versions", "0.1.0-pre.9"))).toBe(
    true,
  )
})

// Bug: I removed the machine, and after a reboot of the host tiller ran there
// again, with a binary that was gone or with automations that I no longer see.
test("a remove takes the service away before it stops the runner, and a service that stays keeps the machine and its binaries", () => {
  const stopped = { ok: true, action: "stop", status: "down", stopped: true }
  const { home, run } = setup({ sum: "none" })
  // An older version that does not know the command hands on to the next.
  versionRunner(home, "0.1.0-pre.38", stopped)
  versionRunner(home, "0.1.0-pre.40", stopped, {
    ok: false,
    action: "remove",
    os: "linux",
    error: "systemctl --user disable --now failed with status 1.",
  })
  for (const script of [removeScript(null), stopScript(null)]) {
    const failed = run(script)
    expect(failed.status).toBe(3)
    expect(failed.stdout).toStartWith("fail stop ")
  }
  expect(readFileSync(join(home, "ran"), "utf8")).not.toContain("stop --json")

  versionRunner(home, "0.1.0-pre.40", stopped, {
    ok: true,
    action: "remove",
    os: "linux",
  })
  rmSync(join(home, "ran"))
  expect(run(removeScript(null)).stdout).toBe("stopped\nremoved\n")
  expect(readFileSync(join(home, "ran"), "utf8")).toBe(
    "0.1.0-pre.38 service remove --added --json\n0.1.0-pre.40 service remove --added --json\n0.1.0-pre.38 stop --json\n",
  )
})

// A runner that serves with no run file answers `managed: "other"` to every
// stop. A remove that went on would delete the binaries under a live runner,
// and the card would say "Runner removed" while it still serves.
test("a runner that no version started stops the remove, and its binaries stay", () => {
  const { home, run } = setup({ sum: "none" })
  versionRunner(home, "0.1.0-pre.9", {
    ok: false,
    action: "stop",
    managed: "other",
    error: "A runner that `start` did not start serves this data folder.",
  })
  for (const script of [removeScript(null), stopScript(null)]) {
    const failed = run(script)
    expect(failed.status).toBe(3)
    expect(failed.stdout).toStartWith(
      "fail stop A runner that this app did not start",
    )
    expect(failed.stdout).not.toContain("removed")
  }
  expect(
    existsSync(
      join(home, REMOTE_FOLDER, "versions", "0.1.0-pre.9", "tiller-runner"),
    ),
  ).toBe(true)
})

// Measured in podman with systemd 257 and sshd with UsePAM yes: the runner
// stays in the session scope of the ssh login, so KillUserProcesses=yes ends
// it at logout whether linger is on or off.
test("a Linux host that ends the processes of a session at logout stops the runner, also with linger on", () => {
  expect(
    parseProbe("uname Linux x86_64\nkill b true\nlinger yes\n")?.stopsAtLogout,
  ).toBe(true)
  expect(
    parseProbe("uname Linux x86_64\nkill b false\nlinger no\n")?.stopsAtLogout,
  ).toBe(false)
})
