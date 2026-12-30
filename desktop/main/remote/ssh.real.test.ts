// The trust step against a real sshd on loopback. The bug: a new OpenSSH
// changes the host key prompt, and the app can no longer add a host. It
// runs only with TILLER_SSH_TEST=1, so `bun preflight` and CI skip it:
//
//   TILLER_SSH_TEST=1 bun test desktop/main/remote/ssh.real.test.ts
//
// It uses its own sshd, its own keys, its own `known_hosts` and its own ssh
// config in a temp folder, so it reads and writes no SSH file of the user.

import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"

import { runSsh, SSH } from "./ssh"
import { readHostKey, trustHostKey } from "./trust"

const enabled = process.env.TILLER_SSH_TEST === "1"
const root = enabled ? mkdtempSync(join(tmpdir(), "ssh-real-")) : ""
const sshd = { pid: 0 }

afterAll(() => {
  if (sshd.pid !== 0) {
    try {
      process.kill(sshd.pid, "SIGTERM")
    } catch {
      // Gone already.
    }
  }
  if (root !== "") rmSync(root, { recursive: true, force: true })
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => {
        if (address !== null && typeof address === "object")
          resolve(address.port)
        else reject(new Error("No port."))
      })
    })
  })
}

describe.skipIf(!enabled)("the trust step with a real sshd", () => {
  test("the app reads the host key, ssh stores it after the trust, and then connects with BatchMode", async () => {
    const keygen = (file: string) =>
      execFileSync("/usr/bin/ssh-keygen", [
        "-q",
        "-t",
        "ed25519",
        "-N",
        "",
        "-f",
        file,
      ])
    keygen(join(root, "host"))
    keygen(join(root, "user"))
    writeFileSync(
      join(root, "authorized_keys"),
      readFileSync(join(root, "user.pub")),
    )
    const port = await freePort()
    writeFileSync(
      join(root, "sshd_config"),
      [
        `Port ${port}`,
        "ListenAddress 127.0.0.1",
        `HostKey ${join(root, "host")}`,
        `AuthorizedKeysFile ${join(root, "authorized_keys")}`,
        "PasswordAuthentication no",
        "KbdInteractiveAuthentication no",
        "UsePAM no",
        "StrictModes no",
        `PidFile ${join(root, "sshd.pid")}`,
        "",
      ].join("\n"),
    )
    const server = spawn(
      "/usr/sbin/sshd",
      ["-D", "-e", "-f", join(root, "sshd_config")],
      {
        stdio: ["ignore", "ignore", "pipe"],
      },
    )
    sshd.pid = server.pid ?? 0
    const config = join(root, "ssh_config")
    writeFileSync(
      config,
      [
        "Host test-host",
        "  HostName 127.0.0.1",
        `  Port ${port}`,
        `  User ${userInfo().username}`,
        `  IdentityFile ${join(root, "user")}`,
        "  IdentitiesOnly yes",
        `  UserKnownHostsFile ${join(root, "known_hosts")}`,
        "",
      ].join("\n"),
    )
    const call = { ssh: SSH, host: "test-host", folder: join(root, "app") }
    const extra = ["-F", config]
    // The fixed options with `-F`: runSsh puts `extra` first.
    const batch = () => runSsh({ ...call, command: ["true"], extra })

    // Wait for the sshd to listen: a refused connect is "unreachable".
    let first = await batch()
    for (
      let tries = 0;
      first.fault?.kind === "unreachable" && tries < 50;
      tries += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      first = await batch()
    }
    expect(first.fault?.kind).toBe("unknown-key")

    const shown =
      execFileSync("/usr/bin/ssh-keygen", ["-l", "-f", join(root, "host.pub")])
        .toString()
        .split(" ")[1] ?? ""
    const read = await readHostKey({ ...call, extra })
    expect(read).toEqual({
      ok: true,
      key: { type: "ED25519", fingerprint: shown },
    })

    expect(
      await trustHostKey({ ...call, extra, fingerprint: "SHA256:wrong" }),
    ).toMatchObject({
      ok: false,
    })
    expect(await trustHostKey({ ...call, extra, fingerprint: shown })).toEqual({
      ok: true,
    })
    expect(readFileSync(join(root, "known_hosts"), "utf8")).toContain(
      "ssh-ed25519",
    )

    const after = await batch()
    expect(after.status).toBe(0)
    expect(after.fault).toBeNull()
  }, 60_000)
})
