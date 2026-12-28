// What a machine that the app adds over SSH learns from this Mac (no server
// spec 5.7): the push key pair, so one subscription of the phone takes the
// pushes of both, and the public address of this Mac, whose page may then read
// that machine. This Mac learns the address of the machine, for its page.
//
// The private key goes from the socket of the runner here to the socket of the
// runner there. On the way it is in the memory of this process and in the
// stdin of ssh and of the command on the host. It is in no argument, no
// environment, no file, no log and no answer to the window.

import {
  homeSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  pushKeysSchema,
  type DoorMachinePut,
  type HomePatch,
} from "@jrnxf/tiller/chat/protocol"
import { request } from "node:http"
import { z } from "zod"

import { type RemoteMachine } from "../../contract"
import { homeCommand } from "./install"
import { runSsh } from "./ssh"

const RUNNER_MS = 10_000
const HOST_MS = 30_000

/** The row of a machine in the list of the runner. The address can change. */
const keyOf = (id: string) => `ssh:${id}`

/** The JSON answer of the runner on this Mac. It rejects on any other answer. */
function askRunner(
  socket: string,
  method: "GET" | "PUT",
  path: string,
  body?: unknown,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const call = request(
      {
        socketPath: socket,
        method,
        path,
        headers: {
          [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(RUNNER_MS),
      },
      (answer) => {
        let text = ""
        answer.setEncoding("utf8")
        answer.on("data", (chunk: string) => (text += chunk))
        answer.on("error", reject)
        answer.on("end", () => {
          if (answer.statusCode !== 200) {
            // Not the text: an answer of these paths can hold a key.
            reject(new Error(`The runner answered ${answer.statusCode}.`))
            return
          }
          try {
            resolve(JSON.parse(text))
          } catch {
            reject(new Error("The answer of the runner is not JSON."))
          }
        })
      },
    )
    call.on("error", reject)
    call.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

const hostLineSchema = z.union([
  homeSchema.extend({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string() }),
])

/** The JSON line of the command. The login shell can print lines before it. */
function hostLine(stdout: string) {
  const line = stdout
    .split("\n")
    .findLast((one) => one.trimStart().startsWith("{"))
  if (line === undefined) return null
  try {
    return hostLineSchema.safeParse(JSON.parse(line)).data ?? null
  } catch {
    return null
  }
}

/**
 * Tells the machine and the runner of this Mac about each other. `version` is
 * the runner on the host whose command runs. It never rejects: a machine works
 * on this Mac without it. Null when it did not work, and the log says why.
 */
export async function shareHome(options: {
  socket: string
  ssh: string
  machine: { id: string; host: string }
  version: string
}): Promise<RemoteMachine["pushKey"]> {
  const { socket, ssh, machine, version } = options
  try {
    const push = pushKeysSchema.parse(
      await askRunner(socket, "GET", "/v1/push/keys"),
    )
    const own = homeSchema.parse(await askRunner(socket, "GET", "/v1/home"))
    const body: HomePatch = {
      push,
      // With no address yet, the machine keeps the home that it has.
      ...(own.door === null ? {} : { home: own.door }),
    }
    const result = await runSsh({
      ssh,
      host: machine.host,
      command: homeCommand(version),
      input: JSON.stringify(body),
      timeoutMs: HOST_MS,
    })
    const line = result.fault === null ? hostLine(result.stdout) : null
    if (!line?.ok) {
      const why = result.fault?.line ?? line?.error
      throw new Error(why ?? "The host gave no answer that this app knows.")
    }
    await setMachine(socket, { key: keyOf(machine.id), origin: line.door })
    return line.push
  } catch (error) {
    // A ZodError names the field and not its value.
    console.warn(
      `${machine.host} did not learn of this Mac: ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }
}

async function setMachine(socket: string, put: DoorMachinePut): Promise<void> {
  await askRunner(socket, "PUT", "/v1/door/machines", put)
}

/** The page of this Mac no longer reads a machine that the owner removed. */
export async function forgetHome(socket: string, id: string): Promise<void> {
  try {
    await setMachine(socket, { key: keyOf(id), origin: null })
  } catch (error) {
    console.warn(
      `The page of this Mac may still read a removed machine: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}
