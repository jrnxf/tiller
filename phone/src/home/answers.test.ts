import { NotSentError } from "@shared/machine/machine-fetch"
import { expect, test } from "bun:test"

import { askedKey, createAnswers, type Asked } from "./answers"
import { createGuard, STILL_MS } from "./guard"

import type { Fetch } from "@jrnxf/tiller/chat/client"

import type { HomeItem } from "./rows"

const asked: Asked = {
  machine: { key: "studio", name: "Studio", url: "https://studio.example.com" },
  thread: "00000000-0000-4000-8000-000000000001",
  since: 1,
  command: {
    type: "approval.answer",
    approval: "approval-1",
    answer: "approve",
  },
}

test("An approval that got no answer goes again as the same approval, and two presses are one.", async () => {
  const ids: string[] = []
  let isDead = true
  const send: Fetch = async (_input, init) => {
    const { id } = JSON.parse(String(init?.body)) as { id: string }
    ids.push(id)
    // The machine has it, but the way back is dead.
    if (isDead) return new Promise<Response>(() => {})
    return Response.json({ command: id, state: "accepted" })
  }
  let ended = Promise.withResolvers<string>()
  const answers = createAnswers({
    limitMs: 5,
    onEnd: (how) => ended.resolve(how),
  })

  answers.send(asked, send)
  answers.send(asked, send)
  expect(await ended.promise).toBe("failed")

  isDead = false
  ended = Promise.withResolvers()
  answers.send(asked, send)
  expect(await ended.promise).toBe("done")
  // The runner has it. The card is still here for a moment.
  answers.send(asked, send)

  expect(ids).toHaveLength(2)
  expect(ids[1]).toBe(ids[0])
  expect(answers.of(askedKey(asked))?.state).toBe("sent")
})

test("An approval with no connection fails, and does not go out when the machine is back.", async () => {
  let isAway = true
  let requests = 0
  const send: Fetch = async (_input, init) => {
    requests += 1
    if (isAway) throw new NotSentError("away")
    const { id } = JSON.parse(String(init?.body)) as { id: string }
    return Response.json({ command: id, state: "accepted" })
  }
  const ended = Promise.withResolvers<string>()
  const answers = createAnswers({ limitMs: 5, onEnd: ended.resolve })

  answers.send(asked, send)
  expect(await ended.promise).toBe("failed")
  isAway = false
  await Bun.sleep(20)

  expect(requests).toBe(1)
  expect(answers.of(askedKey(asked))).toMatchObject({
    state: "failed",
    words: expect.stringContaining("No connection to Studio"),
  })
})

test("A press does not approve a card that just moved under the finger.", () => {
  let now = 0
  const guard = createGuard(() => now)
  const card = (key: string) =>
    ({ kind: "card", key, openCard: { kind: "question", id: key } }) as HomeItem

  guard.shown([card("first")])
  guard.offers("first", "")
  now += 2000
  expect(guard.isOpen("first")).toBe(true)

  guard.shown([card("new"), card("first")])
  now += STILL_MS
  expect(guard.isOpen("first")).toBe(false)
  expect(guard.isOpen("new")).toBe(false)
  now += 2000
  expect(guard.isOpen("first")).toBe(true)

  // Its machine is back, so Approve is where Open was.
  guard.offers("first", "approve")
  now += STILL_MS
  expect(guard.isOpen("first")).toBe(false)
  expect(guard.isOpen("new")).toBe(true)
})

// Bug: an approval comes again with the same id and another command, and a
// press for the first command approves the second one.
test("An approval that comes again with another command is a new request.", async () => {
  let now = 0
  const guard = createGuard(() => now)
  const card = (seq: number) =>
    ({
      kind: "card",
      key: "thread",
      openCard: { kind: "approval", id: "approval-1", seq },
    }) as HomeItem
  guard.shown([card(1)])
  now += 2000
  expect(guard.isOpen("thread")).toBe(true)
  guard.shown([card(2)])
  now += STILL_MS
  expect(guard.isOpen("thread")).toBe(false)

  const ids: string[] = []
  const send: Fetch = async (_input, init) => {
    const { id } = JSON.parse(String(init?.body)) as { id: string }
    ids.push(id)
    return new Promise<Response>(() => {})
  }
  let ended = Promise.withResolvers<string>()
  const answers = createAnswers({
    limitMs: 5,
    onEnd: (how) => ended.resolve(how),
  })
  answers.send(asked, send)
  await ended.promise
  const again = { ...asked, since: 2 }
  expect(answers.of(askedKey(again))).toBeNull()
  ended = Promise.withResolvers()
  answers.send(again, send)
  await ended.promise
  // With the old command id, the runner gives its receipt for the first one.
  expect(new Set(ids).size).toBe(2)
})
