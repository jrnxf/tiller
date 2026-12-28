// A fake ssh for the hidden check of "Add a machine over SSH" (desktop shell
// spec 5.26). It stands in for /usr/bin/ssh through TILLER_DESKTOP_SSH, which
// the app reads only when it runs hidden.
//
// It runs the real scripts of the app on this machine, in a temp home, so
// the check covers the probe, the install with its SHA256SUMS check and the
// real `start --json` of the runner. Nothing leaves the machine:
// - The host key works as in OpenSSH: a host that is not in its own
//   `known_hosts` fails with the line of strict checking. With
//   SSH_ASKPASS_REQUIRE=force, it gives the host key prompt to the askpass,
//   and stores the host only when the answer is the fingerprint.
// - A fake curl serves a release. Its runner is a wrapper that runs
//   runner/main.ts with Bun, and SHA256SUMS holds the hash of that wrapper.
// - The runner gets a short data folder (for its socket) and a fake agent
//   script, so it starts no real agent.
// - The forward of a connection is a link from the local path to the socket.
//
// `TILLER_SSH_TEST=1` puts the ssh and an sshd of this machine in place of the
// fake ssh. The sshd listens on a port of the loopback, and each file of both
// (keys, config, `known_hosts`) is in the temp folder, so no SSH file of the
// user is read. The host then runs the same scripts in the same temp home.

import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"

const MAIN = join(import.meta.dirname, "..", "..", "runner", "main.ts")

/** A fingerprint of the right shape. No key has it. */
export const FAKE_FINGERPRINT =
  "SHA256:9xQd4mLr2VbT7kZcN1wYhF0sPaE6uGjR3oXtIq5Ue8M"

const ASSETS = [
  "tiller-runner-linux-x64",
  "tiller-runner-linux-arm64",
  "tiller-runner-darwin-arm64",
]

export type FakeSsh = {
  /** What the owner types: the user and the host. */
  host: string
  /** The fingerprint of the host key. */
  fingerprint: string
  /** The path for TILLER_DESKTOP_SSH. */
  ssh: string
  /** The hosts that the fake stored on a trust. */
  knownHosts(): string[]
  /** The pid in the run file of the runner, or null. */
  runnerPid(): number | null
  /** The ssh processes that run now. */
  running(): number[]
  /** The host goes off: its runner ends, and no connection to it works. */
  turnOff(): void
  /** Stops the runner by its pid, and removes every file of the fake. */
  stop(): void
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() =>
        address !== null && typeof address === "object"
          ? resolve(address.port)
          : reject(new Error("No port.")),
      )
    })
  })

/** An sshd on the loopback that runs each command with `shell`. */
async function startSshd(root: string, known: string, shell: string) {
  const port = await freePort()
  const file = (name: string) => join(root, name)
  for (const name of ["hostkey", "userkey"]) {
    execFileSync("/usr/bin/ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-f",
      file(name),
    ])
  }
  writeFileSync(
    file("sshd_config"),
    `Port ${port}
ListenAddress 127.0.0.1
HostKey ${file("hostkey")}
AuthorizedKeysFile ${file("userkey.pub")}
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
StrictModes no
PidFile none
ForceCommand ${shell} "$SSH_ORIGINAL_COMMAND"
`,
  )
  writeFileSync(
    file("ssh_config"),
    `Host build-box
  HostName 127.0.0.1
  Port ${port}
  IdentityFile ${file("userkey")}
  IdentitiesOnly yes
  IdentityAgent none
  UserKnownHostsFile ${known}
  GlobalKnownHostsFile /dev/null
  LocalForward 127.0.0.1:${port} 127.0.0.1:9
  ControlPersist yes
`,
  )
  const ssh = file("ssh")
  writeFileSync(
    ssh,
    `#!/bin/sh
echo $$ >> ${quote(file("pids"))}
exec /usr/bin/ssh -F ${quote(file("ssh_config"))} "$@"
`,
  )
  chmodSync(ssh, 0o755)
  const server = spawn(
    "/usr/sbin/sshd",
    ["-D", "-e", "-f", file("sshd_config")],
    {
      stdio: ["ignore", "ignore", "pipe"],
    },
  )
  // It says when it listens.
  await new Promise<void>((resolve, reject) => {
    let text = ""
    server.stderr.on("data", (chunk: Buffer) => {
      text += String(chunk)
      if (text.includes("Server listening")) resolve()
    })
    server.on("exit", () => reject(new Error(`sshd ended: ${text}`)))
  })
  const line = execFileSync("/usr/bin/ssh-keygen", [
    "-l",
    "-f",
    file("hostkey.pub"),
  ])
  return {
    ssh,
    host: `${userInfo().username}@build-box`,
    fingerprint: String(line).split(" ")[1] ?? "",
    stop: () => server.kill("SIGKILL"),
  }
}

export async function startFakeSsh(): Promise<FakeSsh> {
  // Short: the socket of the runner lives under it (104 bytes on macOS).
  const root = mkdtempSync(join(tmpdir(), "fssh-"))
  const home = join(root, "home")
  const bin = join(root, "bin")
  const release = join(root, "release")
  const data = join(root, "data")
  for (const folder of [home, bin, release]) mkdirSync(folder)
  const known = join(root, "known_hosts")
  writeFileSync(known, "")

  const bun = process.versions.bun === undefined ? "bun" : process.execPath
  const runner = `#!/bin/sh\nexec ${quote(bun)} ${quote(MAIN)} "$@"\n`
  const hash = createHash("sha256").update(runner).digest("hex")
  for (const asset of ASSETS) writeFileSync(join(release, asset), runner)
  writeFileSync(
    join(release, "SHA256SUMS"),
    ASSETS.map((asset) => `${hash}  ${asset}\n`).join(""),
  )

  const script = join(root, "script.json")
  // The shape of a result event of the runner (runner/drivers/fake.ts). The
  // check runs no turn, but the runner reads the script when it starts.
  const result = {
    type: "result",
    status: "success",
    subtype: "success",
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: null,
    structuredOutput: null,
    errors: [],
  }
  writeFileSync(
    script,
    JSON.stringify({
      start: { steps: [], result },
      resume: { steps: [], result },
    }),
  )

  writeFileSync(
    join(bin, "curl"),
    `#!/bin/sh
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
file=${quote(release)}/"\${url##*/}"
if [ -f "$file" ]; then cp "$file" "$out"; printf 200; else printf 404; fi
`,
  )
  chmodSync(join(bin, "curl"), 0o755)

  // The shell of the host: the temp home, and nothing of this machine.
  const shell = join(root, "shell")
  writeFileSync(
    shell,
    `#!/bin/sh
exec env -i HOME=${quote(home)} PATH=${quote(`${bin}:/usr/bin:/bin:/usr/sbin:/sbin`)} SHELL=/bin/sh \\
  TILLER_RUNNER_DATA=${quote(data)} TILLER_RUNNER_LOGS=${quote(join(root, "logs"))} \\
  TILLER_RUNNER_FAKE_SCRIPT=${quote(script)} /bin/sh -c "$*"
`,
  )
  chmodSync(shell, 0o755)

  const real =
    process.env.TILLER_SSH_TEST === "1"
      ? await startSshd(root, known, shell)
      : null
  const ssh = join(root, real === null ? "ssh" : "fake-ssh")
  writeFileSync(
    ssh,
    `#!/bin/sh
echo $$ >> ${quote(join(root, "pids"))}
control=""; forward=""; clear=""
while [ $# -gt 0 ]; do
  case "$1" in
    --) shift; break ;;
    -O) control="$2"; shift ;;
    -L) forward="$2"; shift ;;
    -o) case "$2" in ClearAllForwardings=*) clear="\${clear:-$2}" ;; esac; shift ;;
  esac
  shift
done
if [ "$control" = forward ]; then
  # The real ssh clears its own -L too, and says nothing.
  case "$clear" in *=yes) exit 0 ;; esac
  exec ln -s "\${forward#*:}" "\${forward%%:*}"
fi
host="$1"; shift
if ! grep -qxF "$host" ${quote(known)}; then
  if [ "\${SSH_ASKPASS_REQUIRE:-}" = force ] && [ -n "\${SSH_ASKPASS:-}" ]; then
    prompt="The authenticity of host '$host (192.0.2.10)' can't be established.
ED25519 key fingerprint is ${FAKE_FINGERPRINT}.
This key is not known by any other names.
Are you sure you want to continue connecting (yes/no/[fingerprint])? "
    answer=$("$SSH_ASKPASS" "$prompt") || answer=""
    if [ "$answer" != ${quote(FAKE_FINGERPRINT)} ]; then
      echo "Host key verification failed." >&2
      exit 255
    fi
    printf '%s\\n' "$host" >> ${quote(known)}
  else
    echo "No ED25519 host key is known for $host and you have requested strict checking." >&2
    echo "Host key verification failed." >&2
    exit 255
  fi
fi
exec ${quote(shell)} "$@"
`,
  )
  chmodSync(ssh, 0o755)

  const runnerPid = () => {
    try {
      const run = JSON.parse(
        readFileSync(join(data, "runner.json"), "utf8"),
      ) as {
        pid?: unknown
      }
      return typeof run.pid === "number" ? run.pid : null
    } catch {
      return null
    }
  }

  const turnOff = () => {
    writeFileSync(
      shell,
      "#!/bin/sh\necho 'ssh: connect to host build-box port 22: Connection timed out' >&2\nexit 255\n",
    )
    stopRunner()
  }

  const stopRunner = () => {
    const pid = runnerPid()
    if (pid === null) return
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Gone already.
    }
  }

  const host = real?.host ?? "dev@build-box"
  return {
    ssh: real?.ssh ?? ssh,
    host,
    fingerprint: real?.fingerprint ?? FAKE_FINGERPRINT,
    knownHosts: () => {
      const lines = readFileSync(known, "utf8")
        .split("\n")
        .filter((line) => line !== "")
      // The real ssh writes its address and its key.
      return real === null ? lines : lines.length > 0 ? [host] : []
    },
    runnerPid,
    turnOff,
    running: () =>
      readFileSync(join(root, "pids"), "utf8")
        .trim()
        .split("\n")
        .map(Number)
        .filter((pid) => {
          try {
            return process.kill(pid, 0)
          } catch {
            return false
          }
        }),
    stop() {
      real?.stop()
      stopRunner()
      rmSync(root, { recursive: true, force: true })
    },
  }
}
