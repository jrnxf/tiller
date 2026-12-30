// The trust step of a new host (desktop shell spec 5.26). ssh itself shows
// and stores the host key, so the app writes no SSH file: with
// `SSH_ASKPASS_REQUIRE=force` and `BatchMode=no`, ssh gives its host key
// prompt, with the fingerprint, to an askpass program. An answer that is the
// fingerprint makes ssh write `known_hosts`. Another answer is refused.
//
// The askpass answers only that prompt. The first run reads the fingerprint
// and refuses, so the owner sees it in the app. The second run answers with
// the fingerprint that the owner saw, and only when ssh shows that one
// again. A passphrase or a password prompt always gets a refusal, so no
// fingerprint goes out as a password, and the owner never types one here.

import { randomUUID } from "node:crypto"
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { runSsh, type SshFault } from "./ssh"

export const ASKPASS_FILE = "askpass"

/**
 * The askpass program. ssh gives the prompt as the first argument. A host
 * key prompt has the line "<type> key fingerprint is SHA256:<base64>." and
 * asks "Are you sure you want to continue connecting". OpenSSH 10.3 writes
 * "key fingerprint is: SHA256:…", with a colon.
 */
export const ASKPASS_SCRIPT = `#!/bin/sh
case "$1" in
  *"key fingerprint is"*"SHA256:"*"continue connecting"*) ;;
  *) exit 1 ;;
esac
line=$(printf '%s\\n' "$1" | grep 'key fingerprint is:\\{0,1\\} SHA256:' | head -n 1)
fingerprint=$(printf '%s\\n' "$line" | sed 's/.*key fingerprint is:\\{0,1\\} \\(SHA256:[A-Za-z0-9+/=]*\\).*/\\1/')
if [ -n "\${TILLER_TRUST_OUT:-}" ]; then
  printf '%s\\n' "$line" > "$TILLER_TRUST_OUT"
  exit 1
fi
if [ -z "$fingerprint" ] || [ "$fingerprint" != "\${TILLER_TRUST_FINGERPRINT:-}" ]; then
  exit 1
fi
printf '%s\\n' "$fingerprint"
`

/** Writes the askpass in `folder` (mode 700), and gives its path. */
export function writeAskpass(folder: string): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  chmodSync(folder, 0o700)
  const path = join(folder, ASKPASS_FILE)
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, ASKPASS_SCRIPT, { flag: "wx", mode: 0o700 })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
  return path
}

export type HostKey = {
  /** Such as "ED25519". */
  type: string
  /** Such as "SHA256:…", as ssh shows it. */
  fingerprint: string
}

/** The host key in the line that the askpass kept, or null. */
export function parseKeyLine(line: string): HostKey | null {
  const match = /(\S+) key fingerprint is:? (SHA256:[A-Za-z0-9+/=]+)/.exec(line)
  if (match === null) return null
  const [, type, fingerprint] = match
  if (type === undefined || fingerprint === undefined) return null
  return { type, fingerprint }
}

type TrustCall = {
  ssh: string
  host: string
  /** The folder of the askpass, in the data folder of the app. */
  folder: string
  /** More options of ssh, such as `-F` in a test. */
  extra?: readonly string[]
  timeoutMs?: number
}

const TRUST_OPTIONS = [
  "-o",
  "BatchMode=no",
  "-o",
  "StrictHostKeyChecking=ask",
] as const

function askpassEnv(askpass: string, extra: NodeJS.ProcessEnv) {
  return {
    ...process.env,
    SSH_ASKPASS: askpass,
    SSH_ASKPASS_REQUIRE: "force",
    ...extra,
  }
}

export type ReadKeyResult =
  | { ok: true; key: HostKey }
  /** ssh connected: the key is in `known_hosts` already. */
  | { ok: true; key: null }
  | { ok: false; fault: SshFault }

/** Reads the host key that ssh shows for a host that it does not know. */
export async function readHostKey(call: TrustCall): Promise<ReadKeyResult> {
  const askpass = writeAskpass(call.folder)
  const out = join(call.folder, `hostkey-${randomUUID()}`)
  try {
    const result = await runSsh({
      ssh: call.ssh,
      host: call.host,
      command: ["true"],
      extra: [...TRUST_OPTIONS, ...(call.extra ?? [])],
      env: askpassEnv(askpass, { TILLER_TRUST_OUT: out }),
      timeoutMs: call.timeoutMs,
    })
    if (result.status === 0) return { ok: true, key: null }
    let line = ""
    try {
      line = readFileSync(out, "utf8")
    } catch {
      // No host key prompt: the fault of ssh says why.
    }
    const key = parseKeyLine(line)
    if (key !== null) return { ok: true, key }
    return {
      ok: false,
      fault: result.fault ?? {
        kind: "unreachable",
        line: result.stderr.trim() || "ssh failed.",
      },
    }
  } finally {
    rmSync(out, { force: true })
  }
}

export type TrustResult = { ok: true } | { ok: false; fault: SshFault }

/** True for a fingerprint in the shape that ssh shows ("SHA256:<base64>"). */
export function fingerprintShaped(value: string): boolean {
  return /^SHA256:[A-Za-z0-9+/=]+$/.test(value)
}

/**
 * Connects once with the fingerprint that the owner saw, so ssh writes the
 * key to `known_hosts`. A key that differs from it is refused.
 */
export async function trustHostKey(
  call: TrustCall & { fingerprint: string },
): Promise<TrustResult> {
  if (!fingerprintShaped(call.fingerprint)) {
    return {
      ok: false,
      fault: {
        kind: "unknown-key",
        line: "The fingerprint has a wrong shape.",
      },
    }
  }
  const askpass = writeAskpass(call.folder)
  const result = await runSsh({
    ssh: call.ssh,
    host: call.host,
    command: ["true"],
    extra: [...TRUST_OPTIONS, ...(call.extra ?? [])],
    env: askpassEnv(askpass, { TILLER_TRUST_FINGERPRINT: call.fingerprint }),
    timeoutMs: call.timeoutMs,
  })
  if (result.status === 0) return { ok: true }
  return {
    ok: false,
    fault: result.fault ?? {
      kind: "unreachable",
      line: result.stderr.trim() || "ssh failed.",
    },
  }
}
