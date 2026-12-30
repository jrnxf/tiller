// The runner version of a machine over SSH (desktop shell spec 5.26), with
// a fake ssh that runs the real start script of the app in a temp home. The
// home holds fake runner binaries in `~/.tiller/runner/versions/`, as an
// install leaves them.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, expect, spyOn, test } from "bun:test"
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

import { type RemoteMachine } from "../contract"
import { installElectron } from "../test/electron-mock"
import { tidyPage } from "./remote/home"
import { REMOTE_FOLDER, versionOf } from "./remote/install"
import { MACHINES_FILE, readMachines, writeMachines } from "./remote/machines"

// remote.ts imports `electron` for its trust dialog: the fake comes first.
installElectron()
const { addMachine, reconnectMachine, removeMachine } = await import("./remote")

const roots: string[] = []

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A temp home, a data folder of the app and an ssh that runs in the home. */
function host() {
  const root = mkdtempSync(join(tmpdir(), "remote-"))
  roots.push(root)
  const home = join(root, "home")
  const folder = join(root, "app")
  mkdirSync(home)
  mkdirSync(folder)
  const ssh = join(root, "ssh")
  writeFileSync(
    ssh,
    `#!/bin/sh
while [ $# -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
shift
exec env -i HOME='${home}' PATH='${home}/bin':/usr/bin:/bin /bin/sh -c "$*"
`,
  )
  chmodSync(ssh, 0o755)
  return { home, folder, ssh }
}

/** A runner binary of `version` whose `start --json` prints `line`. */
function runner(home: string, version: string, line: object) {
  const folder = join(home, REMOTE_FOLDER, "versions", version)
  mkdirSync(folder, { recursive: true })
  const bin = join(folder, "tiller-runner")
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(line)}'\n`)
  chmodSync(bin, 0o755)
}

const UP = {
  ok: true,
  action: "start",
  status: "up",
  managed: "plain",
  started: false,
  socket: "/home/user/.local/state/tiller-runner/runner.sock",
  id: "runner-1",
  build: null,
}

async function known(
  folder: string,
  version: string,
  extra: Partial<RemoteMachine> = {},
): Promise<RemoteMachine> {
  const machine: RemoteMachine = {
    id: "m1",
    host: "dev@build-box",
    os: "Linux",
    cpu: "x86_64",
    version,
    name: null,
    runnerId: null,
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
    ...extra,
  }
  await writeMachines(folder, [machine])
  return machine
}

const deps = (
  folder: string,
  ssh: string,
  version: string,
  socket = join(folder, "runner.sock"),
) => ({
  folder,
  socket,
  ssh,
  version,
  emit: () => undefined,
})

// After an app update, the host still holds only the runner of the add.
// A Reconnect that started the version of the app would fail with "The
// runner is not on the host". The saved version is the one that the card
// compares with the app for its version notice.
test("Reconnect after an app update starts the runner version on the host and keeps that version", async () => {
  const { home, folder, ssh } = host()
  runner(home, "0.1.0-pre.9", UP)
  await known(folder, "0.1.0-pre.9")

  const result = await reconnectMachine(deps(folder, ssh, "0.1.0-pre.10"), "m1")
  expect(result).toMatchObject({
    ok: true,
    machine: { state: "up", version: "0.1.0-pre.9", managed: "plain" },
  })
  const [saved] = readMachines(folder)
  expect(saved?.version).toBe("0.1.0-pre.9")
})

// A start that finds the runner running leaves it where an earlier start
// put it (runner issue 39). A Reconnect that dropped the saved scope would
// swap the linger notice of the card for one that contradicts it.
test("Reconnect to a runner that runs already keeps the saved logout scope", async () => {
  const { home, folder, ssh } = host()
  runner(home, "0.1.0-pre.9", UP)
  await known(folder, "0.1.0-pre.9", {
    stopsAtLogout: true,
    logoutScope: "no-linger",
  })

  await reconnectMachine(deps(folder, ssh, "0.1.0-pre.9"), "m1")
  const [saved] = readMachines(folder)
  expect(saved?.logoutScope).toBe("no-linger")
})

// A runner of another binary keeps serving (runner spec 5.19). The machine
// must carry the version that serves, or count as a runner that the app did
// not start.
test("a runner of another binary shows its own version from the versions folder, and counts as not started by the app outside it", async () => {
  const { home, folder, ssh } = host()
  const older = join(
    home,
    REMOTE_FOLDER,
    "versions",
    "0.1.0-pre.8",
    "tiller-runner",
  )
  runner(home, "0.1.0-pre.10", { ...UP, stale: true, binary: older })
  await known(folder, "0.1.0-pre.10")
  const call = deps(folder, ssh, "0.1.0-pre.10")

  const inside = await reconnectMachine(call, "m1")
  expect(inside.machine).toMatchObject({
    version: "0.1.0-pre.8",
    managed: "plain",
  })

  // The saved version is now pre.8, so the next Reconnect starts that one.
  runner(home, "0.1.0-pre.8", {
    ...UP,
    stale: true,
    binary: "/opt/tiller-runner",
  })
  const outside = await reconnectMachine(call, "m1")
  // The version that the app installed stays for Reconnect. The card hides it.
  expect(outside.machine).toMatchObject({
    version: "0.1.0-pre.8",
    managed: "other",
  })

  for (const path of [
    "/opt/tiller-runner",
    `/home/user/${REMOTE_FOLDER}/versions/0.1.0-pre.8/tiller-runner/x`,
    `/home/user/${REMOTE_FOLDER}/versions/../tiller-runner`,
    `/home/user/${REMOTE_FOLDER}/versions/0.1.0-pre.8/other`,
  ]) {
    expect(versionOf(path)).toBeNull()
  }
})

// "Remove from this Mac" while the host answers and its runner does not
// stop: the machine stays, so the owner learns that a runner still runs
// there (the dialog text of the Machines page says so).
test("Remove from this Mac keeps the machine when the runner on the host does not stop", async () => {
  const { home, folder, ssh } = host()
  runner(home, "0.1.0-pre.9", {
    ok: false,
    action: "stop",
    managed: "other",
    error: "A runner that `start` did not start serves this data folder.",
  })
  await known(folder, "0.1.0-pre.9")

  const result = await removeMachine(
    deps(folder, ssh, "0.1.0-pre.9"),
    "m1",
    "mac",
  )
  expect(result).toMatchObject({ ok: false, fault: { kind: "stop" } })
  expect(readMachines(folder)).toHaveLength(1)
})

// "The machine that I added finished, and my phone stayed quiet", and "each
// user of the host read my push key in the list of processes".
test("Reconnect gives the push key of this Mac to the host on stdin only, and the page of this Mac may read the host", async () => {
  const { home, folder, ssh } = host()
  const door = "https://build.example.com"
  const mac = "https://mac.example.com"
  const keys = { publicKey: "public-1", privateKey: "private-1" }
  const puts: unknown[] = []
  const socket = join(folder, "runner.sock")
  const local = Bun.serve({
    unix: socket,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === "/v1/push/keys") return Response.json(keys)
      if (pathname === "/v1/home") {
        return Response.json({ home: null, door: mac, push: null })
      }
      if (request.method === "PUT") {
        puts.push([request.method, pathname, await request.json()])
      }
      return Response.json({ machines: [] })
    },
  })
  const warn = spyOn(console, "warn").mockImplementation(() => undefined)
  try {
    const call = deps(folder, ssh, "0.1.0-pre.9", socket)
    const saved = () => readMachines(folder)[0]?.pushKey
    /** A runner that notes what it gets, and gives `answer` to `home`. */
    const hostRunner = (answer: object, takesHome = true) => {
      runner(home, "0.1.0-pre.9", {})
      writeFileSync(
        join(home, REMOTE_FOLDER, "versions/0.1.0-pre.9/tiller-runner"),
        `#!/bin/sh
if [ "$1" = home ]; then
  echo "$@" > "$HOME/args"; env > "$HOME/env"; cat > "$HOME/stdin"
  cp '${join(folder, MACHINES_FILE)}' "$HOME/cards"
  printf 'Welcome to {the host}\\n%s\\n' '${JSON.stringify(answer)}'
else
  printf '%s\\n' '${JSON.stringify({ ...UP, takesHome })}'
fi
`,
      )
    }
    await known(folder, "0.1.0-pre.9")

    // An older runner takes an unknown command as a start of the runner.
    hostRunner({}, false)
    await reconnectMachine(call, "m1")
    expect(await Bun.file(join(home, "args")).exists()).toBe(false)
    expect(saved()).toBeNull()

    hostRunner({ ok: true, home: mac, door, push: "shared" })
    await reconnectMachine(call, "m1")
    const read = (name: string) => readFileSync(join(home, name), "utf8")
    expect(JSON.parse(read("stdin"))).toEqual({ push: keys, home: mac })
    expect(read("args").trim()).toBe("home --json")
    expect(read("env")).not.toContain(keys.privateKey)
    expect(saved()).toBe("shared")
    // A quit in the middle of an add must leave a card that says what the
    // host holds. The host saw the file of the app when it got the key.
    expect(JSON.parse(read("cards"))).toMatchObject({
      machines: [{ id: "m1", homeVersion: "0.1.0-pre.9", pushKey: null }],
    })
    expect(puts).toEqual([
      ["PUT", "/v1/door/machines", { key: "ssh:m1", origin: door }],
    ])

    // A try that fails does not say that the phone lost the machine.
    hostRunner({ ok: false, error: "No runner answers." })
    expect(await reconnectMachine(call, "m1")).toMatchObject({ ok: true })
    expect(saved()).toBe("shared")
    expect(JSON.stringify(warn.mock.calls)).not.toContain(keys.privateKey)

    hostRunner({ ok: true, home: mac, door: null, push: "own" })
    await reconnectMachine(call, "m1")
    expect(saved()).toBe("own")
  } finally {
    warn.mockRestore()
    await local.stop(true)
  }
})

/** The runner of this Mac with the rows of its page, and a host with one. */
function macWithRows(folder: string, start: { key: string; origin: string }[]) {
  const socket = join(folder, "runner.sock")
  let rows = start
  const serve = () =>
    Bun.serve({
      unix: socket,
      async fetch(request) {
        if (request.method === "PUT") {
          const { key } = (await request.json()) as { key: string }
          rows = rows.filter((row) => row.key !== key)
        }
        return Response.json({ machines: rows })
      },
    })
  return { serve, keys: () => rows.map(({ key }) => key) }
}

const row = (key: string) => ({ key, origin: "https://build.example.com" })

// "I removed a machine while tiller did not run on my Mac, and my page may
// still send data to it a month later."
test("a machine with no card stays in what my page may read", async () => {
  const { home, folder, ssh } = host()
  runner(home, "0.1.0-pre.9", { ok: true, action: "stop", stopped: true })
  const machine = await known(folder, "0.1.0-pre.9")
  const old = { ...machine, id: "m2", host: "dev@old-box" }
  const other = { ...machine, id: "m3", host: "dev@other-box" }
  await writeMachines(folder, [machine, { ...old, state: "removed" }, other])
  // The last one is from `tiller-runner machine add`.
  const cli = "https://build.example.com"
  const mac = macWithRows(
    folder,
    ["ssh:m1", "ssh:m2", "ssh:m3", "ssh:quit", cli].map(row),
  )
  const warn = spyOn(console, "warn").mockImplementation(() => undefined)
  const call = deps(folder, ssh, "0.1.0-pre.9")
  const result = await removeMachine(call, "m1", "mac")
  expect(result).toMatchObject({
    ok: true,
    left: [expect.stringContaining("may still read dev@build-box")],
  })

  const local = mac.serve()
  try {
    // The app cannot tell which machines have a card.
    const file = join(folder, MACHINES_FILE)
    const good = readFileSync(file, "utf8")
    writeFileSync(file, "{")
    expect(await tidyPage(call.socket, folder)).toBe(false)
    expect(mac.keys()).toHaveLength(5)
    // An add in its place would lose each machine in the file.
    expect(await addMachine(call, "dev@new-box")).toMatchObject({ ok: false })
    expect(readFileSync(file, "utf8")).toBe("{")

    // The next use of the app takes the rows away, also when it fails.
    writeFileSync(file, good)
    await reconnectMachine(call, "m3")
    expect(mac.keys()).toEqual(["ssh:m3", cli])
  } finally {
    warn.mockRestore()
    await local.stop(true)
  }
})

// "I removed a machine, and it still sends notifications to my phone."
test("a removed host keeps the push key of this Mac, and nobody says so", async () => {
  const { home, folder, ssh } = host()
  const mac = macWithRows(folder, [])
  const local = mac.serve()
  try {
    const call = deps(folder, ssh, "0.1.0-pre.9")
    /** A runner that notes its calls, and gives `answer` to `home`. */
    const hostRunner = (answer: object) => {
      runner(home, "0.1.0-pre.9", {})
      writeFileSync(
        join(home, REMOTE_FOLDER, "versions/0.1.0-pre.9/tiller-runner"),
        `#!/bin/sh
echo "$1" >> "$HOME/calls"
case "$1" in
  home) cat > "$HOME/stdin"; printf '%s\\n' '${JSON.stringify(answer)}' ;;
  *) printf '%s\\n' '{"ok":true,"stopped":true}' ;;
esac
`,
      )
    }
    const read = (name: string) => readFileSync(join(home, name), "utf8")
    const told = { homeVersion: "0.1.0-pre.9", pushKey: "shared" as const }

    hostRunner({ ok: true, home: null, door: null, push: null })
    await known(folder, "0.1.0-pre.9", told)
    expect(await removeMachine(call, "m1", "mac")).toEqual({
      ok: true,
      left: [],
    })
    expect(JSON.parse(read("stdin"))).toEqual({ leave: true })
    // Only a runner that runs can forget.
    expect(read("calls").split("\n")).toEqual(["home", "service", "stop", ""])

    for (const what of ["mac", "runner"] as const) {
      hostRunner({ ok: false, error: "No runner answers." })
      await known(folder, "0.1.0-pre.9", told)
      expect(await removeMachine(call, "m1", what)).toMatchObject({
        ok: true,
        left: [expect.stringContaining("push-keys.json")],
      })
    }
  } finally {
    await local.stop(true)
  }
})

// "I added one host under two names, and a message for the first went to the
// second." "I added this Mac, and its threads showed as those of a machine."
test("an add of a host whose runner has a card, or is the one of this Mac, keeps the list and tells the host nothing", async () => {
  const { home, folder, ssh } = host()
  const version = "0.1.0-pre.9"
  runner(home, version, { ...UP, takesHome: true })
  // The install finds this binary in the release, so it downloads only the sums.
  const bin = join(home, REMOTE_FOLDER, "versions", version, "tiller-runner")
  const hash = createHash("sha256").update(readFileSync(bin)).digest("hex")
  const sums = ["linux-x64", "linux-arm64", "darwin-arm64"]
    .map((asset) => `${hash}  tiller-runner-${asset}\n`)
    .join("")
  writeFileSync(join(home, "sums"), sums)
  mkdirSync(join(home, "bin"))
  writeFileSync(
    join(home, "bin", "curl"),
    `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = -o ] && cp "$HOME/sums" "$2"; shift; done
printf 200
`,
    { mode: 0o755 },
  )
  const first = await known(folder, version, { runnerId: UP.id, state: "down" })
  const call = deps(folder, ssh, version)
  const refused = await addMachine(call, "dev@other-name")
  expect(refused).toMatchObject({
    ok: false,
    machine: null,
    fault: { kind: "duplicate" },
  })
  expect(JSON.stringify(refused)).toContain(first.host)
  expect(readMachines(folder)).toEqual([first])

  // The same host again is a Reinstall of its card.
  expect(await addMachine(call, first.host)).toMatchObject({ ok: true })

  await writeMachines(folder, [])
  const asked: string[] = []
  const local = Bun.serve({
    unix: call.socket,
    fetch(request) {
      asked.push(`${request.method} ${new URL(request.url).pathname}`)
      return Response.json({
        kind: "runner",
        id: UP.id,
        name: "this-mac",
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      })
    },
  })
  try {
    expect(await addMachine(call, "dev@localhost")).toMatchObject({
      ok: false,
      machine: null,
      fault: { kind: "duplicate" },
    })
    expect(readMachines(folder)).toEqual([])
    expect(asked).toEqual(["GET /v1/info"])
  } finally {
    await local.stop(true)
  }
})
