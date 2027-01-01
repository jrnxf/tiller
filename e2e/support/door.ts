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
// makes it (./runner.ts).
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  stoppedResult,
  type FakeStep,
  type FakeTurn,
} from "../../runner/drivers/fake"
import { SOCKET_FILE } from "../../runner/launchd/paths"

import type { Command, Entry } from "@jrnxf/tiller/chat/protocol"

/**
 * What the agent does in a turn, and in the turn that goes on after a restart
 * of the runner. A `hold` step stands still until `release()` or a stop. One
 * with a name in `until` waits for `release(name)`.
 */
export type DoorScript = {
  start: FakeStep[]
  resume: FakeStep[]
  /**
   * Other steps for a message that holds a text. The first that fits plays.
   * With `failed`, the turn ends with that error.
   */
  messages?: { has: string; steps: FakeStep[]; failed?: string }[]
}

/** An event of the log of a thread, as the stream of the thread sends it. */
export type LoggedEvent = Entry["event"] & { seq: number; turnId?: string }

export type DoorRunner = {
  /** The origin of the page. */
  url: string
  /** Makes a pairing, as the owner does on the machine, and gives its link. */
  pair(): Promise<string>
  /** Sends a request to the socket of the runner, as the owner. */
  request(method: string, path: string, body?: unknown): Promise<unknown>
  /**
   * Starts a thread on the machine itself, in the trusted `folder` or with no
   * folder. Gives its id.
   */
  start(text: string, folder?: string): Promise<string>
  /** The log of a thread, as the runner holds it now. */
  log(thread: string): Promise<LoggedEvent[]>
  /**
   * Lets each `hold` step go on: the one that stands now, and later ones. With
   * a name, only those with that name.
   */
  release(name?: string): Promise<void>
  /**
   * Stops the runner and starts it again on the same data and port. An open
   * stream of the page ends in the middle, and Bun prints an ECONNRESET of
   * the front for it. `away` runs while no runner is there. With `crash` the
   * runner gets a SIGKILL in place of a stop.
   */
  restart(
    away?: () => Promise<void>,
    options?: { crash: boolean },
  ): Promise<void>
  /**
   * Closes the front while `work` runs, so the page gets no connection at all.
   * It opens again on the same port.
   */
  offline(work: () => Promise<void>): Promise<void>
  /**
   * Holds each request at the front while `work` runs: the page gets a
   * connection and no answer. The held ones go on after it.
   */
  silent(work: () => Promise<void>): Promise<void>
  /** `last` runs after the runner stopped, while its folder is still there. */
  stop(last?: () => void): Promise<void>
  /** The socket of the runner. */
  socket: string
  /** Holds `data/` and `logs/` of the runner. The stop removes it. */
  folder: string
}

/** The file that ends the holds with no name. */
const RELEASED = "released"

/** The text step number `step`, whole. */
export function textStep(step: number, text: string): FakeStep[] {
  return [
    { kind: "event", event: { type: "step.start", step, kind: "text" } },
    {
      kind: "event",
      event: {
        type: "step.end",
        step,
        kind: "text",
        status: "done",
        durationMs: 1,
        text,
      },
    },
  ]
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

/**
 * The HTTPS front of the door. `to` gives the port of the door. Each request
 * waits for `answers`. `port` is the port of the front: 0 takes a free one.
 */
function startFront(
  tls: { cert: Bun.BunFile; key: Bun.BunFile },
  to: () => number,
  answers: () => Promise<void>,
  port = 0,
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    tls,
    http2: true,
    // A stream of a thread can be quiet for a long time.
    idleTimeout: 0,
    development: false,
    async fetch(request, server) {
      const url = new URL(request.url)
      const headers = new Headers(request.headers)
      headers.set("host", `localhost:${server.port}`)
      await answers()
      try {
        return await fetch(
          `http://127.0.0.1:${to()}${url.pathname}${url.search}`,
          {
            method: request.method,
            headers,
            body: request.body,
            redirect: "manual",
            // The bytes go on as the door sent them, with their encoding.
            decompress: false,
            signal: request.signal,
          },
        )
      } catch {
        // No door is there while the runner restarts.
        return new Response(null, { status: 502 })
      }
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

/**
 * One turn of the fake agent, which ends well, or with the error `failed`.
 * The file `released` in `folder` ends its holds, or the one that a hold names.
 */
function turn(steps: FakeStep[], folder: string, failed?: string): FakeTurn {
  return {
    steps: steps.map((step) =>
      step.kind === "hold"
        ? { ...step, until: join(folder, step.until ?? RELEASED) }
        : step,
    ),
    result:
      failed === undefined
        ? {
            ...stoppedResult,
            status: "success",
            subtype: "success",
            terminalReason: "completed",
          }
        : { ...stoppedResult, terminalReason: null, errors: [failed] },
  }
}

/** Writes the script and the home folder of a runner in `folder`. */
async function writeSetup(folder: string, script: DoorScript) {
  await writeFile(
    join(folder, "script.json"),
    JSON.stringify({
      start: turn(script.start, folder),
      resume: turn(script.resume, folder),
      messages: (script.messages ?? []).map(({ has, steps, failed }) => ({
        has,
        turn: turn(steps, folder, failed),
      })),
    }),
  )
  await mkdir(join(folder, "home"))
}

/**
 * Starts the runner from source, below a parent that ends it when this
 * process is gone (./keeper.ts).
 */
function startRunner(folder: string, below: readonly string[], name?: string) {
  return Bun.spawn(
    [...below, process.execPath, join(import.meta.dir, "keeper.ts"), folder],
    {
      env: {
        ...process.env,
        // The runner looks for the agents and their settings in the home
        // folder. It finds no sign-in of the owner, so it calls no service.
        HOME: join(folder, "home"),
        CODEX_HOME: join(folder, "home", "codex"),
        GH_CONFIG_DIR: join(folder, "home", "gh"),
        GH_TOKEN: undefined,
        GITHUB_TOKEN: undefined,
        SHELL: "",
        TILLER_RUNNER_NAME: name,
        TILLER_RUNNER_DATA: join(folder, "data"),
        TILLER_RUNNER_LOGS: join(folder, "logs"),
        TILLER_RUNNER_FAKE_SCRIPT: join(folder, "script.json"),
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
}

/** Waits until the runner serves its socket. */
async function serves(child: ReturnType<typeof startRunner>) {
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
  // A full pipe would stop the runner at a log line.
  void (async () => {
    while (!(await reader.read()).done);
  })()
}

/** The events of a stream of a thread, up to the end of the log. */
async function readLog(response: Response): Promise<LoggedEvent[]> {
  const events: LoggedEvent[] = []
  let text = ""
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (reader === undefined) throw new Error("The stream has no body.")
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Error("The stream ended before the end of the log.")
      text += value
      const messages = text.split("\n\n")
      text = messages.pop() ?? ""
      for (const message of messages) {
        const data = /^data: (.*)$/m.exec(message)?.[1]
        if (data === undefined) continue
        const frame = JSON.parse(data) as LoggedEvent | { type: "live" }
        if (frame.type === "live") return events
        // Only an entry of the log has a number.
        if ("seq" in frame) events.push(frame)
      }
    }
  } finally {
    await reader.cancel()
  }
}

/**
 * `below`: a command that starts the runner as its child, as `strace` does.
 * `name`: the name of the runner, in place of the name of this computer.
 */
export async function startDoorRunner(
  script: DoorScript,
  { below = [], name }: { below?: readonly string[]; name?: string } = {},
): Promise<DoorRunner> {
  // Short: the path of a socket has at most 103 bytes.
  const folder = await mkdtemp(join(tmpdir(), "door-"))
  const cleanups: (() => Promise<unknown>)[] = [
    () => rm(folder, { recursive: true, force: true }),
  ]
  // Each step runs, also after one that failed: the last one removes the folder.
  const stop = async () => {
    const errors: unknown[] = []
    for (const cleanup of cleanups.splice(0).toReversed()) {
      try {
        await cleanup()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 0) throw errors[0]
  }
  try {
    let port = await freePort()
    const certificate = await makeCertificate(folder)
    let answers = Promise.resolve()
    const open = (at?: number) =>
      startFront(
        certificate,
        () => port,
        () => answers,
        at,
      )
    let front = open()
    cleanups.push(() => front.stop(true))
    const origin = `https://localhost:${front.port}`

    await writeSetup(folder, script)
    let child = startRunner(folder, below, name)
    const stopRunner = async (word = "stop") => {
      if (child.exitCode === null) {
        try {
          await child.stdin.write(`${word}\n`)
          await child.stdin.end()
        } catch {
          // Nobody reads the pipe: the child is at its end already.
        }
      }
      return child.exited
    }
    cleanups.push(() => stopRunner())
    await serves(child)
    const socket = join(folder, "data", SOCKET_FILE)
    const send = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`http://runner${path}`, {
        unix: socket,
        method,
        headers: {
          "protocol-version": "2",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (response.ok) return response
      throw new Error(`${method} ${path}: ${await response.text()}`)
    }
    const request = async (method: string, path: string, body?: unknown) => {
      const answer = await send(method, path, body)
      return answer.status === 204 ? null : ((await answer.json()) as unknown)
    }

    const openDoor = async () =>
      (await request("PATCH", "/v1/door", { on: true, port, origin })) as {
        state: string
      }
    let door = await openDoor()
    // Another process can take the free port before the door opens on it.
    for (let tries = 1; door.state === "port_taken" && tries < 5; tries++) {
      port = await freePort()
      door = await openDoor()
    }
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
      start: async (text, at) => {
        const { id } = (await request("GET", "/v1/info")) as { id: string }
        const thread = crypto.randomUUID()
        const command: Command = {
          id: crypto.randomUUID(),
          thread,
          type: "thread.create",
          runner: id,
          place: at === undefined ? {} : { folder: at },
          provider: "claude",
          model: "opus",
          permissionMode: "default",
          message: { id: crypto.randomUUID(), text },
        }
        const receipt = (await request(
          "POST",
          `/v1/threads/${thread}/commands`,
          command,
        )) as { state: string }
        if (receipt.state === "refused") {
          throw new Error(`No thread started: ${JSON.stringify(receipt)}`)
        }
        return thread
      },
      log: async (thread) =>
        readLog(await send("GET", `/v1/threads/${thread}/events`)),
      release: (name = RELEASED) => writeFile(join(folder, name), ""),
      folder,
      socket,
      restart: async (away, { crash } = { crash: false }) => {
        const code = await stopRunner(crash ? "kill" : "stop")
        // 128 and the number of SIGKILL.
        if (code !== (crash ? 137 : 0))
          throw new Error(`The runner stopped with ${code}.`)
        await away?.()
        child = startRunner(folder, below, name)
        await serves(child)
        const { state } = (await request("GET", "/v1/door")) as {
          state: string
        }
        if (state !== "on") throw new Error(`The door is ${state}.`)
      },
      offline: async (work) => {
        const at = front.port
        await front.stop(true)
        try {
          await work()
        } finally {
          front = open(at)
        }
      },
      silent: async (work) => {
        const held = Promise.withResolvers<void>()
        answers = held.promise
        try {
          await work()
        } finally {
          held.resolve()
        }
      },
      stop: async (last) => {
        try {
          if (last !== undefined) {
            await stopRunner()
            last()
          }
        } finally {
          await stop()
        }
      },
    }
  } catch (error) {
    // The error of the start says what went wrong, not one of the stop.
    await stop().catch(() => {})
    throw error
  }
}
