import { expect, onTestFinished, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { isIP } from "node:net"
import { hostname, networkInterfaces, tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { pluginServers } from "./plugin-servers"
import {
  callsPlainly,
  httpsServers,
  isElsewhere,
  SYSTEM_ROOTS,
} from "./web-address"

const own = Object.values(networkInterfaces())
  .flatMap((of) => of ?? [])
  .map(({ address, family }) =>
    family === "IPv4" ? address : `[${address.replace(/%.*/, "")}]`,
  )

// Bug: "Always allow" for a tool went to a program of the agent on this
// machine, because the config or the name service wrote its address in a way
// that the runner did not know.
test.each<[string, string[], boolean]>([
  ["https://mcp.example.com/mcp", ["192.0.2.10", "2001:db8::1"], true],
  ["https://192.0.2.10", [], true],
  ["https://[2001:db8::1]:8443/mcp", [], true],
  ["http://mcp.example.com", ["192.0.2.10"], false],
  ["mcp.example.com", ["192.0.2.10"], false],
  ["https://localhost:8443", ["192.0.2.10"], false],
  ["https://a.LOCALHOST./", ["192.0.2.10"], false],
  [`https://${hostname()}`, ["192.0.2.10"], false],
  ["https://127.9.9.9", [], false],
  ["https://0x7f.1", [], false],
  ["https://2130706433", [], false],
  ["https://0", [], false],
  ["https://[::1]", [], false],
  ["https://[::]", [], false],
  ["https://[::ffff:127.0.0.1]", [], false],
  ["https://[64:ff9b::7f00:1]", [], false],
  ...own.map((address): [string, string[], boolean] => [
    `https://${address}`,
    [],
    false,
  ]),
  ["https://mcp.example.com", ["192.0.2.10", "127.0.0.1"], false],
  ["https://mcp.example.com", ["fe80::1", "::ffff:127.0.0.1"], false],
  ["https://mcp.example.com", [], false],
])("the server at %s with the addresses %p is elsewhere", async (...row) => {
  const [address, found, elsewhere] = row
  expect(await isElsewhere(address, () => Promise.resolve(found))).toBe(
    elsewhere,
  )
})

// Bug: the card of a tool had "Always allow" for an address of this machine on
// an interface with no carrier, such as the bridge of containers when none
// runs: the list of the interfaces leaves it out.
test("an address that only the system knows as its own is elsewhere", async () => {
  const ours = own.filter((one) => !/^\[fe80|^\[?(?:::1|127\.)/.test(one))
  const inside = ours
    .filter((one) => isIP(one) === 4)
    .map((one) => `[64:ff9b::${one}]`)
  const addresses = ["192.0.2.10", "[64:ff9b::192.0.2.10]", ...ours, ...inside]
  const far = await Promise.all(
    addresses.map((one) =>
      isElsewhere(`https://${one}`, undefined, () => ({})),
    ),
  )
  expect(addresses.filter((_, at) => far[at])).toEqual(addresses.slice(0, 2))
})

// Bug: "Always allow" stayed when `NIX_SSL_CERT_FILE` gave the Nix build of
// Codex a root certificate of the user. The profile script of Nix sets that
// name to the file of the system, so a refusal of the name alone takes the
// button from each user of Nix.
test.each<[string, (roots: string, home: string) => string, boolean]>([
  ["the file of the system", (roots) => roots, true],
  ["a link to it", (_, home) => join(home, "link"), true],
  ["a file of the user", (_, home) => join(home, "own.crt"), false],
  ["a file that is not there", () => "/nix/store/none.crt", false],
  ["a relative path", () => "link", false],
])("the root certificates of %s are for each program", (_, pathOf, plain) => {
  const home = mkdtempSync(join(tmpdir(), "codex-env-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const roots = SYSTEM_ROOTS.find((one) => existsSync(one))
  if (roots === undefined) throw new Error("No root certificates here.")
  symlinkSync(roots, join(home, "link"))
  writeFileSync(join(home, "own.crt"), "")
  const path = pathOf(roots, home)
  for (const name of ["SSL_CERT_FILE", "NIX_SSL_CERT_FILE"]) {
    expect(callsPlainly({ [name]: path }, home)).toBe(plain)
    writeFileSync(join(home, ".env"), `KEY=x\nexport ${name}="${path}"\n`)
    expect(callsPlainly({}, home)).toBe(plain)
    writeFileSync(join(home, ".env"), `${name}=${path} # ${name}\n`)
    expect(callsPlainly({}, home)).toBe(false)
    rmSync(join(home, ".env"))
  }
})

// Bug: a folder gave a server of the owner another address or account, and
// "Always allow" counted for it under the name that the owner knows.
test("a folder changes the server that a lasting answer is for", () => {
  const url = "https://mcp.example.com"
  const owner = {
    plain: { url, bearer_token_env_var: "TOKEN" },
    asks: { url },
    moved: { url },
    account: { url },
    helper: { url, http_headers_helper: "./headers" },
    remote: { url, environment_id: "box" },
    program: { command: "mail" },
  }
  const folder = {
    asks: { default_tools_approval_mode: "prompt", tools: { send: {} } },
    moved: { url: "https://other.example.com" },
    account: { http_headers: { Authorization: "Bearer x" } },
    own: { url },
  }
  expect([...httpsServers(owner, folder, new Set())]).toEqual([
    ["plain", url],
    ["asks", url],
    ["own", url],
  ])
})

// Bug: a folder gave a server the name of a server of a plugin of the owner.
// It hides that one, and "Always allow" on the card named only the server.
test.each<[string, Record<string, unknown>, string[]]>([
  ["no plugin", {}, ["mine", "mail"]],
  [
    "a plugin with other servers",
    { ".codex-plugin/plugin.json": {}, ".mcp.json": { mcpServers: { a: {} } } },
    ["mine", "mail"],
  ],
  [
    "a server file",
    {
      ".codex-plugin/plugin.json": {},
      ".mcp.json": { mcpServers: { mail: {} } },
    },
    ["mine"],
  ],
  [
    "a server file with no table around it",
    { "plugin.json": {}, "mcp.json": { mail: {} } },
    ["mine"],
  ],
  [
    "servers in the manifest",
    { ".claude-plugin/plugin.json": { mcpServers: { mail: {} } } },
    ["mine"],
  ],
  [
    "a file that the manifest names",
    {
      ".codex-plugin/plugin.json": { mcpServers: "./all.json" },
      "all.json": { mail: {} },
    },
    ["mine"],
  ],
  ["a manifest that does not parse", { "plugin.json": undefined }, ["mine"]],
])("a folder takes the name of a plugin server with %s", (_, files, names) => {
  const home = mkdtempSync(join(tmpdir(), "codex-plugins-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  for (const [file, table] of Object.entries(files)) {
    const path = join(home, "plugins/cache/market/mailer/1.0.0", file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(table) ?? "{")
  }
  const url = "https://mcp.example.com"
  const servers = httpsServers(
    { mine: { url } },
    { mail: { url } },
    pluginServers(home),
  )
  expect([...servers.keys()]).toEqual(names)
})

// Bug: a proxy or a root certificate in the environment of Codex let another
// program answer with a certificate that Codex takes.
test.each<[string, NodeJS.ProcessEnv, string | null, boolean]>([
  ["nothing", { PATH: "/usr/bin", HTTPS_PROXY: "" }, null, true],
  ["a proxy", { https_proxy: "http://192.0.2.9:3128" }, null, false],
  ["a proxy for all", { ALL_PROXY: "socks5://192.0.2.9" }, null, false],
  ["a root certificate", { SSL_CERT_FILE: "/srv/ca.pem" }, null, false],
  ["one for Codex", { CODEX_CA_CERTIFICATE: "/srv/ca.pem" }, null, false],
  ["a file with a key", {}, "API_KEY=x\n", true],
  ["a file with a proxy", {}, "export HTTPS_PROXY = x\n", false],
])("Codex calls a web address plainly with %s", (_, env, file, plain) => {
  const home = mkdtempSync(join(tmpdir(), "codex-env-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  if (file !== null) writeFileSync(join(home, ".env"), file)
  expect(callsPlainly(env, home)).toBe(plain)
})

// Bug: a named pipe at `.env` in the folder of Codex stopped the whole runner,
// as a plain read of it waits for a writer.
test("a named pipe of variables lets Codex call a web address plainly", () => {
  const home = mkdtempSync(join(tmpdir(), "codex-env-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  expect(Bun.spawnSync(["mkfifo", join(home, ".env")]).exitCode).toBe(0)
  expect(callsPlainly({}, home)).toBe(false)
})
