// The trust step. The bugs: the fingerprint goes out as a password, a key
// that differs from the one the owner saw gets trusted, and a changed host
// key gets trusted with one click.

import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { faultOf } from "./ssh"
import { ASKPASS_SCRIPT, parseKeyLine } from "./trust"

const FINGERPRINT = "SHA256:6pE0yXvGcmN0V2oRk3tq9bP0x8m8Yd0rWq4lJmVb1sA"

// The prompt of OpenSSH 10.0 for a host that it does not know.
const KEY_PROMPT = `The authenticity of host '[192.0.2.10]:22 ([192.0.2.10]:22)' can't be established.
ED25519 key fingerprint is ${FINGERPRINT}.
This key is not known by any other names.
Are you sure you want to continue connecting (yes/no/[fingerprint])? `

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

function askpass(prompt: string, env: Record<string, string>) {
  const run = Bun.spawnSync(["sh", "-c", ASKPASS_SCRIPT, "askpass", prompt], {
    env: { PATH: "/usr/bin:/bin", ...env },
  })
  return { status: run.exitCode, out: run.stdout.toString() }
}

test("the askpass answers only the host key prompt, and only with the key that the owner saw", () => {
  const trust = { TILLER_TRUST_FINGERPRINT: FINGERPRINT }
  expect(askpass(KEY_PROMPT, trust)).toEqual({
    status: 0,
    out: `${FINGERPRINT}\n`,
  })
  // OpenSSH 10.3 puts a colon after "is".
  const colon = KEY_PROMPT.replace("fingerprint is ", "fingerprint is: ")
  expect(askpass(colon, trust)).toEqual({ status: 0, out: `${FINGERPRINT}\n` })
  // Another key than the one the owner saw.
  expect(
    askpass(KEY_PROMPT.replace(FINGERPRINT, "SHA256:other"), trust),
  ).toEqual({
    status: 1,
    out: "",
  })
  // A passphrase or a password prompt never gets the fingerprint.
  for (const prompt of [
    "Enter passphrase for key '/home/user/.ssh/id_ed25519': ",
    "user@192.0.2.10's password: ",
    `${FINGERPRINT} password: `,
  ]) {
    expect(askpass(prompt, trust)).toEqual({ status: 1, out: "" })
  }

  // The first run keeps the line of the key and refuses.
  const folder = mkdtempSync(join(tmpdir(), "trust-"))
  folders.push(folder)
  const out = join(folder, "line")
  expect(askpass(KEY_PROMPT, { TILLER_TRUST_OUT: out }).status).toBe(1)
  expect(parseKeyLine(readFileSync(out, "utf8"))).toEqual({
    type: "ED25519",
    fingerprint: FINGERPRINT,
  })
})

test("a changed host key maps to changed-key, which has no trust button", () => {
  const stderr = `@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!
Host key for 192.0.2.10 has changed and you have requested strict checking.
Host key verification failed.`
  expect(faultOf(255, stderr)).toEqual({
    kind: "changed-key",
    line: "Host key for 192.0.2.10 has changed and you have requested strict checking.",
  })
  expect(
    faultOf(
      255,
      "No ED25519 host key is known for 192.0.2.10 and you have requested strict checking.\nHost key verification failed.",
    )?.kind,
  ).toBe("unknown-key")
  expect(
    faultOf(255, "user@192.0.2.10: Permission denied (publickey).")?.kind,
  ).toBe("no-sign-in")
  // The exit of the command on the remote is not a fault of ssh.
  expect(faultOf(3, "Permission denied")).toBeNull()
})
