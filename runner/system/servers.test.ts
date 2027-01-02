// The ports of a thread, read from the real system: `lsof` on a Mac, `/proc`
// on Linux (CI).
import { afterEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { killGroup } from "../drivers/claude/process"
import { openServers, parseProcTcp, startCommand } from "./servers"

const ends: (() => unknown)[] = []
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end()
})

const SERVER = `
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response("<p>here</p>", { headers: { "Content-Type": "text/html" } }),
})
console.log(server.port)
// Not a page: an app must not offer it.
Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
`

/** A project whose `bun run dev` runs a server. Gives its port. */
async function project(folder: string): Promise<number> {
  await mkdir(folder, { recursive: true })
  await Bun.write(join(folder, "serve.ts"), SERVER)
  await Bun.write(
    join(folder, "package.json"),
    JSON.stringify({ scripts: { dev: `${process.execPath} serve.ts` } }),
  )
  const child = Bun.spawn([process.execPath, "run", "--silent", "dev"], {
    cwd: folder,
    stdout: "pipe",
    stderr: "ignore",
    detached: true,
  })
  ends.push(() => killGroup(child.pid))
  const { value } = await child.stdout.getReader().read()
  return Number(new TextDecoder().decode(value))
}

test("a server shows for the thread of its folder, with what started it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "café-"))
  ends.push(() => rm(folder, { recursive: true, force: true }))
  const nested = join(folder, "worktrees", "a")
  const [port, nestedPort] = await Promise.all([
    project(folder),
    project(nested),
  ])
  const servers = openServers()
  const command = expect.stringContaining("run --silent dev") as string
  const threads = [folder, nested]
  // A worktree inside the checkout keeps its own server.
  expect(await servers.in(folder, threads)).toEqual([{ port, command }])
  expect(await servers.in(nested, threads)).toEqual([
    { port: nestedPort, command },
  ])
  expect(await servers.in(join(folder, "gone"), threads)).toEqual([])
})

test("the command goes up through the scripts and stops at an agent", () => {
  const all = new Map([
    [1, { parent: 0, group: 1, command: "/sbin/launchd" }],
    [10, { parent: 1, group: 10, command: "/opt/bin/claude --resume" }],
    [11, { parent: 10, group: 11, command: "/bin/zsh -c bun run dev" }],
    [12, { parent: 11, group: 11, command: "/home/user/.bun/bin/bun run dev" }],
    [13, { parent: 12, group: 11, command: "/bin/sh -c next dev" }],
    [
      14,
      {
        parent: 13,
        group: 11,
        command: "node /app/node_modules/.bin/next dev",
      },
    ],
    // It listens in a child of its own.
    [15, { parent: 14, group: 11, command: "next-server (v15)" }],
    [20, { parent: 1, group: 20, command: "node /app/node_modules/.bin/vite" }],
    // With no script: an agent ran the tool itself.
    [
      30,
      {
        parent: 10,
        group: 30,
        command: "node /app/node_modules/.bin/next dev",
      },
    ],
    [31, { parent: 30, group: 30, command: "next-server (v15)" }],
  ])
  expect(startCommand(14, all)).toBe("bun run dev")
  expect(startCommand(15, all)).toBe("bun run dev")
  expect(startCommand(20, all)).toBe("vite")
  expect(startCommand(31, all)).toBe("next dev")
})

test("a listener on another address of the machine does not count", () => {
  const row = (address: string, inode: number) =>
    `   0: ${address}:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1`
  const text = ["header", row("0100007F", 7), row("0A01A8C0", 8)].join("\n")
  expect([...parseProcTcp(text)]).toEqual([
    ["7", { port: 5173, host: "127.0.0.1" }],
  ])
})
