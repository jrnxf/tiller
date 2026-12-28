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

import { createHash } from "node:crypto"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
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
  /** The path for TILLER_DESKTOP_SSH. */
  ssh: string
  /** The hosts that the fake stored on a trust. */
  knownHosts(): string[]
  /** The pid in the run file of the runner, or null. */
  runnerPid(): number | null
  /** Stops the runner by its pid, and removes every file of the fake. */
  stop(): void
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

export function startFakeSsh(): FakeSsh {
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

  const ssh = join(root, "ssh")
  writeFileSync(
    ssh,
    `#!/bin/sh
while [ $# -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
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
exec env -i HOME=${quote(home)} PATH=${quote(`${bin}:/usr/bin:/bin:/usr/sbin:/sbin`)} SHELL=/bin/sh \\
  TILLER_RUNNER_DATA=${quote(data)} TILLER_RUNNER_LOGS=${quote(join(root, "logs"))} \\
  TILLER_RUNNER_FAKE_SCRIPT=${quote(script)} /bin/sh -c "$*"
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

  return {
    ssh,
    knownHosts: () =>
      readFileSync(known, "utf8")
        .split("\n")
        .filter((line) => line !== ""),
    runnerPid,
    stop() {
      const pid = runnerPid()
      if (pid !== null) {
        try {
          process.kill(pid, "SIGKILL")
        } catch {
          // Gone already.
        }
      }
      rmSync(root, { recursive: true, force: true })
    },
  }
}
