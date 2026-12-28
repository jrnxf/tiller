// The reads of Tailscale (no server spec 5.3), with a fake command that
// prints answers in the form of its source. No real Tailscale runs here.
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { readTailscale } from "./tailscale"

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const running = {
  BackendState: "Running",
  Self: { DNSName: "mac.tail1234.ts.net." },
  CertDomains: ["mac.tail1234.ts.net"],
}

/** What the runner says when the command prints these answers. */
function read(status: unknown, serve: unknown = {}) {
  const folder = mkdtempSync(join(tmpdir(), "runner-tailscale-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, "tailscale")
  writeFileSync(join(folder, "status"), JSON.stringify(status))
  writeFileSync(join(folder, "serve"), JSON.stringify(serve))
  writeFileSync(
    file,
    `#!/bin/sh
case "$*" in
"status --json --peers=false") cat "${folder}/status" ;;
"serve status --json") cat "${folder}/serve" ;;
*) exit 1 ;;
esac
`,
    { mode: 0o755 },
  )
  return readTailscale(7717, () => ({ file, typed: "tailscale" }))
}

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
