// The bug this guards: after the sign-in (sign-in spec 5.13), loopback no
// longer proves the owner, so `tiller runs` on the host gets 401 on each call
// when it sends no token. On the host, the command runs with the env file of
// the service (docs/host.md), and must send RUNS_API_TOKEN from it as a
// bearer. With no token there, it must say so, and call nothing.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const cli = resolve(import.meta.dir, "../cli.ts")
// A made-up token, in the shape that the config takes.
const token = "0123456789abcdef".repeat(4)
let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tiller-host-token-"))
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

// Runs the command as the host does: bun reads the env file, as for
// `tiller migrate` in docs/host.md.
async function runOnHost(envFile: string, args: string[]) {
  const child = Bun.spawn(["bun", `--env-file=${envFile}`, cli, ...args], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, stdout: stdout.trim(), stderr: stderr.trim() }
}

test("tiller runs on the host sends no token after the sign-in", async () => {
  const seen: (string | null)[] = []
  // A hub after the sign-in: a request with no valid bearer gets 401.
  const hub = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const authorization = request.headers.get("authorization")
      seen.push(authorization)
      if (authorization !== `Bearer ${token}`) {
        return Response.json(
          {
            error: {
              code: "signin_required",
              message: "This request needs a credential.",
            },
          },
          { status: 401 },
        )
      }
      const { pathname } = new URL(request.url)
      if (pathname === "/api/credentials") return Response.json({ pools: [] })
      return Response.json({ feed: [], nextCursor: null })
    },
  })
  try {
    const url = `http://127.0.0.1:${hub.port}`
    const withToken = join(dir, "with-token.env")
    writeFileSync(withToken, `TILLER_URL=${url}\nRUNS_API_TOKEN=${token}\n`)
    expect(await runOnHost(withToken, ["runs", "list"])).toEqual({
      code: 0,
      stdout: "No runs.",
      stderr: "",
    })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((value) => value === `Bearer ${token}`)).toBe(true)

    seen.length = 0
    const noToken = join(dir, "no-token.env")
    writeFileSync(noToken, `TILLER_URL=${url}\nRUNS_API_TOKEN=\n`)
    expect(await runOnHost(noToken, ["runs", "list"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in.",
    })
    expect(seen).toEqual([])
  } finally {
    await hub.stop(true)
  }
})
