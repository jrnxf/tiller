// What a command that got no answer tells the composer (no-server issue 22).
import { NoAnswer } from "@jrnxf/tiller/chat/client"
import { sendOnce } from "@shared/machine/send-to"
import { expect, test } from "bun:test"

import { makeProtocolClient, ProtocolError } from "./protocol-client"

import type { Command } from "@jrnxf/tiller/chat/protocol"

const MESSAGE = {
  type: "message.send",
  id: "command-1",
  thread: "thread-1",
  how: "auto",
  draft: { id: "draft-1", text: "Hello" },
} as unknown as Command
const CANCEL = {
  type: "turn.cancel",
  id: "command-2",
  thread: "thread-1",
  turn: "turn-1",
} as unknown as Command

const bridge = (status: number) => () =>
  Promise.resolve(
    Response.json({ code: "from_the_bridge", message: "No." }, { status }),
  )

// Bug: a message goes twice. The runner took it, its answer was lost, and
// Retry made a new id, because nothing said that the message can be there.
test("a message with a lost answer says that the machine can have it", async () => {
  const lost = [
    bridge(503),
    bridge(504),
    () => Promise.reject(new DOMException("Too late.", "TimeoutError")),
  ]
  for (const send of lost) {
    const client = makeProtocolClient(send)
    await expect(sendOnce(client, MESSAGE)).rejects.toBeInstanceOf(NoAnswer)
    // A Stop has no Retry, so it keeps the reason.
    await expect(sendOnce(client, CANCEL)).rejects.not.toBeInstanceOf(NoAnswer)
  }
  // The runner said no, so a Retry is a new message.
  await expect(
    sendOnce(makeProtocolClient(bridge(409)), MESSAGE),
  ).rejects.toBeInstanceOf(ProtocolError)
})
