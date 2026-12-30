import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { createFakeSource } from "."

const missing = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"
const id = "0b7e9f2a-1c3d-4e5f-9a8b-7c6d5e4f3a2b"

function post(thread: string, body: string) {
  return new Request(`http://fake/v1/threads/${thread}/commands`, {
    method: "POST",
    headers: {
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      "content-type": "application/json",
    },
    body,
  })
}

// Bug: the page treats a command to a missing thread as a broken path
// (HTTP 404), where the runner answers a refused receipt, and it hides the
// error of a bad body that the runner gives first.
test("a command to an unknown thread gets the runner's answers", async () => {
  const source = createFakeSource({ fixtures: [] })
  const send = {
    id,
    thread: missing,
    type: "message.send",
    draft: { id: "draft-1", text: "fix the test" },
    how: "auto",
  }

  const unknown = await source.fetch(post(missing, JSON.stringify(send)))
  expect(unknown.status).toBe(200)
  expect(await unknown.json()).toMatchObject({
    command: id,
    state: "refused",
    reason: { code: "thread_unknown" },
  })

  const bad = await source.fetch(post(missing, "{"))
  expect(bad.status).toBe(400)
  expect(await bad.json()).toMatchObject({ code: "body_invalid" })
})
