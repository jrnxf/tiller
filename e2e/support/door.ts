// A runner at its door, for the browser tests of the app with no server. The
// runner is a real process from source, with a data folder of its own and the
// fake driver, which plays a script in place of an agent. The browser reaches
// it as a phone does: over HTTPS, through a front that sends each request to
// the door on 127.0.0.1. The front speaks HTTP/2, as Tailscale Serve and
// Caddy do. A browser keeps the `__Host-` cookie only over HTTPS, so the front
// makes a certificate at each start. A context of the browser needs
// `ignoreHTTPSErrors: true`.
//
// The caller stops it. The build in `web/dist` must exist: the global setup
// makes it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { stoppedResult, type FakeStep } from "../../runner/drivers/fake"
import { SOCKET_FILE } from "../../runner/launchd/paths"

const root = join(import.meta.dirname, "../..")

/**
 * What the agent does in a turn, and in the turn that goes on after a restart
 * of the runner.
 */
export type DoorScript = { start: FakeStep[]; resume: FakeStep[] }

export type DoorRunner = {
  /** The origin of the page. */
  url: string
  /** Makes a pairing, as the owner does on the machine, and gives its link. */
  pair(): Promise<string>
  /** Sends a request to the socket of the runner, as the owner. */
  request(method: string, path: string, body?: unknown): Promise<unknown>
  stop(): Promise<void>
}

/** A certificate for localhost and its key, in `folder`. */
export async function makeCertificate(folder: string) {
  const cert = join(folder, "front.crt")
  const key = join(folder, "front.key")
  const made = Bun.spawn(
    [
      "openssl",
      ..."req -x509 -nodes -days 2".split(" "),
      ..."-newkey ec -pkeyopt ec_paramgen_curve:prime256v1".split(" "),
      ..."-subj /CN=localhost -addext subjectAltName=DNS:localhost".split(" "),
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdout: "ignore", stderr: "pipe" },
  )
  if ((await made.exited) !== 0) {
    throw new Error(`openssl: ${await new Response(made.stderr).text()}`)
  }
  return { cert: Bun.file(cert), key: Bun.file(key) }
}

/** The HTTPS front of the door. `to` gives the port of the door. */
function startFront(
  tls: { cert: Bun.BunFile; key: Bun.BunFile },
  to: () => number,
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls,
    http2: true,
    // A stream of a thread can be quiet for a long time.
    idleTimeout: 0,
    development: false,
    fetch(request, server) {
      const url = new URL(request.url)
      const headers = new Headers(request.headers)
      headers.set("host", `localhost:${server.port}`)
      return fetch(`http://127.0.0.1:${to()}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.body,
        redirect: "manual",
        // The bytes go on as the door sent them, with their encoding.
        decompress: false,
        signal: request.signal,
      })
    },
  })
}

/** A port that is free now. */
async function freePort(): Promise<number> {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  })
  const { port } = probe
  await probe.stop(true)
  if (port === undefined) throw new Error("The system gave no port.")
  return port
}

/** One turn of the fake agent, which ends well. */
function turn(steps: FakeStep[]) {
  return {
    steps,
    result: {
      ...stoppedResult,
      status: "success",
      subtype: "success",
      terminalReason: "completed",
    },
  }
}

/** Starts the runner from source, and waits until it serves its socket. */
async function startRunner(folder: string, script: DoorScript) {
  const file = join(folder, "script.json")
  await writeFile(
    file,
    JSON.stringify({ start: turn(script.start), resume: turn(script.resume) }),
  )
  // The runner looks for the agents and their settings in the home folder.
  const home = join(folder, "home")
  await mkdir(home)
  const child = Bun.spawn([process.execPath, join(root, "runner", "main.ts")], {
    env: {
      ...process.env,
      HOME: home,
      SHELL: "",
      TILLER_RUNNER_DATA: join(folder, "data"),
      TILLER_RUNNER_LOGS: join(folder, "logs"),
      TILLER_RUNNER_FAKE_SCRIPT: file,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let out = ""
  while (!out.includes("The runner serves")) {
    const chunk = await reader.read()
    if (chunk.done) {
      const error = await new Response(child.stderr).text()
      throw new Error(`The runner exited: ${out}${error}`)
    }
    out += chunk.value
  }
  return child
}

export async function startDoorRunner(script: DoorScript): Promise<DoorRunner> {
  // Short: the path of a socket has at most 103 bytes.
  const folder = await mkdtemp(join(tmpdir(), "door-"))
  const cleanups: (() => Promise<unknown>)[] = [
    () => rm(folder, { recursive: true, force: true }),
  ]
  const stop = async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  }
  try {
    const port = await freePort()
    const front = startFront(await makeCertificate(folder), () => port)
    cleanups.push(() => front.stop(true))
    const origin = `https://localhost:${front.port}`

    const child = await startRunner(folder, script)
    cleanups.push(() => {
      child.kill("SIGTERM")
      return child.exited
    })
    const socket = join(folder, "data", SOCKET_FILE)
    const request = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`http://runner${path}`, {
        unix: socket,
        method,
        headers: {
          "protocol-version": "2",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`${method} ${path}: ${text}`)
      return JSON.parse(text) as unknown
    }

    const door = (await request("PATCH", "/v1/door", {
      on: true,
      port,
      origin,
    })) as { state: string }
    if (door.state !== "on") throw new Error(`The door is ${door.state}.`)
    return {
      url: origin,
      pair: async () => {
        const made = (await request("POST", "/v1/pairings", {})) as {
          link: string
        }
        return made.link
      },
      request,
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
