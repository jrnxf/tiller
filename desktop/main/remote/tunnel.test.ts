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

import { type RemoteFault, type RemoteMachine } from "../../contract"
import { installElectron } from "../../test/electron-mock"
import { remoteBridge } from "../bridge"
import { REMOTE_FOLDER } from "./install"
import { readMachines, writeMachines } from "./machines"
import { machineLinks, type MachineLinks } from "./tunnel"

// remote.ts imports `electron` for its trust dialog: the fake comes first.
installElectron()
const { claimRunner, recheckHere } = await import("../remote")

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
async function host(
  runner: string,
  options: {
    /** What the info says beside the id. */
    info?: object
    claim?: (
      id: string,
      runner: { runnerId: string; name: string },
    ) => Promise<RemoteFault | null>
  } = {},
) {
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
        ...(options.info ?? { checksRunnerId: true }),
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  const links = machineLinks({
    ssh,
    changed: () => undefined,
    claim: options.claim ?? (() => Promise.resolve(null)),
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

// "I replaced a machine whose runner was old. It took my message for the
// machine before, because it does not read the id of a request."
test("a runner that does not say that it checks the id of a request gets none", async () => {
  const { links, reached } = await host("runner-1", { info: {} })
  links.open(machine("runner-1"))
  await until(() => links.list()[0]?.state === "stopped")
  expect(links.list()).toMatchObject([{ fault: { kind: "version" } }])
  expect(links.at("runner-1")?.socket()).toBeNull()
  expect(reached).toEqual(["GET /v1/info"])
})

const card = (
  id: string,
  host: string,
  runnerId: string | null,
): RemoteMachine => ({
  id,
  host,
  os: "Linux",
  cpu: "x86_64",
  version: VERSION,
  name: null,
  runnerId,
  state: "up",
  managed: "plain",
  agents: [],
  stopsAtLogout: false,
  logoutScope: null,
  atReboot: null,
  lostEnv: [],
  pushKey: null,
  homeVersion: null,
  fault: null,
  checkedAt: 0,
})

// "My first machine was off, and my message for it ran on the second one."
test("a card whose host has the runner of an earlier card connects to nothing, also when the first one is off", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tl-test-"))
  try {
    const socket = join(folder, "none.sock")
    const { links, reached } = await host("runner-A", {
      claim: (id, runner) => claimRunner({ folder, socket }, id, runner),
    })
    const first = card("m1", "dev@a-box", "runner-A")
    // The second card can also hold the id from before this check.
    for (const saved of [null, "runner-A"]) {
      const second = card("m2", "dev@b-box", saved)
      await writeMachines(folder, [first, second])
      links.open(second)
      await until(() => links.list()[0]?.state === "stopped")
      expect(links.list()).toMatchObject([
        { runnerId: null, fault: { kind: "duplicate" } },
      ])
      expect(links.list()[0]?.fault?.message).toContain("dev@a-box")
      expect(links.at("runner-A")).toBeNull()
      expect(readMachines(folder)).toMatchObject([
        first,
        { id: "m2", runnerId: null, state: "down" },
      ])
    }
    expect(new Set(reached)).toEqual(new Set(["GET /v1/info"]))

    // The first card keeps its runner, whichever connects first.
    await writeMachines(folder, [first, card("m2", "dev@b-box", "runner-A")])
    links.close("m2")
    links.open(first)
    await until(() => Boolean(links.at("runner-A")?.socket()))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

// "The runner of this Mac was off. An added machine with a copy of its data
// took the messages for this Mac, and it kept them when the runner came up."
test("a machine that has the runner id of this Mac is refused when the runner of this Mac comes up", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tl-test-"))
  const socket = join(folder, "here.sock")
  const mac = createServer((_request, response) => {
    response.setHeader("Content-Type", "application/json")
    response.end(
      JSON.stringify({
        kind: "runner",
        id: "runner-A",
        name: "mac",
        versions: { min: 1, max: 1 },
      }),
    )
  })
  try {
    const { links } = await host("runner-A", {
      claim: (id, runner) => claimRunner({ folder, socket }, id, runner),
    })
    const added = card("m1", "dev@a-box", "runner-A")
    await writeMachines(folder, [added])
    links.open(added)
    await until(() => Boolean(links.at("runner-A")?.socket()))

    await new Promise<void>((resolve) => mac.listen(socket, resolve))
    await recheckHere({ folder, socket }, links)
    await until(() => links.list()[0]?.state === "stopped")
    expect(links.list()).toMatchObject([
      { runnerId: null, fault: { kind: "duplicate" } },
    ])
    expect(links.at("runner-A")).toBeNull()
  } finally {
    mac.close()
    mac.closeAllConnections()
    rmSync(folder, { recursive: true, force: true })
  }
})
