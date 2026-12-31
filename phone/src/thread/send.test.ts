import { retryOutgoing, type Outgoing } from "@jrnxf/tiller/chat/client"
import { NotSentError } from "@shared/machine/machine-fetch"
import { expect, test } from "bun:test"

import { againOf, NO_ANSWER, refusalOf, sendCommandTo } from "./send"

import type { Fetch } from "@jrnxf/tiller/chat/client"

import type { OpenMachine } from "../machines/store"

const message: Outgoing = {
  command: {
    type: "message.send",
    id: "00000000-0000-4000-8000-000000000001",
    thread: "00000000-0000-4000-8000-000000000002",
    draft: { id: "00000000-0000-4000-8000-000000000003", text: "Go on" },
    how: "auto",
  },
  state: "sending",
  reason: null,
}

const machine = (fetch: Fetch): OpenMachine => ({
  key: "studio",
  runner: "studio",
  url: "https://studio.example.com",
  fetch,
})

test("A message that the machine may have keeps its id, also when the next try finds no connection.", async () => {
  const lost = machine(() => Promise.reject(new TypeError("The way is dead.")))
  const away = machine(() => Promise.reject(new NotSentError("away")))

  // Nothing left the phone: the words can go back to the field.
  const first = await sendCommandTo(away, "Studio", message.command)
  expect(first && refusalOf(message, first)).toBeNull()

  // It left and no answer came, and then the machine went away.
  const failure = await sendCommandTo(lost, "Studio", message.command)
  const unsure = failure && refusalOf(message, failure)
  expect(unsure?.code).toBe(NO_ANSWER)
  if (!unsure) return
  const next = await sendCommandTo(away, "Studio", againOf(unsure).command)
  const still = next && refusalOf(unsure, next)
  expect(still?.code).toBe(NO_ANSWER)
  expect(still && againOf(still).command.id).toBe(message.command.id)
  // A clear no of the machine takes a new id.
  expect(retryOutgoing(message).command.id).not.toBe(message.command.id)
})
