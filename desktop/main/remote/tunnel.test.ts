// The connection to an added machine (no-server issue 22), with a fake ssh
// that runs the real start script of the app in a temp home. The runner there
// prints its start line, and a small server plays its socket.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { remoteBridge } from "../bridge"
import { REMOTE_FOLDER } from "./install"
import { machineLinks, type MachineLinks } from "./tunnel"

const VERSION = "0.1.0"

const open: { links: MachineLinks; server: Server; root: string }[] = []

afterEach(() => {
  for (const { links, server, root } of open.splice(0)) {
    links.end()
    server.close()
    server.closeAllConnections()
    rmSync(root, { recursive: true, force: true })
  }
})

/** A host whose runner has the id `runner`, and the links of the app. */
async function host(runner: string) {
  const root = mkdtempSync(join(tmpdir(), "tl-test-"))
  const socket = join(root, "runner.sock")
  const pids = join(root, "pids")
  const bin = join(root, REMOTE_FOLDER, "versions", VERSION)
  mkdirSync(bin, { recursive: true })
  const line = {
    ok: true,
    action: "start",
    status: "up",
    managed: "plain",
    started: false,
    socket,
    id: runner,
    build: null,
  }
  writeFileSync(
    join(bin, "tiller-runner"),
    `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(line)}'\n`,
  )
  chmodSync(join(bin, "tiller-runner"), 0o755)
  // Each connection has a child, as an ssh with a `ProxyCommand` has.
  const ssh = join(root, "ssh")
  writeFileSync(
    ssh,
    `#!/bin/sh
forward=""
while [ $# -gt 0 ]; do
  case "$1" in
    --) shift; break ;;
    -L) forward="$2"; shift ;;
  esac
  shift
done
if [ -n "$forward" ]; then exec ln -s "\${forward#*:}" "\${forward%%:*}"; fi
shift
sleep 600 &
echo "$$ $!" >> '${pids}'
exec env -i HOME='${root}' PATH=/usr/bin:/bin /bin/sh -c "$*"
`,
  )
  chmodSync(ssh, 0o755)
  const reached: string[] = []
  const server = createServer((request, response) => {
    reached.push(`${request.method} ${request.url}`)
    response.setHeader("Content-Type", "application/json")
    response.end(
      JSON.stringify({
        kind: "runner",
        id: runner,
        name: "build-box",
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        checksRunnerId: true,
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  const links = machineLinks({
    ssh,
    changed: () => undefined,
    connected: () => Promise.resolve(),
  })
  open.push({ links, server, root })
  return {
    links,
    reached,
    /** The processes of each connection so far. */
    pids: () =>
      readFileSync(pids, "utf8")
        .trim()
        .split("\n")
        .map((each) => each.split(" ").map(Number)),
  }
}

async function until(check: () => boolean) {
  const end = performance.now() + 10_000
  while (!check()) {
    if (performance.now() > end) throw new Error("It did not happen in 10s.")
    await Bun.sleep(20)
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const machine = (runnerId: string | null) => ({
  id: "m1",
  host: "dev@build-box",
  version: VERSION,
  runnerId,
})

// "I typed a message for the old machine, and the new one at that address ran
// it."
test("a host with another runner gets no request for the old one", async () => {
  const { links, reached } = await host("runner-new")
  links.open(machine("runner-old"))
  await until(() => links.list()[0]?.state === "stopped")
  expect(links.list()).toMatchObject([
    { runnerId: "runner-old", fault: { kind: "replaced" } },
  ])
  const answer = await remoteBridge(links.at)(
    Object.assign(
      new Request("app://app/remote/runner-old/v1/threads/t/commands", {
        method: "POST",
        body: "{}",
      }),
      { initiatorOrigin: "app://app" },
    ),
  )
  expect(answer.status).toBe(503)
  expect(links.at("runner-new")).toBeNull()
  expect(reached).toEqual([])
})

// "The network changed, and my second machine stayed away until I restarted
// the app." "I closed the app, and ssh kept running."
test("a connection that drops comes back by itself, and the quit leaves no process", async () => {
  const { links, pids } = await host("runner-1")
  links.open(machine(null))
  const up = () => links.at("runner-1")?.socket() ?? null
  await until(() => up() !== null)
  const first = up()
  process.kill(pids()[0]?.[0] ?? 0, "SIGKILL")
  await until(() => up() !== null && up() !== first)

  links.end()
  await until(() => !pids().flat().some(alive))
  expect(links.at("runner-1")).toBeNull()
})
