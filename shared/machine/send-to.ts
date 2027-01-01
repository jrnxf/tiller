// The send of a protocol client: where its requests go, and what a missing
// answer means. The web app and the phone app read it.
import { NoAnswer, type Fetch } from "@jrnxf/tiller/chat/client"

import {
  ProtocolError,
  type CommandAnswer,
  type ProtocolClient,
} from "./protocol-client"

import type { Command } from "@jrnxf/tiller/chat/protocol"

/**
 * Sends each request of a protocol client to the same path and query under
 * `base`: the bridge of the runner, or the origin of a machine.
 */
export function sendTo(
  base: string,
  send: Fetch = (input, init) => fetch(input, init),
): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url)
    const read = request.method === "GET" || request.method === "HEAD"
    return send(`${base}${url.pathname}${url.search}`, {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      ...(read ? {} : { body: await request.arrayBuffer() }),
    })
  }
}

/**
 * Sends a command once. A message or a new thread that got no answer can be on
 * the machine: the bridge gives the same 503 for a connection that dropped
 * before the send and after it. `NoAnswer` then tells the sender to keep the
 * id, because the runner takes each id once.
 */
export async function sendOnce(
  client: Pick<ProtocolClient, "command">,
  command: Command,
): Promise<CommandAnswer> {
  try {
    return await client.command(command)
  } catch (error) {
    if (command.type !== "message.send" && command.type !== "thread.create") {
      throw error
    }
    // The machine said no. A 499 is a request that ended with no answer.
    if (
      error instanceof ProtocolError &&
      error.status < 500 &&
      error.status !== 499
    ) {
      throw error
    }
    throw new NoAnswer()
  }
}
