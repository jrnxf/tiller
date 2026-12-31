// The reads and the changes of Tailscale (no server spec 5.3), with a fake
// command that prints answers in the form of its source. No real Tailscale
// runs here.
import { afterEach, expect, test } from "bun:test"
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  readTailscale,
  startServing,
  stopServing,
  type TailscaleDoor,
} from "./tailscale"

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const running = {
  BackendState: "Running",
  Self: { DNSName: "mac.tail1234.ts.net." },
  CertDomains: ["mac.tail1234.ts.net"],
}

const fresh: TailscaleDoor = { port: 7717, origin: null, oldPorts: [] }

/**
 * A command that prints these answers. A change of the config runs `change`, a
 * script in which `become` puts `after` in the place of `serve`.
 */
function fake(
  status: unknown,
  serve: unknown,
  { after = serve, change = "exit 1" }: { after?: unknown; change?: string },
) {
  const folder = mkdtempSync(join(tmpdir(), "runner-tailscale-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, "tailscale")
  writeFileSync(join(folder, "status"), JSON.stringify(status))
  writeFileSync(join(folder, "serve"), JSON.stringify(serve))
  writeFileSync(join(folder, "after"), JSON.stringify(after))
  writeFileSync(join(folder, "changes"), "")
  writeFileSync(
    file,
    `#!/bin/sh
case "$*" in
"status --json --peers=false") cat "${folder}/status" ;;
"serve status --json") cat "${folder}/serve" ;;
*)
  become() { cp "${folder}/after" "${folder}/serve"; }
  echo "$*" >> "${folder}/changes"
  ${change} ;;
esac
`,
    { mode: 0o755 },
  )
  return {
    find: () => ({ file, typed: "tailscale" }),
    /** Another program makes the change. */
    become: () => copyFileSync(join(folder, "after"), join(folder, "serve")),
    /** The arguments of each change that the runner asked for. */
    changes: () =>
      readFileSync(join(folder, "changes"), "utf8").split("\n").slice(0, -1),
  }
}

/** What the runner says when the command prints these answers. */
const read = (status: unknown, serve: unknown = {}, door = fresh) =>
  readTailscale(door, fake(status, serve, {}).find)

const silent = () => Promise.resolve(false)

function web(port: number, proxy: string) {
  return {
    TCP: { [port]: { HTTPS: true } },
    Web: {
      [`mac.tail1234.ts.net:${port}`]: { Handlers: { "/": { Proxy: proxy } } },
    },
  }
}

test("the command that Settings gave me replaced a site that I serve with Tailscale", async () => {
  const first = await read(running, null)
  expect(first).toMatchObject({
    state: "ready",
    origin: "https://mac.tail1234.ts.net",
  })
  expect(first.command).toEndWith("tailscale serve --bg 7717")

  const other = await read(running, web(443, "http://127.0.0.1:3000"))
  expect(other).toMatchObject({
    state: "ready",
    origin: "https://mac.tail1234.ts.net:8443",
  })
  expect(other.command).toEndWith("tailscale serve --bg --https=8443 7717")
  // A `tailscale serve` that runs in a terminal holds its port too.
  const open = await read(running, {
    Foreground: { session: web(443, "http://127.0.0.1:3000") },
  })
  expect(open.origin).toBe("https://mac.tail1234.ts.net:8443")

  expect(await read(running, web(8443, "http://127.0.0.1:7717"))).toEqual({
    state: "serving",
    origin: "https://mac.tail1234.ts.net:8443",
    command: null,
  })
  // An answer of another form gives no command at all.
  expect(await read(running, { TCP: "new form" })).toMatchObject({
    state: "failed",
    command: null,
  })
  // Without certificates the command waits for an answer in the terminal.
  expect(await read({ ...running, CertDomains: null })).toMatchObject({
    state: "no_certificates",
    command: null,
  })
  expect(await read({ BackendState: "NeedsLogin", Self: null })).toMatchObject({
    state: "signed_out",
  })
})

test("I changed the local port, and the command gave my phones another address", async () => {
  const door = {
    port: 7719,
    origin: "https://mac.tail1234.ts.net",
    oldPorts: [7718, 7717],
  }
  const stale = web(443, "http://127.0.0.1:7717")
  const moved = await read(running, stale, door)
  expect(moved).toMatchObject({ state: "ready", origin: door.origin })
  expect(moved.command).toEndWith("tailscale serve --bg 7719")

  // A rule that never was the door stays.
  const other = await read(running, web(443, "http://127.0.0.1:3000"), door)
  expect(other.origin).toBe("https://mac.tail1234.ts.net:8443")
  // So does one of an address that is not the one of the door.
  const elsewhere = { ...door, origin: "https://mac.example.com" }
  expect((await read(running, stale, elsewhere)).origin).toBe(
    "https://mac.tail1234.ts.net:8443",
  )
})

test("the switch in Settings replaced a site that I serve with Tailscale", async () => {
  const site = web(443, "http://127.0.0.1:3000")
  const door = web(8443, "http://127.0.0.1:7717")
  const both = {
    TCP: { ...site.TCP, ...door.TCP },
    Web: { ...site.Web, ...door.Web },
  }
  const free = fake(running, site, { after: both, change: "become" })
  expect(await startServing(fresh, silent, free.find)).toMatchObject({
    tailscale: { state: "serving", origin: "https://mac.tail1234.ts.net:8443" },
    problem: null,
  })
  expect(free.changes()).toEqual(["serve --bg --https=8443 7717"])

  // No port is free: nothing changes.
  const ports = [443, ...Array.from({ length: 20 }, (_, index) => 8443 + index)]
  const full = fake(
    running,
    { TCP: Object.fromEntries(ports.map((port) => [port, { HTTPS: true }])) },
    { change: "become" },
  )
  expect((await startServing(fresh, silent, full.find)).tailscale.state).toBe(
    "no_port",
  )
  expect(full.changes()).toEqual([])

  // My own server answers under the name of Tailscale, which does not know it.
  const own = fake(running, {}, { after: door, change: "become" })
  const mine = { ...fresh, origin: "https://mac.tail1234.ts.net" }
  const refused = await startServing(
    mine,
    () => Promise.resolve(true),
    own.find,
  )
  expect(refused.problem).not.toBeNull()
  expect(own.changes()).toEqual([])
  // With no address stored, the door takes the next port.
  const beside = fake(running, {}, { after: both, change: "become" })
  await startServing(
    fresh,
    (origin) => Promise.resolve(origin === mine.origin),
    beside.find,
  )
  expect(beside.changes()).toEqual(["serve --bg --https=8443 7717"])

  // Another service takes the port while the runner asks the address.
  const late = fake(running, {}, { after: site })
  await startServing(
    fresh,
    () => {
      late.become()
      return Promise.resolve(false)
    },
    late.find,
  )
  expect(late.changes()).toEqual(["serve --bg --https=8443 7717"])
})

test("the switch in Settings removed a rule of another service", async () => {
  const door = web(443, "http://127.0.0.1:7717")
  const mine = fake(running, door, { after: {}, change: "become" })
  expect(await stopServing(fresh, mine.find)).toMatchObject({
    tailscale: { state: "ready" },
    problem: null,
    removed: ["https://mac.tail1234.ts.net"],
  })
  // Without the path, Tailscale also removes the other paths of the port.
  expect(mine.changes()).toEqual(["serve --https=443 --set-path=/ off"])

  const stays = async (serve: unknown) => {
    const other = fake(running, serve, { after: {}, change: "become" })
    const { removed, problem } = await stopServing(fresh, other.find)
    expect(other.changes()).toEqual([])
    expect(removed).toEqual([])
    return problem
  }
  // Another service took the port of the door meanwhile.
  expect(await stays(web(443, "http://127.0.0.1:3000"))).toBeNull()
  // Tailscale would end the other name at the port too.
  const shared = {
    ...door,
    Web: {
      ...door.Web,
      "old.tail1234.ts.net:443": {
        Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } },
      },
    },
  }
  expect(await stays(shared)).not.toBeNull()
  // The command does not end a `serve` that runs in a terminal.
  expect(await stays({ Foreground: { session: door } })).not.toBeNull()
})

// The command ends with 0 or waits with no end, and there is no rule.
test("Tailscale refused the rule, and Settings said that all is well", async () => {
  const start = async (change: string) => {
    const refusing = fake(running, {}, { change })
    const { tailscale, problem } = await startServing(
      fresh,
      silent,
      refusing.find,
    )
    expect(tailscale.state).toBe("ready")
    return problem
  }
  expect(await start("exit 0")).not.toBeNull()

  const link = "https://login.tailscale.com/f/serve?node=n1234CNTRL"
  const began = Date.now()
  // The program is a child of the command, as in the script of the Mac app.
  const off = await start(
    `(printf 'To enable, visit:\n\n   ${link}\n\n'; sleep 60)`,
  )
  expect(off).toMatchObject({ link, command: null })
  expect(Date.now() - began).toBeLessThan(9_000)

  const denied = await start(
    `echo "sending serve config: Access denied: serve config denied" >&2; exit 1`,
  )
  expect(denied).toMatchObject({
    link: null,
    command: "sudo tailscale serve --bg 7717",
  })
})
