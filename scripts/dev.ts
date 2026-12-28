// `bun run dev`: the web app with a reload at each edit, on a throwaway runner
// with a scripted agent (./dev-samples.ts). No model runs.
//
//   bun run dev [--port 5173] [--fixtures]
//
// The runner is the one of the browser tests (e2e/support/door.ts): it has a
// temp folder of its own, a free port and an empty home folder, so it never
// meets the runner of the owner. Its door serves the built app, and Vite
// serves the source. So this file puts the tag of the door in the page of Vite,
// and sends `/v1` on to the door with a credential that it paired itself. The
// browser needs no pairing.
//
// Vite runs in this process. A stop ends both. After a hard kill, the parent
// of the runner (e2e/support/keeper.ts) ends the runner and removes the folder.
//
// With --fixtures, no runner starts: the page shows the threads of its fake
// source (web/src/api/fake-source), one for each case of the screens.
import { join } from "node:path"
import { parseArgs } from "node:util"
import { createServer, type Plugin, type ProxyOptions } from "vite"

import { startDoorRunner, type DoorRunner } from "../e2e/support/door"
import { PAGE_FROM_RUNNER, PAGE_SOURCE_META } from "../shared/page/source"
import { addSamples, caseLines, script } from "./dev-samples"

const { values } = parseArgs({
  options: { port: { type: "string" }, fixtures: { type: "boolean" } },
})
const fixtures = values.fixtures === true
const port = values.port === undefined ? undefined : Number(values.port)
if (port !== undefined && !(Number.isInteger(port) && port > 0)) {
  console.error(`--port is a number, not ${values.port}.`)
  process.exit(2)
}

/** Pairs one device at the door, as an app with no browser does. */
async function pairDevice(runner: DoorRunner): Promise<string> {
  const code = new URL(await runner.pair()).hash.slice(1)
  const response = await fetch(`${runner.url}/v1/pair/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json", "protocol-version": "2" },
    body: JSON.stringify({
      code,
      kind: "device",
      client: "mac-app",
      name: "bun run dev",
    }),
    // The certificate of the front is new at each start.
    tls: { rejectUnauthorized: false },
  })
  if (!response.ok) throw new Error(`No pairing: ${await response.text()}`)
  const { credential } = (await response.json()) as { credential: string }
  return credential
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i

/**
 * Says in the page that a runner serves it, as the door does. And it refuses
 * `/v1` under each other host name: Vite can be told to take more names, and
 * the proxy adds the credential to all that it passes.
 */
const fromRunner: Plugin = {
  name: "tiller-dev-door",
  // This runs before the proxy of Vite.
  configureServer: (server) => {
    server.middlewares.use((request, response, next) => {
      const local = LOCAL_HOST.test(request.headers.host ?? "")
      if (local || !request.url?.startsWith("/v1")) return next()
      response.writeHead(403, { "content-type": "text/plain" })
      response.end("bun run dev answers /v1 only on this machine.")
    })
  },
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: { name: PAGE_SOURCE_META, content: PAGE_FROM_RUNNER },
      injectTo: "head-prepend",
    },
  ],
}

function toDoor(runner: DoorRunner, credential: string): ProxyOptions {
  return {
    target: runner.url,
    changeOrigin: true,
    secure: false,
    configure: (proxy) => {
      proxy.on("proxyReq", (request, incoming) => {
        request.setHeader("authorization", `Bearer ${credential}`)
        // Only the page itself gets the origin of the door. The door refuses
        // a write of each other site.
        const { origin, host } = incoming.headers
        if (origin !== undefined && URL.parse(origin)?.host === host) {
          request.setHeader("origin", runner.url)
        }
      })
    },
  }
}

let runner: DoorRunner | undefined
let stopping = false

async function end(code: number): Promise<never> {
  try {
    await runner?.stop()
  } catch (error) {
    console.error(error)
    process.exit(1)
  }
  process.exit(code)
}

// A stop during the start waits for the start: `end` runs after it.
let started = false
function stop() {
  if (stopping) return
  stopping = true
  if (started) void end(0)
}
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(name, stop)
}

try {
  let door: { plugins: Plugin[]; proxy?: Record<string, ProxyOptions> } = {
    plugins: [],
  }
  if (!fixtures) {
    console.log("The throwaway runner starts.")
    runner = await startDoorRunner(script)
    await addSamples(runner)
    const credential = await pairDevice(runner)
    door = {
      plugins: [fromRunner],
      proxy: { "/v1": toDoor(runner, credential) },
    }
  }
  if (!stopping) {
    const vite = await createServer({
      configFile: join(import.meta.dir, "../web/vite.config.ts"),
      plugins: door.plugins,
      // The default host, by name: with none, Vite says to use --host.
      server: { host: "localhost", port, proxy: door.proxy },
    })
    // Vite ends the process at a SIGTERM, before the runner stopped.
    process.removeAllListeners("SIGTERM")
    process.on("SIGTERM", stop)
    await vite.listen()
    vite.printUrls()
    vite.bindCLIShortcuts({
      print: true,
      customShortcuts: [{ key: "q", description: "quit", action: stop }],
    })
    if (!fixtures) {
      console.log("\n  A message with one of these words shows a case:")
      for (const line of caseLines) console.log(`  - ${line}`)
    }
  }
  started = true
  if (stopping) await end(0)
} catch (error) {
  // Ctrl+C reaches the runner too, so its start fails. That is no error.
  if (stopping) await end(0)
  console.error(error)
  await end(1)
}
